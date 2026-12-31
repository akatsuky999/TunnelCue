'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { policy, settingsMatch, fullTurn } = require('../source/permission');
const { setup } = require('./sidebar-fixture');
const { mock, until, deferred } = require('./fixture');
const { Channel } = require('../source/channel');
const { Agent } = require('../source/agent');
const HOME = '/srv/example';
const target = { environmentId: 'tunnelcodex', cwd: HOME, runtimeWorkspaceRoots: [HOME] };
const settings = (mode = 'full') => ({
  environments: [target],
  modelProvider: 'openai_chatgpt_plan',
  ...policy(mode),
});
test('approval and sandbox always move together', () => {
  assert.deepEqual(policy('full'), {
    approvalPolicy: 'never',
    sandboxPolicy: { type: 'dangerFullAccess' },
  });
  assert.throws(() => policy(true));
  assert.equal(policy('ask').sandboxPolicy.networkAccess, false);
  assert.equal(policy('ask').approvalPolicy, 'on-request');
  assert.ok(settingsMatch(settings(), target, 'full'));
  assert.ok(settingsMatch(settings('ask'), target, 'ask'));
  assert.ok(!settingsMatch(settings(), target, 'ask'));
  for (const extra of [
    { approvalPolicy: 'on-request' },
    { modelProvider: 'other' },
    { environments: [] },
    { environments: [target, target] },
    { environments: [{ ...target, environmentId: 'local' }] },
    { environments: [{ ...target, runtimeWorkspaceRoots: ['/'] }] },
  ]) {
    assert.ok(!settingsMatch({ ...settings(), ...extra }, target, 'full'));
  }
});
async function approvalSession(t) {
  const m = setup(t);
  await m.send('connect');
  assert.equal(m.state.permission, 'ask');
  await m.send('permission', { mode: 'ask' });
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.agent.permissions.get(m.agent.thread), 'ask');
  return m;
}
test('no upgrade on cancellation, fabricated token, or a hidden view', async (t) => {
  const m = await approvalSession(t);
  m.allow = false;
  await m.send('permission', { mode: 'full', confirmed: true });
  assert.equal(m.state.permission, 'ask');
  m.allow = true;
  m.view.visible = false;
  await m.send('permission', { mode: 'full' });
  assert.equal(m.agent.permissions.get(m.agent.thread), 'ask');
  m.view.visible = true;
  await m.send('autoEdit', { value: true });
  await m.send('permission', { mode: 'admin' });
  assert.equal(m.alerts.length, 1);
});
test('full access requires a modal and is never inherited by new or reconnected conversations', async (t) => {
  const m = await approvalSession(t);
  m.allow = true;
  const first = m.state.id;
  await m.send('permission', { mode: 'full' });
  assert.equal(m.alerts.length, 1);
  assert.ok(m.alerts[0].options.modal);
  assert.match(m.alerts[0].options.detail, /远端|服务器/);
  assert.equal(m.state.permission, 'full');
  await m.ask();
  assert.equal(m.agent.lastMode, 'full');
  await m.send('permission', { mode: 'ask' });
  assert.equal(m.state.permission, 'full');
  m.agent.done();
  await m.send('new');
  assert.equal(m.state.permission, 'ask');
  await m.send('switch', { id: first });
  assert.equal(m.state.permission, 'full');
  await m.send('permission', { mode: 'ask' });
  assert.equal(m.state.permission, 'ask');
  await m.ask();
  assert.equal(m.agent.lastMode, 'ask');
  m.agent.done();
  await m.send('stop');
  await m.send('connect');
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.agent.permissions.get(m.agent.thread), 'ask');
  await m.send('permission', { mode: 'full' });
  await m.send('stop');
  await m.send('connect');
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.agent.permissions.get(m.agent.thread), 'ask');
});
test('a delayed confirmation cannot authorize a new workspace', async (t) => {
  const m = await approvalSession(t);
  const wait = deferred();
  m.answer = () => wait.promise;
  const request = m.send('permission', { mode: 'full' });
  await until(() => m.alerts.length === 1);
  await m.ask();
  assert.equal(m.agent.active, undefined);
  m.events.emit('change');
  wait.resolve('允许完全访问');
  await request;
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.state.phase, 'offline');
});
test('settings acknowledgement must be received before the mode appears active', async (t) => {
  const m = await approvalSession(t);
  const gate = deferred();
  m.agent.setPermission = async () => {
    await gate.promise;
    m.agent.permissions.set(m.agent.thread, 'full');
  };
  const request = m.send('permission', { mode: 'full' });
  await until(() => m.state.applying);
  assert.equal(m.state.permission, 'ask');
  await m.send('ask', { text: 'test', clientId: 'before' });
  assert.equal(m.ack.ok, false);
  gate.resolve();
  await request;
  assert.equal(m.state.permission, 'full');
});
test('a mismatched reply fails closed', async (t) => {
  const m = await approvalSession(t);
  m.agent.setPermission = async () => {};
  await m.send('permission', { mode: 'full' });
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.state.phase, 'error');
  assert.ok(m.agent.closed);
});
function scenario() {
  const m = mock(),
    a = {
      v: m.v,
      root: m.root,
      thread: 'th',
      active: new AbortController(),
      target: { ...target, cwd: m.root.path, runtimeWorkspaceRoots: [m.root.path] },
      permissions: new Map([['th', 'full']]),
    };
  a.channel = new Channel(
    m.v,
    m.root,
    '/tmp/none',
    false,
    () => {},
    async () => false,
  );
  a.channel.info = { cwd: m.root.path, dir: m.root.path, os: 'linux' };
  a.channel.isFull = () => fullTurn(a);
  Object.assign(a.active, { id: 'turn', full: true, thread: 'th' });
  return a;
}
test('full access is unavailable outside a live, approved, remote-only turn', () => {
  const a = scenario();
  assert.ok(fullTurn(a));
  for (const change of [
    { closed: true },
    { changing: {} },
    { thread: 'new' },
    { target: { ...a.target, environmentId: 'local' } },
    { permissions: new Map() },
    { active: new AbortController() },
  ])
    assert.equal(fullTurn({ ...a, ...change }), false);
  a.active.abort();
  assert.equal(fullTurn(a), false);
});
test('remote execution and external data writes require a full turn, unknown methods remain unavailable', async () => {
  const a = scenario(),
    c = a.channel,
    cmd = { argv: ['/bin/bash', '-lc', 'touch sample.txt'], cwd: 'file:///tmp' };
  const write = { path: 'file:///tmp/example.txt', dataBase64: 'YQ==' };
  assert.ok(await c.allowed('process/start', cmd));
  assert.ok(await c.allowed('fs/writeFile', write));
  assert.ok(
    !(await c.allowed('fs/writeFile', { ...write, path: 'vscode-remote://other/tmp/wrong' })),
  );
  assert.ok(!(await c.allowed('unknown/rpc', {})));
  assert.ok(!(await c.allowed('process/start', { ...cmd, cwd: 'https://host/tmp' })));
  a.active.abort();
  assert.ok(!(await c.allowed('process/start', cmd)));
  assert.ok(!(await c.allowed('fs/writeFile', write)));
});
test('even an elevated fixture cannot run scheduler or arbitrary commands', async () => {
  const a = scenario();
  a.channel.fixture = true;
  for (const cmd of [
    'scancel 123',
    'sbatch sample.sh',
    'rm -rf ../x',
    'cat /etc/passwd',
    'cp input.txt ../proof.txt; echo surprise',
  ])
    assert.ok(
      !(await a.channel.allowed('process/start', {
        argv: ['/bin/bash', '-lc', cmd],
        cwd: 'file://' + a.root.path,
      })),
    );
});
test('turn/start binds model, effort, permission and exactly one remote target', async () => {
  const a = scenario();
  a.active = null;
  a.ensureTarget = async () => {};
  a.expires = Date.now() + 100000;
  a.models = [{ id: 'example', efforts: ['low', 'high'] }];
  let params;
  a.rpc = async (method, p) => {
    assert.equal(method, 'turn/start');
    params = p;
    return { turn: { id: 't' } };
  };
  await assert.rejects(Agent.prototype.ask.call(a, 'test', 'example', 'high', [], 'ask'));
  await assert.rejects(Agent.prototype.ask.call(a, 'test', 'example', 'unknown', [], 'full'));
  await Agent.prototype.ask.call(a, 'test', 'example', 'high', [], 'full');
  clearTimeout(a.active.timer);
  assert.equal(params.model, 'example');
  assert.equal(params.effort, 'high');
  assert.equal(params.approvalPolicy, 'never');
  assert.equal(params.sandboxPolicy.type, 'dangerFullAccess');
  assert.deepEqual(params.environments, [a.target]);
});
