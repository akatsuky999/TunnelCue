'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { setup } = require('./sidebar-fixture');
const { until, deferred } = require('./fixture');
const { profile, complete } = require('./profile-fixture');
const { Agent } = require('../source/agent');
const Live = require('../source/live');
const { ViewFeed } = require('../source/delivery');
const Timeline = require('../source/timeline');

function harness() {
  const events = [];
  const a = Object.assign(Object.create(Agent.prototype), {
    thread: 'one',
    active: Object.assign(new AbortController(), { id: 'turn', thread: 'one' }),
    event: (type, data) => events.push({ type, data }),
    fail(e) {
      this.failure = e;
    },
  });
  const recv = (method, data = {}) =>
    a.receive({ method, params: { threadId: 'one', turnId: 'turn', ...data } });
  const cmd = (id) =>
    recv('item/started', { item: { type: 'commandExecution', id, command: 'pwd' } });
  const output = (itemId, delta, overrides = {}) =>
    recv('item/commandExecution/outputDelta', { itemId, delta, ...overrides });
  return { a, events, recv, cmd, output };
}
const steps = [
  { step: '检查数据', status: 'completed' },
  { step: '核对日志', status: 'inProgress' },
  { step: '报告结果', status: 'pending' },
];

test('only matching command and turn events reach the sidebar; no input echo or post-completion data', () => {
  const { a, events, recv, cmd, output } = harness();
  cmd('c');
  output('missing', 'wrong');
  output('c', 'foreign', { threadId: 'other' });
  output('c', 'old', { turnId: 'old' });
  recv('item/commandExecution/terminalInteraction', { itemId: 'c', stdin: 'never echo' });
  output('c', 'stdout');
  recv('item/completed', { item: { id: 'c', type: 'commandExecution', exitCode: 0 } });
  output('c', 'late');
  recv('turn/plan/updated', { turnId: 'old', plan: steps });
  recv('turn/plan/updated', { plan: steps, explanation: 'review' });
  recv('turn/completed', { turn: { id: 'turn', status: 'completed' } });
  recv('turn/plan/updated', { plan: steps });
  assert.equal(a.active, null);
  assert.deepEqual(
    events.map((x) => x.type),
    ['working', 'output', 'tool', 'plan', 'done'],
  );
  assert.deepEqual(events[1].data, { id: 'c', delta: 'stdout' });
  assert.doesNotMatch(JSON.stringify(events), /never echo|late|wrong|foreign/);
});
test('no terminal update is forwarded after cancellation, or when an auth sentinel crosses two chunks', () => {
  const { a, cmd, output, events } = harness();
  a.credentialSpan = 15;
  a.hasCredential = (x) => x.includes('example-secret');
  cmd('x');
  output('x', 'prefix example-');
  output('x', 'secret suffix');
  assert.ok(a.failure);
  a.active.abort();
  output('x', 'new');
  assert.equal(events.filter((x) => x.type === 'output').length, 1);
  assert.doesNotMatch(JSON.stringify(events), /secret/);
});
test('plain text projection handles split CSI, title links, CR progress, control bytes, and UTF-16 tail boundaries', () => {
  const b = new Live.Tail();
  for (const text of [
    'before\r',
    '\n\u001b[31',
    'm<safe>\u001b[0m\n12%',
    '\r37%\r',
    '100%\n',
    '\u001b]52;;secret',
    '\u001b',
    '\\end',
    'XX\b\b✓',
  ])
    b.push(text);
  assert.equal(b.value, 'before\n<safe>\n100%\nend✓');
  const small = new Live.Tail(8);
  small.push('a😃1234567');
  assert.ok(small.clipped);
  assert.ok(!/^[\udc00-\udfff]/.test(small.value));
  assert.equal(Live.normalizeOutput('h'.repeat(80000) + '\nlast').endsWith('last'), true);
  assert.equal(new Live.Tail().value, '');
});
test('a slow or hidden subscriber cannot queue unbounded packets or starve the final authoritative receipt', async () => {
  const entry = new Live.Terminal({ id: 't', command: 'echo test' }, 0);
  const block = deferred(),
    packets = [];
  entry.subscribe('one', (packet) => {
    packets.push(packet);
    return block.promise;
  });
  for (let i = 0; i < 2000; i++) entry.append('x'.repeat(2048));
  assert.equal(entry.tail.value.length, Live.CAP);
  assert.equal(entry.tail.clipped, true);
  assert.equal(packets.length, 1);
  entry.finish({ command: 'echo test', tag: '退出码 0', output: 'complete' });
  assert.equal(packets.length, 2);
  assert.equal(packets.at(-1).output, 'complete');
  assert.ok(packets.at(-1).done && packets.at(-1).replace);
  block.resolve(true);
  await wait(64);
  assert.equal(packets.length, 2);
  assert.equal(entry.watch, null);
});
test('unexpanded data never enters state, after subscribing receive a tail then deltas then final correction', async (t) => {
  const m = setup(t);
  await m.ask();
  const id = 'cmd-1',
    secret = 'on-demand-only';
  const event = m.agent.event;
  event('working', { id, type: 'commandExecution', command: 'cat private-output.txt' });
  event('output', { id, delta: secret });
  const packets = () => m.eventsSent.filter((x) => x.type === 'terminal');
  await until(() => m.state.terminals?.length === 1);
  assert.equal(packets().length, 0);
  assert.doesNotMatch(JSON.stringify(m.state), /private-output|on-demand-only/);
  const req = { id, turn: m.state.turn, token: 's1', open: true };
  await m.send('watchCommand', { ...req, turn: 'wrong' });
  assert.equal(packets().length, 0);
  await m.send('watchCommand', req);
  assert.equal(packets()[0].output, secret);
  for (const d of 'abcde') event('output', { id, delta: d });
  await until(() => packets().length > 1);
  assert.equal(packets()[1].output, 'abcde');
  assert.equal(packets()[1].from, secret.length);
  event('tool', {
    id,
    type: 'commandExecution',
    command: 'cat private-output.txt',
    exitCode: 0,
    aggregatedOutput: 'FINAL',
  });
  assert.ok(packets().at(-1).done);
  assert.equal(packets().at(-1).output, 'FINAL');
  m.agent.done();
  assert.ok(!m.state.terminals?.length);
  await m.send('detail', { id });
  assert.equal(m.eventsSent.at(-1).output, 'FINAL');
});
test('parallel commands, hidden views and thread switches keep live output and stop scoped', async (t) => {
  const m = setup(t);
  await m.ask();
  const owner = m.state.id,
    agent = m.agent,
    turn = m.state.turn;
  for (const id of ['x', 'y'])
    agent.event('working', { type: 'commandExecution', id, command: 'pwd' });
  await m.send('watchCommand', { id: 'x', turn, token: 'first', open: true });
  agent.event('output', { id: 'x', delta: 'before ' });
  agent.event('output', { id: 'y', delta: 'not-subscribed' });
  const packets = () => m.eventsSent.filter((x) => x.type === 'terminal');
  const count = packets().length;
  m.view.visible = false;
  m.visibility();
  agent.event('output', { id: 'x', delta: 'hidden' });
  m.view.visible = true;
  m.visibility();
  await m.send('new');
  agent.event('output', { id: 'x', delta: ' elsewhere' });
  await wait(80);
  assert.equal(packets().length, count);
  await m.send('switch', { id: owner });
  await m.send('watchCommand', { id: 'x', turn, token: 'again', open: true });
  assert.equal(packets().at(-1).output, 'before hidden elsewhere');
  await m.send('interrupt', { turn: 'stale', commandId: 'x' });
  await m.send('interrupt', { turn, commandId: 'gone' });
  assert.ok(agent.active);
  await m.send('interrupt', { turn, commandId: 'x' });
  assert.equal(agent.active, null);
  assert.equal(packets().at(-1).tag, '结果未确认');
  assert.doesNotMatch(JSON.stringify(packets()), /not-subscribed/);
});
test('native plan replaces steps, survives an encrypted restart, and never invents completion', async (t) => {
  const { boot } = await profile(t);
  const m = await boot();
  await m.ask();
  const before = structuredClone(steps);
  m.agent.event('plan', { plan: steps });
  await until(() => m.state.executionPlan);
  assert.deepEqual(m.state.executionPlan.steps, before);
  steps[0].step = 'changed in source';
  assert.deepEqual(m.state.executionPlan.steps, before);
  m.agent.event('plan', { plan: [{ step: 'invented', status: 'wrong' }] });
  m.agent.event('plan', {
    plan: [{ step: '<button>one</button>', status: 'completed' }, before[2]],
    explanation: 'adjusted',
  });
  await until(() => m.state.executionPlan?.revision === 2);
  assert.equal(m.state.items.filter((i) => i.kind === 'plan').length, 0);
  const turn = m.state.turn;
  await m.send('ask', {
    text: 'change direction',
    mode: 'steer',
    expectedTurn: turn,
    clientId: 'adjust',
  });
  assert.equal(m.ack.ok, true);
  assert.equal(m.agent.steered.text, 'change direction');
  complete(m);
  await m.send('ask', {
    text: 'stale request',
    mode: 'steer',
    expectedTurn: turn,
    clientId: 'stale',
  });
  assert.equal(m.ack.ok, false);
  await until(() => m.state.recovery?.saved);
  assert.equal(m.state.recovery.number, 1);
  assert.ok(!m.state.executionPlan);
  await m.close();
  const another = await boot();
  const old = another.state.items.filter((x) => x.kind === 'plan');
  assert.equal(old.length, 1);
  assert.equal(old[0].explanation, 'adjusted');
  assert.deepEqual(
    old[0].steps.map((x) => x.status),
    ['completed', 'pending'],
  );
  assert.equal(old[0].outcome, 'completed');
});
test('interruption freezes the last known plan; malformed steps and old events never affect a new turn', async (t) => {
  const m = setup(t);
  await m.ask();
  m.agent.event('plan', { plan: steps });
  await m.send('interrupt');
  const old = m.state.items.find((x) => x.kind === 'plan');
  assert.equal(old.outcome, 'interrupted');
  assert.equal(old.steps[1].status, 'inProgress');
  await m.ask();
  m.agent.event('plan', { plan: Array(200).fill(steps[0]) });
  m.agent.event('plan', { plan: [{ step: '', status: 'pending' }] });
  m.agent.event('proposal', { id: 'p', delta: 'draft' });
  await until(() => m.state.proposal === 'draft');
  assert.ok(!m.state.executionPlan);
  m.agent.event('tool', { id: 'p', type: 'plan', text: 'official text' });
  m.agent.done();
  assert.ok(!m.state.proposal);
  await m.send('detail', { id: 'p' });
  assert.equal(m.eventsSent.at(-1).body, 'official text');
});
test('scrolling backward and forward through 505 turns bounds the visible page and reaches every turn', () => {
  const s = {
    items: Array.from({ length: 505 }, (_, i) => [
      { kind: 'user', id: 'u' + i, text: String(i) },
      { kind: 'assistant', id: 'a' + i, text: String(i) },
    ]).flat(),
  };
  const seen = new Set();
  let n = 0;
  for (;;) {
    const page = Timeline.page(s);
    assert.ok(page.items.length <= 72);
    for (const i of page.items) seen.add(i.id);
    if (!page.older) break;
    Timeline.move(s, 'older');
    assert.ok(++n < 48);
  }
  assert.equal(seen.size, 1010);
  const anchor = Timeline.page(s).items[0].id;
  s.items.push({ kind: 'user', id: 'latest', text: 'new' });
  assert.equal(Timeline.page(s).items[0].id, anchor);
  while (Timeline.page(s).newer) {
    Timeline.move(s, 'newer');
    assert.ok(++n < 96);
  }
  assert.equal(Timeline.page(s).items.at(-1).id, 'latest');
  Timeline.move(s, 'latest');
  assert.equal(Timeline.page(s).items.length, 23);
});
test('projection patches suppress unchanged transcript and thread list, and restart with an authoritative snapshot', () => {
  const feed = new ViewFeed();
  const state = {
    type: 'state',
    seq: 1,
    id: 'a',
    project: 'test',
    threads: [{ title: 'stored' }],
    items: [
      { id: 'head', kind: 'user', text: 'x'.repeat(5000) },
      { id: 'last', kind: 'assistant', text: 'new' },
    ],
  };
  assert.equal(feed.state(state).type, 'state');
  feed.delta({ session: 'a', id: 'last', seq: 2, delta: 'er' });
  const msg = feed.state({
    ...state,
    seq: 3,
    items: [state.items[0], { ...state.items[1], text: 'newer' }],
  });
  assert.equal(msg.keep, 2);
  assert.equal(msg.type, 'patch');
  assert.equal(msg.threads, undefined);
  assert.ok(JSON.stringify(msg).length < 300);
  assert.equal(feed.state({ ...state, id: 'b', seq: 4 }).type, 'state');
  assert.equal(feed.state({ ...state, id: 'b', seq: 7 }).type, 'state');
  feed.reset();
  assert.equal(feed.state({ ...state, id: 'b', seq: 8 }).type, 'state');
});
test('steady output beyond the live cap transmits just the new suffix with an explicit cursor', async () => {
  const entry = new Live.Terminal({ id: 't', command: 'log' }, 0),
    packets = [];
  entry.append('a'.repeat(Live.CAP));
  entry.subscribe('sample', (msg) => packets.push(msg));
  entry.append('more\n');
  await until(() => packets.length === 2);
  assert.ok(packets[1].clipped);
  assert.equal(packets[1].drop, 5);
  assert.equal(packets[1].output, 'more\n');
  assert.equal(packets[1].baseRevision, packets[0].revision);
  assert.equal(packets[0].output.slice(5) + packets[1].output, entry.tail.value);
  entry.unsubscribe();
});
