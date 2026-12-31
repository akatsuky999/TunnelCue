'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
const { deferred, until } = require('./fixture');
const { Agent } = require('../source/agent');
const wait = () => new Promise((resolve) => setImmediate(resolve));
async function queuePair(m) {
  await m.ask();
  for (const text of ['A', 'B']) await m.send('ask', { mode: 'queue', text });
}
for (const status of ['failed', 'interrupted']) {
  test(status + ' pauses every queued item across a later success and disconnect', async (t) => {
    const m = setup(t);
    await queuePair(m);
    if (status === 'failed') {
      m.agent.active = null;
      m.agent.event('done', { status });
    } else await m.send('interrupt');
    assert.deepEqual(m.state.queue, []);
    assert.deepEqual(
      m.state.held.map((x) => x.text),
      ['A', 'B'],
    );
    await m.send('ask', { text: 'unrelated' });
    m.agent.done();
    await wait();
    assert.equal(m.agent.prompt[0], 'unrelated');
    await m.send('stop');
    assert.deepEqual(
      m.state.held.map((x) => x.text),
      ['A', 'B'],
    );
  });
}
for (const action of ['interrupt', 'cancelQueued']) {
  test(
    'waiting for a checkpoint: ' + action + ' cannot dispatch or lose the next unrelated draft',
    async (t) => {
      const gate = deferred();
      const m = setup(t, false, {
        capture: async (a) => {
          await gate.promise;
          return { thread: a.thread, rollout: 'saved' };
        },
      });
      await queuePair(m);
      const id = m.state.queue[0].id;
      m.agent.done();
      assert.equal(m.state.staging, true);
      assert.equal(m.state.queue[0].id, id);
      await m.send(action, { id });
      gate.resolve();
      await until(() => !m.state.staging && m.state.queue.length === 0);
      assert.deepEqual(
        m.state.held.map((x) => x.text),
        action === 'interrupt' ? ['A', 'B'] : ['B'],
      );
      assert.equal(m.agent.prompt[0], 'Hello');
    },
  );
}
test('a missed checkpoint prevents automatic dispatch and explains a blocked manual action', async (t) => {
  const m = setup(t, false, {
    capture: async () => {
      throw Error('fixture');
    },
  });
  await queuePair(m);
  m.agent.done();
  await until(() => m.state.held.length === 2);
  assert.equal(m.agent.prompt[0], 'Hello');
  await m.send('runQueued', { id: m.state.held[0].id });
  assert.match(m.errors.at(-1), /未能保存/);
  assert.equal(m.state.held.length, 2);
});
test('interruption while ping is pending keeps the draft and its attachments', async (t) => {
  const m = setup(t);
  await m.send('connect');
  m.v.window.showOpenDialog = async () => [m.v.Uri.joinPath(m.root, 'demo.js')];
  await m.send('attach');
  const check = deferred();
  m.agent.channel.ensureLive = () => check.promise;
  await m.send('draft', { text: 'keep' });
  const sending = m.send('ask', { text: 'keep', clientId: 'A' });
  await until(() => m.state.phase === 'connecting');
  await m.send('interrupt');
  check.resolve();
  await sending;
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.draft, 'keep');
  assert.equal(m.state.refs.length, 1);
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.staging, false);
  assert.equal(m.agent.prompt, undefined);
});
test('a pause while reading a file cancels before the request boundary', async (t) => {
  const m = setup(t);
  await m.send('connect');
  m.v.window.showOpenDialog = async () => [m.v.Uri.joinPath(m.root, 'demo.js')];
  await m.send('attach');
  m.slowRead = deferred();
  const sending = m.send('ask', { text: 'keep', clientId: 'B' });
  await until(() => m.reads > 0);
  await m.send('interrupt');
  await sending;
  m.slowRead.resolve();
  await wait();
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.refs.length, 1);
  assert.equal(m.agent.prompt, undefined);
  assert.ok(!m.state.items.some((x) => x.kind === 'user'));
});
test('a pending turn cannot start after a click on stop during target verification', async (t) => {
  const m = setup(t);
  await m.send('connect');
  const gate = deferred();
  let sent = 0,
    started = false;
  m.agent.ask = async (...args) => {
    started = true;
    await gate.promise;
    args[5]();
    sent++;
  };
  const p = m.send('ask', { text: 'do not start', clientId: 'C' });
  await until(() => started);
  await m.send('interrupt');
  gate.resolve();
  await p;
  assert.equal(sent, 0);
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.activity, null);
  assert.ok(!m.state.items.some((x) => x.kind === 'user'));
});
test('a turn/start timeout never produces a success acknowledgement or clears the draft', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.send('draft', { text: 'remember me' });
  m.agent.ask = async (...args) => {
    args[5]();
    m.agent.event('failed', 'turn/start 超时。');
    throw Error('timeout');
  };
  await m.send('ask', { text: 'remember me', clientId: 'D' });
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.phase, 'error');
  assert.equal(m.state.draft, 'remember me');
  assert.equal(m.state.items.filter((x) => x.kind === 'user').length, 1);
});
test('new composer reconnect clears transient failure and the permission spinner', async (t) => {
  const m = setup(t);
  await m.send('new');
  m.failStat = true;
  await m.send('connect');
  assert.equal(m.state.phase, 'error');
  m.failStat = false;
  await m.send('connect');
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.activity, null);
  assert.deepEqual(m.state.items, []);
});
test('timing separates setup and first text, counts overlapping tools once, and never records content', async (t) => {
  const m = setup(t);
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  await m.send('connect');
  assert.equal(m.state.idleTimeout, false);
  await m.send('idleTimeout', { enabled: true });
  await m.ask();
  assert.equal(m.agent.idleTimeout, true);
  const evt = m.agent.event;
  now = 120;
  evt('working', { id: 'one', type: 'commandExecution', command: 'cat file' });
  now = 123;
  evt('delta', { itemId: 'p', delta: 'progress' });
  now = 135;
  evt('working', { id: 'two', type: 'commandExecution', command: 'pwd' });
  now = 145;
  evt('tool', { id: 'one', type: 'commandExecution', status: 'completed' });
  now = 170;
  evt('tool', { id: 'two', type: 'commandExecution', status: 'completed' });
  now = 200;
  m.agent.done();
  assert.deepEqual(m.state.timing, { prepMs: 0, firstTextMs: 23, toolMs: 50, totalMs: 100 });
  await m.send('new');
  assert.equal(m.state.timing, undefined);
});
for (const idle of [true, false]) {
  test('renew only an opted-in deadline, on actual progress in this turn: ' + idle, async (t) => {
    const a = Object.assign(Object.create(Agent.prototype), {
      thread: 't',
      permissions: new Map([['t', 'ask']]),
      models: [{ id: 'm', efforts: ['high'] }],
      ensureTarget: async () => {},
      expires: Date.now() + 10000,
      rpc: async () => ({ turn: { id: 'r' } }),
      event: () => {},
    });
    await a.ask('demo', 'm', 'high', [], 'ask', undefined, idle);
    const turn = a.active;
    t.after(() => clearTimeout(turn.timer));
    const refresh = t.mock.method(turn.timer, 'refresh', () => {});
    const delta = (turnId, text) =>
      a.receive({
        method: 'item/agentMessage/delta',
        params: { turnId, threadId: 't', itemId: 'x', delta: text },
      });
    delta('other', 'wrong');
    delta('r', '');
    assert.equal(refresh.mock.callCount(), 0);
    delta('r', 'next');
    turn.abort();
    delta('r', 'late');
    assert.equal(refresh.mock.callCount(), idle ? 1 : 0);
  });
}
