'use strict';
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { setup } = require('./sidebar-fixture');
const { deferred, until } = require('./fixture');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  os = require('node:os'),
  path = require('node:path');
const model = 'gpt-6.3-astra',
  alt = 'fixture-standard';
const entry = {
  id: model,
  efforts: ['low', 'high', 'persistent'],
  effort: 'high',
};
function models() {
  return {
    model,
    effort: 'high',
    models: [{ ...entry }, { id: alt, efforts: ['high'], effort: 'high' }],
  };
}
async function session(t, opts = {}) {
  const m = setup(t, false, opts);
  m.modelInfo = models();
  await m.send('connect');
  assert.equal(m.state.phase, 'ready');
  return m;
}
test('reject invalid context sizes without opening another connection', async (t) => {
  const m = await session(t);
  for (const value of [50000, 872001, 512000.1, '128000', null, NaN])
    await m.send('window', { model, value, keep: true });
  assert.equal(m.state.window, 0);
  assert.equal(m.agents.length, 1);
});
function prepare(opts = {}) {
  return {
    credential: { grant: 'fixture' },
    ...opts,
    async open(a, m) {
      a.grant = 'fixture';
      Object.assign(a.channel.info, { user: 'fixture', cwd: a.root.path });
      a.catalog = [{ slug: model, context_window: 272000 }];
      await a.startThread();
      if (a.saved) {
        a.lastCompleted = { thread: a.thread, turn: a.saved.turn, model };
        const p = a.profiles.get(a.thread);
        a.profiles.set(a.thread, { ...p, window: a.saved.window });
      }
      if (m.holdOpen) await m.holdOpen.promise;
      if (m.failCandidate) throw Error('mock rejection');
      return { ...m.modelInfo, host: a.channel.info.host };
    },
    async capture(a) {
      const p = a.profiles.get(a.thread),
        turn = randomUUID();
      a.lastCompleted = { thread: a.thread, turn, model };
      return {
        ...a.channel.info,
        thread: a.thread,
        turn,
        model,
        window: p.window,
        root: a.root.toString(),
        rulesHash: p.hash,
        rollout: 'MOCK',
      };
    },
  };
}
test('connected blank session applies new size without changing the UI conversation or the default', async (t) => {
  const m = await session(t, prepare());
  const id = m.state.id;
  const old = m.agent;
  await m.send('window', { model, value: 632100, keep: true });
  assert.deepEqual(m.errors, []);
  assert.equal(m.state.window, 632100);
  assert.equal(m.state.nextWindow, 0);
  assert.equal(m.state.id, id);
  assert.ok(old.closed);
  assert.equal(m.state.permission, 'ask');
  assert.ok(!m.agent.prompt);
});
test('host transaction preserves the same encrypted conversation, draft, effort and permission across reload', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'resize-'));
  const keys = new Map(),
    cleanup = [];
  async function open() {
    const m = setup({ after: (f) => cleanup.push(f) }, false, prepare({ base, keys }));
    m.modelInfo = models();
    await until(() => m.api.status().historyReady && m.state.rules.version && m.state.id);
    return m;
  }
  t.after(async () => {
    for (const done of cleanup) await done();
    await fs.rm(base, { recursive: true, force: true });
  });
  const m = await open();
  await m.send('connect');
  await m.send('permission', { mode: 'ask' });
  await m.ask();
  m.agent.event('message', { id: 'first', phase: 'final_answer', text: 'saved' });
  m.agent.event('usage', { last: { totalTokens: 133000 }, modelContextWindow: 258400 });
  m.agent.done();
  await until(() => m.api.status().historySaved);
  const id = m.state.id,
    thread = m.agent.thread,
    old = m.agent;
  await m.send('window', { model, value: 128000, keep: true });
  assert.match(m.errors.pop(), /用量超过/);
  assert.equal(old.closed, undefined);
  assert.equal(m.state.window, 0);
  m.failCandidate = true;
  await m.send('window', { model, value: 512000, keep: true });
  assert.match(m.errors.pop(), /mock rejection/);
  assert.equal(m.state.id, id);
  assert.equal(m.state.window, 0);
  assert.equal(old.closed, undefined);
  m.failCandidate = false;
  m.holdOpen = deferred();
  const pending = m.send('window', { model, value: 512000, keep: true });
  await until(() => m.state.resizing && m.agents.length === 3);
  await m.send('draft', { text: 'live edit' });
  await m.send('ask', { text: 'locked', clientId: 'skip' });
  assert.equal(m.ack.ok, false);
  assert.equal(m.agent.prompt, undefined);
  m.holdOpen.resolve();
  await pending;
  assert.deepEqual(m.errors, []);
  assert.equal(m.agent.thread, thread);
  assert.equal(m.state.window, 512000);
  assert.equal(m.state.nextWindow, 0);
  assert.equal(m.state.usage.last.totalTokens, 133000);
  assert.equal(m.state.usage.modelContextWindow, null);
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.state.draft, 'live edit');
  assert.equal(m.state.items.at(-1).text, 'saved');
  assert.equal(old.closed, true);
  await m.ext.deactivate();
  const restored = await open();
  assert.equal(restored.state.id, id);
  assert.equal(restored.state.window, 512000);
  assert.equal(restored.state.draft, 'live edit');
  await restored.send('window', { model, value: 872000, keep: true });
  assert.deepEqual(restored.errors, []);
  assert.equal(restored.state.id, id);
  assert.equal(restored.agent.thread, thread);
  assert.equal(restored.state.window, 872000);
  assert.equal(restored.state.permission, 'ask');
  await restored.send('ask', { text: 'new request' });
  assert.equal(restored.agent.prompt[2], 'high');
  assert.equal(restored.state.items.filter((row) => row.id === 'first').length, 1);
  restored.agent.done();
  await restored.ext.deactivate();
});
