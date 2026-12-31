'use strict';
const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { Vault, meta, profile, instructions, windows } = require('../source/rules');
const { setup } = require('./sidebar-fixture');
const { Agent } = require('../source/agent');
const { setTimeout: delay } = require('node:timers/promises');
const rule = '# Test\n' + Array.from({ length: 223 }, (_, i) => '完整规则 ' + i).join('\n');
const model = 'gpt-6.3-astra';
async function vault(t) {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vault7-')),
    keys = new Map();
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ctx = {
    globalStorageUri: { fsPath: tmp },
    secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) },
  };
  const a = new Vault(ctx);
  fs.writeFileSync(a.seed, rule, { mode: 0o600 });
  await a.init();
  return [a, await new Vault(ctx).init()];
}
test('atomic encrypted versions survive restart, no plaintext bootstrap or silent edits', async (t) => {
  const [a, b] = await vault(t);
  assert.ok(!fs.existsSync(a.seed));
  assert.equal(b.current().text, rule);
  assert.equal(fs.statSync(a.file).mode & 511, 384);
  assert.ok(!fs.readFileSync(a.file).includes('完整规则'));
  await a.save(rule + ' B', 1);
  await assert.rejects(b.save(rule + ' C', 1));
  assert.equal(b.current().version, 2);
  await b.save(b.read()[1].text, 2);
  assert.equal(a.current().text, rule);
  assert.equal(a.current().version, 3);
});
test('corruption blocks sending, UTF8 length and credential validation', async (t) => {
  const [a, b] = await vault(t);
  const data = fs.readFileSync(a.file);
  data[100] ^= 128;
  fs.writeFileSync(a.file, data);
  assert.throws(() => b.current());
  assert.equal(b.info().version, 0);
  for (const v of [' ', 'a\0b', '中'.repeat(45000), 'sk-' + 'q'.repeat(40)])
    assert.throws(() => meta(v));
});
test('context knobs are scoped, not available on unverified models', async (t) => {
  const [a] = await vault(t);
  assert.deepEqual(windows('unknown'), []);
  assert.throws(() => profile(a.current(), 'unknown', 872000));
  const lock = {
    agents: { enabled: false },
    features: { multi_agent: false, multi_agent_v2: false, subagent_thread_environments: false },
  };
  assert.deepEqual(instructions(profile(a.current(), model, 0)).config, lock);
  assert.deepEqual(instructions(profile(a.current(), model, 512000)), {
    config: { ...lock, model_context_window: 512000 },
    developerInstructions: rule,
  });
});
test('saving during a turn blocks stale queue and creates a new thread on next send', async (t) => {
  const m = setup(t);
  await m.ask();
  const id = m.state.id;
  await m.send('ask', { text: 'queued', mode: 'queue' });
  await m.send('saveRules', { text: rule, version: 1 });
  m.agent.done();
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.queue.length, 0);
  assert.equal(m.state.held.length, 1);
  assert.equal(m.state.stale, true);
  await m.ask();
  assert.notEqual(m.state.id, id);
  assert.equal(m.state.threadVersion, 2);
  assert.equal(m.agent.profiles.get(m.agent.thread).text, rule);
  assert.ok(!JSON.stringify(m.state).includes('完整规则'));
});
test('thread-local manual context only changes on creation, requests cannot forge sizes', async (t) => {
  const m = setup(t);
  m.modelInfo = { model, models: [{ id: model, efforts: ['low'] }] };
  await m.send('connect');
  const id = m.state.id;
  await m.send('window', { model, value: 512000 });
  assert.equal(m.state.window, 0);
  await m.send('new');
  assert.equal(m.state.window, 512000);
  assert.notEqual(m.state.id, id);
  await m.send('window', { model, value: 999999 });
  assert.ok(m.errors.length);
  await m.send('switch', { id });
  assert.equal(m.state.window, 0);
});
test('delta transport size remains bounded with 100 large tools; lazy payloads and errors', async (t) => {
  const m = setup(t);
  await m.ask();
  for (let i = 0; i < 100; i++)
    m.agent.event('tool', {
      id: 't' + i,
      type: 'commandExecution',
      command: "/bin/bash -lc 'squeue --me'",
      aggregatedOutput: 'x'.repeat(8192),
      exitCode: 0,
      status: 'completed',
    });
  m.agent.event('message', { id: 'p', phase: 'commentary', text: 'hidden' });
  m.agent.event('summary', { itemId: 'rr', summaryIndex: 0, delta: 'public summary' });
  m.agent.event('delta', { itemId: 'answer', delta: 'first' });
  await delay(90);
  m.agent.event('delta', { itemId: 'answer', delta: 'B' });
  await delay(90);
  const d = m.eventsSent.at(-1);
  assert.equal(d.type, 'delta');
  assert.equal(d.delta, 'B');
  const size = Buffer.byteLength(JSON.stringify(d));
  console.log('100-tool incremental UTF8 bytes', size);
  assert.ok(size < 2048);
  assert.equal(m.state.items[1].count, 100);
  assert.ok(!JSON.stringify(m.state).includes('/bin/bash'));
  await m.send('detail', { id: 't0' });
  assert.ok(m.eventsSent.at(-1).body.includes('squeue'));
  m.agent.event('message', { id: 'answer', phase: 'partial_answer', text: 'visible' });
  m.agent.event('tool', { id: 'bad', type: 'commandExecution', exitCode: 1, status: 'failed' });
  m.agent.done();
  assert.equal(m.state.items.at(-1).warning, true);
  assert.equal(m.state.items.at(-2).text, 'visible');
});
test('manual compaction needs matching lifecycle, never accepts empty acknowledgement as proof', async () => {
  for (const complete of [true, false]) {
    const events = [],
      a = Object.create(Agent.prototype);
    Object.assign(a, {
      ensureTarget: async () => {},
      thread: 'p',
      profiles: new Map(),
      permissions: new Map(),
      expires: Date.now() + 60000,
      rpc: async (method) => {
        assert.equal(method, 'thread/compact/start');
        return {};
      },
      event: (k, d) => events.push([k, d]),
    });
    await a.compact();
    assert.equal(events.length, 0);
    const send = (method, data) =>
      a.receive({ method, params: { threadId: 'p', turnId: 't', ...data } });
    send('turn/started', { turn: { id: 't' } });
    send('item/started', { item: { type: 'contextCompaction', id: 'c' } });
    send('item/completed', { item: { type: 'contextCompaction', id: complete ? 'c' : 'wrong' } });
    send('turn/completed', { turn: { id: 't', status: 'completed' } });
    assert.equal(events.at(-1)[1].compactOk, complete);
    assert.equal(a.active, null);
  }
});

test('an unexpected child thread is fatal, even while idle', () => {
  const a = {
    thread: 'p',
    fail(e) {
      this.error = e;
    },
  };
  Agent.prototype.receive.call(a, {
    method: 'thread/started',
    params: { thread: { id: 'c', parentThreadId: 'p' } },
  });
  assert.match(a.error.message, /单代理/);
});
test('approval requests on behalf of another thread are always declined', async () => {
  const a = {
    active: Object.assign(new AbortController(), { id: 't' }),
    thread: 'p',
    authorize() {
      throw Error('unexpected approval');
    },
    send(m) {
      this.result = m.result;
    },
  };
  await Agent.prototype.serverRequest.call(a, 1, 'item/commandExecution/requestApproval', {
    threadId: 'c',
    turnId: 't',
  });
  assert.equal(a.result.decision, 'decline');
});
test('no Ultra setting or child diagnostic in view', () => {
  for (const file of ['view.js', 'chat.js', 'extension.js', 'diagnostic.js'])
    assert.doesNotMatch(
      fs.readFileSync(path.resolve(__dirname, '../source', file), 'utf8'),
      /Ultra|ultra|子代理|spawn_agent/,
    );
});
