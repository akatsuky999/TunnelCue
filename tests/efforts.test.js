'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
const E = require('../source/efforts');
const { Agent } = require('../source/agent');
const { policy } = require('../source/permission');
const models = Array.from({ length: 9 }, (_, index) => ({
  id: 'test-model-' + index,
  label: 'Fixture ' + index,
  efforts: [
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
    ...(index < 7 ? ['ultra'] : []),
    ...(index === 0 ? ['persistent'] : []),
  ],
  effort: index > 0 && index < 5 ? 'low' : 'medium',
}));
const model = models[0].id;
const defaults = ['low', 'medium', 'high', 'xhigh'];
function prepare(t) {
  const m = setup(t);
  m.modelInfo = { models, model, effort: 'xhigh' };
  m.extra = (key, enabled = true) => m.send('extra', { key, enabled });
  m.mode = (effort) => m.send('model', { model, effort });
  m.toggle = (enabled) => m.send('persistent', { enabled });
  return m;
}
test('default picker filters a synthetic catalog without rewriting it', () => {
  for (const m of E.menuModels(models, E.visibility())) assert.deepEqual(m.efforts, defaults);
  assert.equal(models[0].efforts.length, 7);
  const ultra = E.visibility({ max: 1, ultra: true, persistent: true });
  assert.deepEqual(E.levels(models[0], ultra), defaults);
  assert.deepEqual(E.levels(models.at(-1), ultra), defaults);
  assert.deepEqual(E.levels({ efforts: ['low', 'high'] }, ultra), ['low', 'high']);
  assert.deepEqual(E.levels({ efforts: ['minimal'] }, ultra), ['minimal']);
  for (const choice of ['max', 'ultra', 'persistent'])
    assert.equal(E.restore(models[0], E.visibility(), choice), 'medium');
});
test('hidden efforts, unknown keys and forged persistent choices rejected before turn/start', async (t) => {
  const m = prepare(t);
  await m.send('connect');
  await m.send('permission', { mode: 'ask' });
  for (const k of [...E.advanced, 'ultra']) await m.mode(k);
  await m.toggle(true);
  await m.extra('full');
  await m.extra('persistent', 'true');
  assert.equal(m.errors.length, 6);
  assert.equal(m.state.effort, 'xhigh');
  assert.equal(m.state.persistent, false);
  await m.ask();
  assert.deepEqual(m.agent.prompt, ['Hello', model, 'xhigh']);
  assert.equal(m.agent.lastMode, 'ask');
});
test('Max passes through, Ultra stays disabled and visibility never changes permissions', async (t) => {
  const m = prepare(t);
  await m.extra('max');
  await m.send('connect');
  await m.send('permission', { mode: 'ask' });
  assert.equal(m.state.models[0].efforts.length, 5);
  await m.mode('max');
  await m.ask();
  assert.equal(m.agent.prompt[2], 'max');
  m.agent.done();
  await m.extra('ultra');
  await m.mode('ultra');
  assert.equal(m.state.extras.ultra, undefined);
  assert.equal(m.state.effort, 'max');
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.errors.length, 2);
});
test('Persistent is separate, locks slider, restores effort, never leaks into a new thread or another model', async (t) => {
  const m = prepare(t);
  await m.send('connect');
  const id = m.state.id;
  await m.extra('persistent');
  await m.toggle(true);
  await m.mode('medium');
  assert.equal(m.errors.length, 1);
  assert.equal(m.state.effort, 'xhigh');
  await m.ask();
  assert.equal(m.agent.prompt[2], 'persistent');
  await m.toggle(false);
  assert.equal(m.state.persistent, true);
  await m.send('interrupt');
  assert.equal(m.state.phase, 'ready');
  await m.send('new');
  assert.equal(m.state.persistent, false);
  await m.send('switch', { id });
  assert.equal(m.state.persistent, true);
  await m.toggle(false);
  await m.ask();
  assert.equal(m.agent.prompt[2], 'xhigh');
  m.agent.done();
  await m.toggle(true);
  await m.send('model', { model: models[8].id });
  assert.equal(m.state.persistent, false);
  await m.toggle(true);
  assert.equal(m.errors.length, 2);
  await m.ask();
  assert.equal(m.agent.prompt[2], 'medium');
});
test('slash commands consume only an explicit command and block unsupported, busy and hidden requests', async (t) => {
  const m = prepare(t);
  await m.send('connect');
  const ask = (text) => m.send('ask', { text, clientId: 'check' });
  await ask('/goal run');
  assert.equal(m.ack.ok, false);
  assert.equal(m.agent.prompt, undefined);
  await m.extra('persistent');
  await ask('/goal do it\ncarefully');
  assert.deepEqual(m.agent.prompt, ['do it\ncarefully', model, 'persistent']);
  await ask('/persistent off');
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.queue.length, 0);
  m.agent.done();
  await ask('/persistent off');
  assert.equal(m.state.persistent, false);
  await ask('/goals');
  assert.equal(m.agent.prompt[0], '/goals');
  m.agent.done();
  await ask('/persistent');
  assert.equal(m.state.persistent, true);
  await m.extra('persistent', false);
  assert.equal(m.state.persistent, false);
});
test('advanced turns have no UI time limit and retain turn/interrupt', async () => {
  for (const effort of E.advanced) {
    const a = {
      thread: 'parent',
      expires: Date.now() + 100000,
      models,
      permissions: new Map([['parent', 'ask']]),
      ensureTarget: async () => {},
      rpc: async (method, p) => {
        if (method === 'turn/start') {
          assert.equal(p.effort, effort);
          return { turn: { id: 't' } };
        }
        assert.equal(method, 'turn/interrupt');
        assert.equal(p.turnId, 't');
      },
    };
    await Agent.prototype.ask.call(a, 'test', model, effort);
    assert.equal(a.active.timer, undefined);
    a.active.started = true;
    await Agent.prototype.interrupt.call(a);
    assert.equal(a.active.signal.aborted, true);
    clearTimeout(a.active.timer);
  }
});
const target = {
  cwd: '/project',
  environmentId: 'tunnelcodex',
  runtimeWorkspaceRoots: ['/project'],
};
test('forged Ultra is blocked by the Agent even if a catalog lists it', async () => {
  await assert.rejects(
    Agent.prototype.ask.call(
      { thread: 'p', models, expires: Date.now() + 60000 },
      'test',
      model,
      'ultra',
    ),
    /推理强度/,
  );
});
test('model or effort downgrade receipt fails closed', () => {
  const a = {
    thread: 'p',
    active: { thread: 'p', model, effort: 'xhigh' },
    target,
    permissions: new Map([['p', 'ask']]),
    fail(e) {
      this.error = e;
    },
  };
  const settings = {
    ...policy('ask'),
    environments: [target],
    modelProvider: 'openai_chatgpt_plan',
    model,
    effort: 'xhigh',
  };
  const send = (extra) =>
    Agent.prototype.receive.call(a, {
      method: 'thread/settings/updated',
      params: { threadId: 'p', threadSettings: { ...settings, ...extra } },
    });
  send({});
  assert.equal(a.error, undefined);
  for (const change of [{ model: 'other' }, { effort: 'max' }]) {
    a.error = null;
    send(change);
    assert.match(a.error.message, /模型或强度/);
  }
});
test('unexpected collaboration stops the connection', () => {
  const a = {
    thread: 'p',
    active: { id: 't' },
    fail(e) {
      this.error = e;
    },
  };
  Agent.prototype.receive.call(a, {
    method: 'item/started',
    params: { threadId: 'p', turnId: 't', item: { type: 'subAgentActivity' } },
  });
  assert.match(a.error.message, /单代理/);
});
test('early stop is latched until the matching turn starts and never sent twice', async () => {
  const calls = [];
  const a = Object.create(Agent.prototype);
  const turn = Object.assign(new AbortController(), { id: 't', thread: 'p', children: new Map() });
  Object.assign(a, {
    thread: 'p',
    active: turn,
    rpc: async (m, p) => {
      calls.push([m, p]);
    },
    event: () => {},
  });
  await a.interrupt();
  assert.equal(turn.signal.aborted, true);
  assert.deepEqual(calls, []);
  const start = (id) =>
    a.receive({ method: 'turn/started', params: { threadId: 'p', turn: { id } } });
  start('old');
  assert.deepEqual(calls, []);
  start('t');
  start('t');
  await a.interrupt();
  a.receive({
    method: 'turn/completed',
    params: { threadId: 'p', turn: { id: 't', status: 'interrupted' } },
  });
  assert.deepEqual(calls, [['turn/interrupt', { threadId: 'p', turnId: 't' }]]);
  assert.equal(a.active, null);
});
test('interrupt handles the app-server registration race without resending input', async () => {
  const a = Object.create(Agent.prototype);
  let calls = 0;
  const turn = Object.assign(new AbortController(), { id: 't', thread: 'p', started: true });
  Object.assign(a, {
    thread: 'p',
    active: turn,
    rpc: async (method, p) => {
      assert.equal(method, 'turn/interrupt');
      assert.equal(p.turnId, 't');
      if (++calls === 1) throw Error('no active turn to interrupt');
    },
  });
  await a.interrupt();
  clearTimeout(turn.timer);
  assert.equal(calls, 2);
});
