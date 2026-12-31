'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
const { until } = require('./fixture');
test('local window stays inactive, no auth process', async (t) => {
  const m = setup(t, true);
  assert.equal(m.available, false);
  await m.send('connect');
  assert.equal(m.agent, undefined);
});
test('switching tabs preserves model, ongoing stream and same session', async (t) => {
  const m = setup(t);
  await m.send('connect');
  const id = m.state.id;
  assert.equal(m.options.webviewOptions.retainContextWhenHidden, true);
  await m.send('model', { model: 'm', effort: 'high' });
  await m.ask();
  assert.deepEqual(m.agent.prompt, ['Hello', 'm', 'high']);
  m.view.visible = false;
  m.agent.event('delta', { itemId: 'i', delta: 'abc' });
  m.agent.event('message', { id: 'i', text: 'abcdef' });
  m.agent.event('done', { status: 'completed' });
  m.view.visible = true;
  m.visibility();
  assert.equal(m.state.id, id);
  assert.equal(m.state.items.at(-1).text, 'abcdef');
  assert.equal(m.state.effort, 'high');
});
test('remote filesystem failure blocks new model input', async (t) => {
  const m = setup(t);
  await m.send('connect');
  m.failStat = true;
  await m.ask();
  assert.equal(m.agent.closed, true);
  assert.equal(m.agent.prompt, undefined);
  assert.equal(m.state.phase, 'error');
});
test('home selection is only a hint, not a connection or filesystem read', (t) => {
  const m = setup(t);
  m.v.workspace.workspaceFolders = [{ uri: m.root.with({ path: '/srv/example' }) }];
  m.events.emit('change');
  assert.equal(m.state.project, '/srv/example');
  assert.equal(m.state.phase, 'offline');
  assert.equal(m.agent, undefined);
  assert.equal(m.reads, 0);
});
test('draft creation is instant and leaves the live agent, permission, title and attachments intact', async (t) => {
  const m = setup(t);
  await m.send('connect');
  const original = m.state.id,
    agent = m.agent;
  await m.send('rename', { title: 'Research' });
  assert.equal(m.state.permission, 'ask');
  await m.send('permission', { mode: 'ask' });
  assert.equal(m.state.permission, 'ask');
  m.v.window.showOpenDialog = async () => [m.v.Uri.joinPath(m.root, 'demo.js')];
  await m.send('attach');
  assert.equal(m.reads, 0);
  await m.send('new');
  const id = m.state.id;
  assert.notEqual(id, original);
  assert.equal(m.state.permission, 'ask');
  assert.deepEqual(m.state.refs, []);
  assert.equal(agent.thread, 'thread-1');
  assert.equal(m.state.phase, 'draft');
  assert.equal(m.agents.length, 1);
  await m.send('switch', { id: original });
  assert.equal(m.state.title, 'Research');
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.agent, agent);
  assert.equal(agent.thread, 'thread-1');
  assert.equal(m.state.refs.length, 1);
  await m.send('forget', { id });
  assert.equal(m.state.threads.length, 1);
  assert.equal(agent.lastRPC, undefined);
  await m.send('stop');
  assert.ok(agent.closed);
  assert.equal(m.state.threads.length, 1);
  assert.equal(m.state.title, 'Research');
});
test('offline first message connects and acknowledges after handoff, no silent resend', async (t) => {
  const m = setup(t);
  await m.send('ask', { text: '检查队列', clientId: 'first' });
  assert.equal(m.agent.prompt[0], '检查队列');
  assert.equal(m.ack.ok, true);
  await m.recv({
    contextId: m.state.contextId,
    type: 'ask',
    session: 'expired',
    text: 'oops',
    clientId: 'late',
  });
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.queue.length, 0);
});
test('queued messages run in order; steering never creates a second turn', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.ask();
  await m.send('ask', { mode: 'queue', text: 'second' });
  await m.send('ask', { mode: 'queue', text: 'third' });
  assert.equal(m.state.queue.length, 2);
  assert.equal(m.agent.prompt[0], 'Hello');
  await m.send('ask', { mode: 'steer', text: 'urgent' });
  assert.equal(m.agent.steered.text, 'urgent');
  assert.equal(m.agent.prompt[0], 'Hello');
  m.agent.done();
  await until(() => m.agent.prompt[0] === 'second');
  assert.equal(m.state.queue.length, 1);
  await m.send('cancelQueued', { id: m.state.queue[0].id });
  m.agent.done();
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.queue.length, 0);
});
test('stop leaves queued work paused and the user can resume a single entry', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.ask();
  await m.send('ask', { mode: 'queue', text: 'resume' });
  await m.send('interrupt');
  assert.equal(m.state.phase, 'ready');
  assert.equal(m.state.queue.length, 0);
  assert.equal(m.state.held.length, 1);
  await m.send('runQueued', { id: m.state.held[0].id });
  assert.equal(m.agent.prompt[0], 'resume');
});
test('interrupt follow-up only begins when original turn has stopped', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.ask();
  const first = m.agent.active;
  await m.send('ask', { mode: 'interrupt', text: 'updated' });
  await until(() => m.agent.prompt[0] === 'updated');
  assert.ok(first.signal.aborted);
  assert.notEqual(first, m.agent.active);
});
test('attachment uses a host-issued reference and sends only a selected saved range', async (t) => {
  const m = setup(t);
  await m.send('connect');
  const uri = m.v.Uri.joinPath(m.root, 'demo.js');
  m.v.window.activeTextEditor = {
    document: { uri, isDirty: false, getText: () => 'README', offsetAt: (p) => p.character },
    selection: { isEmpty: false, start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
  };
  await m.send('attach', { kind: 'editor' });
  assert.equal(m.reads, 0);
  assert.equal(m.state.refs.length, 1);
  assert.equal(m.state.refs[0].snippet, undefined);
  await m.ask();
  assert.match(m.agent.prompt[0], /README/);
  assert.doesNotMatch(m.agent.prompt[0], /Second/);
  assert.equal(m.state.refs.length, 0);
  assert.equal(m.reads, 1);
});
test('attachment refuses credentials, another tunnel and stale text', async (t) => {
  const m = setup(t);
  await m.send('connect');
  for (const uri of [
    m.v.Uri.joinPath(m.root, '.ssh', 'id_rsa'),
    m.v.Uri.joinPath(m.root, 'config_secret.json'),
    m.root.with({ authority: 'tunnel+other', path: m.root.path + '/a.js' }),
  ]) {
    m.v.window.showOpenDialog = async () => [uri];
    await m.send('attach');
    assert.equal(m.state.refs.length, 0);
  }
  assert.equal(m.reads, 0);
  const uri = m.v.Uri.joinPath(m.root, 'demo.js');
  m.v.window.activeTextEditor = {
    document: { uri, getText: () => 'gone', offsetAt: (p) => p.character },
    selection: { isEmpty: false, start: { line: 0, character: 0 }, end: { line: 0, character: 4 } },
  };
  await m.send('attach', { kind: 'editor' });
  await m.send('ask', { text: 'read', clientId: 'stale' });
  assert.equal(m.agent.prompt, undefined);
  assert.equal(m.ack.ok, false);
  assert.equal(m.state.refs.length, 1);
});
test('only local image data is accepted and remote image URLs cannot be injected', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.send('ask', { text: 'img', images: ['https://invalid/image.png'], clientId: 'bad' });
  assert.equal(m.ack.ok, false);
  assert.equal(m.agent.prompt, undefined);
  await m.send('ask', { images: ['data:image/png;base64,YWJj'], clientId: 'good' });
  assert.equal(m.ack.ok, true);
  assert.equal(m.agent.images.length, 1);
  assert.doesNotMatch(JSON.stringify(m.state), /base64/);
});
test('user send preferences stay inside this extension workspace', async (t) => {
  const m = setup(t);
  await m.send('pref', { key: 'enter', value: 'cmdAlways' });
  await m.send('pref', { key: 'follow', value: 'steer' });
  assert.deepEqual(m.state.preferences, { follow: 'steer', enter: 'cmdAlways' });
  await m.send('pref', { key: 'follow', value: 'evil' });
  assert.equal(m.state.preferences.follow, 'steer');
});
