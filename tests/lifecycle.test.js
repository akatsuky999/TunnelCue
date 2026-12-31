'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
const { History } = require('../source/history');
const { profile, complete } = require('./profile-fixture');
const { until, deferred } = require('./fixture');

const model = 'gpt-6.3-astra',
  other = 'gpt-6.2-sol';
async function manual(t) {
  const m = setup(t);
  m.modelInfo = {
    model,
    effort: 'high',
    models: [model, other].map((id) => ({ id, efforts: ['low', 'high'], effort: 'high' })),
  };
  await m.send('connect');
  await m.send('permission', { mode: 'ask' });
  await m.send('window', { model, value: 512000, now: true });
  await m.send('connect');
  assert.equal(m.state.window, 512000);
  assert.equal(m.state.permission, 'ask');
  return m;
}
test('model-driven fork from a sized context preserves the approval opt-out through dispatch', async (t) => {
  const m = await manual(t);
  const before = m.state.id;
  await m.send('model', { model: other, effort: 'low' });
  assert.notEqual(m.state.id, before);
  assert.equal(m.state.model, other);
  assert.equal(m.state.permission, 'ask');
  await m.ask();
  assert.equal(m.agent.lastMode, 'ask');
  assert.equal(m.agent.prompt[1], other);
  assert.equal(m.agent.prompt[2], 'low');
});
test('a stale model-change confirmation cannot fork or override another session', async (t) => {
  const m = await manual(t);
  const gate = deferred();
  m.v.window.showInformationMessage = () => gate.promise;
  const fork = m.send('model', { model: other });
  await m.send('new');
  const id = m.state.id;
  gate.resolve('新建对话');
  await fork;
  assert.equal(m.state.id, id);
  assert.notEqual(m.state.model, other);
});
test('temporary history failure: retry in place, preserve drafts, recover old entries and avoid inference', async (t) => {
  const { boot } = await profile(t);
  const a = await boot();
  const old = a.state.id;
  await a.ask();
  complete(a, 'encrypted base');
  await a.close();
  const init = History.prototype.init;
  let count = 0;
  t.mock.method(History.prototype, 'init', async function () {
    if (++count === 1) throw Error('temporary lock');
    return init.call(this);
  });
  const m = await boot();
  assert.match(m.state.historyError, /无法加载/);
  await m.send('new');
  const created = m.state.id;
  await m.send('draft', { text: 'unsubmitted, keepthetext' });
  await Promise.all([m.send('retryHistory'), m.send('retryHistory')]);
  assert.equal(count, 2);
  assert.equal(m.state.id, created);
  assert.equal(m.state.draft, 'unsubmitted, keepthetext');
  assert.equal(m.api.status().historyReady, true);
  assert.ok(m.state.threads.some((x) => x.id === old));
  assert.equal(m.agents.length, 0);
  await m.close();
  const reopened = await boot();
  await reopened.send('switch', { id: created });
  assert.equal(reopened.state.draft, 'unsubmitted, keepthetext');
  await reopened.send('switch', { id: old });
  assert.equal(reopened.state.items.at(-1).text, 'encrypted base');
  assert.equal(reopened.agents.length, 0);
});
test('connect retries a previously unavailable history scope without closing its draft', async (t) => {
  const { boot } = await profile(t);
  const init = History.prototype.init;
  let calls = 0;
  t.mock.method(History.prototype, 'init', async function () {
    if (!calls++) throw Error('storage temporarily unavailable');
    return init.call(this);
  });
  const m = await boot();
  await m.send('new');
  const id = m.state.id;
  await m.send('draft', { text: 'reconnect test' });
  await m.send('connect');
  assert.equal(m.api.status().historyReady, true);
  assert.equal(m.state.id, id);
  assert.equal(m.agent.prompt, undefined);
  await m.close();
  const restored = await boot();
  assert.equal(restored.state.draft, 'reconnect test');
});
test('removing the last paused entry is durable and never leaves a false interruption on restart', async (t) => {
  const { boot } = await profile(t);
  const m = await boot();
  await m.ask();
  await m.send('ask', { mode: 'queue', text: 'not sent' });
  await m.send('interrupt');
  await until(() => m.api.status().historySaved);
  assert.equal(m.state.held.length, 1);
  await m.send('cancelQueued', { id: m.state.held[0].id });
  await m.close();
  const restored = await boot();
  assert.ok(!restored.state.items.some((i) => /上次连接中断|未发送的排队消息/.test(i.text)));
  assert.equal(restored.agents.length, 0);
});
