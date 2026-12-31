'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mock, until } = require('./fixture');
const { setup } = require('./sidebar-fixture');
const { Channel, inside, safeFixture } = require('../source/channel');
const { projectRoot } = require('../source/policy');
const HOME = '/srv/example';
const { request, verified, localEnv } = require('../source/agent');
const { sign, verify } = require('../source/wire');
const pkg = require('../source/package.json');
const target = { environmentId: 'tunnelcodex', cwd: HOME, runtimeWorkspaceRoots: [HOME] };
test('native official thread requests use one Linux environment, no substituted tools or prompt', () => {
  const cfg = request(target);
  assert.deepEqual(cfg.environments, [target]);
  assert.equal(cfg.modelProvider, 'openai_chatgpt_plan');
  assert.equal(cfg.ephemeral, false);
  assert.equal(cfg.allowProviderModelFallback, false);
  assert.equal(cfg.sandbox, 'workspace-write');
  for (const prop of [
    'isolatedDynamicTools',
    'dynamicTools',
    'baseInstructions',
    'developerInstructions',
  ])
    assert.equal(Object.hasOwn(cfg, prop), false);
  const resp = {
    modelProvider: 'openai_chatgpt_plan',
    thread: { id: 't', ephemeral: false, environments: [target] },
  };
  assert.equal(verified(resp, target), 't');
  for (const environments of [
    [],
    [target, target],
    [{ ...target, environmentId: 'local' }],
    [{ ...target, cwd: '/tmp' }],
    [{ ...target, runtimeWorkspaceRoots: ['/'] }],
  ]) {
    assert.throws(() => verified({ ...resp, thread: { ...resp.thread, environments } }, target));
  }
  assert.throws(() => verified({ ...resp, modelProvider: 'other' }, target));
  assert.throws(() => verified({ ...resp, isolatedDynamicTools: true }, target));
});
test('child environment does not inherit API secrets, providers or helper commands', () => {
  assert.deepEqual(
    localEnv({
      HOME: '/a',
      USER: 'u',
      OPENAI_API_KEY: 'test',
      OPENAI_BASE_URL: 'test',
      CODEX_HOME: '/bad',
      BASH_ENV: '/bad',
      NODE_OPTIONS: 'bad',
    }),
    { HOME: '/a', USER: 'u' },
  );
});
test('signed session frames reject swapped payload, id, sequence and tag', () => {
  const key = Buffer.alloc(32, 7);
  const packet = ['id', 'tx', 1, 'bytes'];
  const tag = sign(key, packet);
  verify(key, packet, tag);
  for (const other of [
    ['id', 'tx', 1, 'x'],
    ['other', 'tx', 1, 'bytes'],
    ['id', 'rx', 1, 'bytes'],
    ['id', 'tx', 2, 'bytes'],
  ])
    assert.throws(() => verify(key, other, tag));
  assert.throws(() => verify(key, packet, ''));
});
test('Explorer root always supersedes a remembered monitor folder, select messages cannot redirect it', async (t) => {
  const m = setup(t);
  assert.equal(m.state.project, m.root.path);
  assert.ok(!pkg.contributes.commands.some((c) => /choose|home/.test(c.command)));
  const home = m.root.with({ path: HOME });
  const { storageKey, pinFor } = require('../source/servers');
  m.store.set(storageKey(home), pinFor(home, { ...m.peer, dir: HOME }));
  m.v.workspace.workspaceFolders = [{ uri: home }];
  m.events.emit('change');
  for (const type of ['home', 'workspace', 'choose'])
    await m.send(type, { path: HOME + '/monitor' });
  assert.equal(m.state.project, HOME);
  assert.equal(m.agent, undefined);
  await m.send('connect', { path: HOME + '/monitor' });
  assert.equal(m.agent.root.path, HOME);
  m.v.workspace.workspaceFolders = [{ uri: m.root }];
  m.events.emit('change');
  assert.equal(m.agent.closed, true);
  assert.equal(m.state.phase, 'offline');
  assert.equal(m.state.project, m.root.path);
});
test('foreign authorities, local paths, untrusted and multiple roots fail closed', () => {
  const { v, root } = mock();
  for (const uri of [
    root.with({ path: '/' }),
    root.with({ scheme: 'file' }),
    root.with({ authority: 'ssh-remote+other' }),
    root.with({ path: HOME + '/../third' }),
    root.with({ path: HOME + '/.ssh' }),
  ]) {
    v.workspace.workspaceFolders = [{ uri }];
    assert.throws(() => projectRoot(v));
  }
  v.workspace.workspaceFolders = [{ uri: root }, { uri: root }];
  assert.throws(() => projectRoot(v));
  v.workspace.workspaceFolders.pop();
  v.workspace.isTrusted = false;
  assert.throws(() => projectRoot(v));
});
test('workspace change stops pending writes and late decisions have no effect', async (t) => {
  const m = setup(t);
  await m.ask();
  const p = m.agent.authorize('write', 'edit', m.root.path);
  await until(() => m.state.approval);
  const id = m.state.approval.id;
  m.events.emit('change');
  await m.send('approval', { id, accept: true });
  assert.equal(await p, false);
  assert.equal(m.agent.closed, true);
});
test('auto-reads remain silent, command decisions are serialized, single-use and cancelable', async (t) => {
  const m = setup(t);
  await m.ask();
  for (let i = 0; i < 2; i++)
    assert.equal(await m.agent.authorize('read', 'pwd', m.root.path), true);
  assert.equal(m.state.approval, undefined);
  const cmd = () => m.agent.authorize('command', 'echo example', m.root.path);
  const first = cmd(),
    second = cmd();
  await until(() => m.state.approval);
  const id = m.state.approval.id;
  await m.send('approval', { id, accept: true });
  assert.equal(await first, true);
  await until(() => m.state.approval);
  assert.notEqual(m.state.approval.id, id);
  await m.send('approval', { id, accept: true });
  assert.ok(m.state.approval);
  await m.send('interrupt');
  assert.equal(await second, false);
});
test('native command receipt and patch paths are displayed from official events', async (t) => {
  const m = setup(t);
  await m.ask();
  m.agent.event('tool', {
    id: '1',
    type: 'commandExecution',
    status: 'completed',
    command: 'pwd',
    aggregatedOutput: m.root.path,
    exitCode: 0,
  });
  m.agent.event('tool', {
    id: '2',
    type: 'fileChange',
    status: 'completed',
    changes: [{ path: m.root.path + '/demo.js', diff: '+1' }],
  });
  m.agent.done();
  assert.equal(m.state.items.at(-2).kind, 'work');
  assert.equal(m.state.items.at(-2).children[0].tag, '退出码 0');
  assert.ok(!JSON.stringify(m.state.items).includes('pwd'));
  await m.send('detail', { id: '1' });
  assert.equal(m.eventsSent.at(-1).body, 'pwd\n' + m.root.path);
  assert.equal(m.state.items.at(-1).locations[0].path, 'demo.js');
});
function bridge(allow = async () => true) {
  const m = mock();
  const c = new Channel(m.v, m.root, '/tmp/none', false, () => {}, allow);
  c.info = { cwd: m.root.path };
  return { ...m, c, m, url: 'file://' + m.root.path };
}
test('standard reads are automatic, compound shell and scheduler changes require separate approval', async () => {
  const { c, url } = bridge(async (type) => type === 'read');
  const run = (cmd) => c.allowed('process/start', { cwd: url, argv: ['/bin/bash', '-lc', cmd] });
  for (const cmd of ['pwd', 'uname -s', 'cat demo.js', 'tail train.log'])
    assert.equal(await run(cmd), true);
  for (const cmd of [
    'cat demo.js; echo unsafe',
    'squeue --me',
    'scancel 123',
    'sbatch job.sh',
    'cat .env',
    'cat ../other.txt',
    'ls > out',
    'cat src/../../x.py',
  ])
    assert.equal(await run(cmd), false);
  assert.equal(await c.allowed('unknown/method', {}), false);
  assert.equal(
    await c.allowed('process/start', { cwd: 'file:///tmp', argv: ['/bin/bash', '-lc', 'pwd'] }),
    false,
  );
});
test('native file operations reject symlinks, system files, out-of-workspace and modified editor buffers', async () => {
  const { m, c, url } = bridge();
  const save = (rel) => c.allowed('fs/writeFile', { path: url + '/' + rel, dataBase64: 'YQ==' });
  assert.equal(await save('demo.js'), true);
  m.links = ['src'];
  for (const file of [
    'src/demo.js',
    '.ssh/config',
    'id_rsa',
    'secret.txt',
    '../private',
    'a/../../private',
  ])
    assert.equal(await save(file), false);
  m.v.workspace.textDocuments.push({ isDirty: true, uri: m.v.Uri.joinPath(m.root, 'demo.js') });
  assert.equal(await save('demo.js'), false);
});
test('changes during confirmation invalidate native writes', async () => {
  const { m, c, url } = bridge(async () => {
    m.mtime++;
    return true;
  });
  m.mtime = 1;
  assert.equal(
    await c.allowed('fs/writeFile', { path: url + '/demo.js', dataBase64: 'YQ==' }),
    false,
  );
});
test('fixture only accepts fixed synthetic commands, no Slurm or service changes', () => {
  for (const cmd of ['pwd', 'cat input.txt', 'cat output.txt', 'pwd && hostname'])
    assert.ok(safeFixture(cmd));
  for (const cmd of [
    'squeue --me',
    'sbatch --test-only',
    'cat /etc/passwd',
    'pwd && rm x',
    'cat output.txt > x',
    'sleep 30',
  ])
    assert.equal(safeFixture(cmd), false);
  assert.equal(inside(HOME, HOME + '/../outside'), false);
});

test('remote pwd must match the executed cwd and a complete line despite login notices', () => {
  const { isRemotePwd } = require('../source/diagnostic');
  const sample = {
    type: 'commandExecution',
    command: '/bin/bash -lc pwd',
    status: 'completed',
    exitCode: 0,
    cwd: HOME,
    aggregatedOutput: 'notice\r\n' + HOME + '\n',
  };
  assert.ok(isRemotePwd(sample, HOME));
  for (const bad of [
    { cwd: '/tmp' },
    { command: 'cat note' },
    { exitCode: 1 },
    { aggregatedOutput: null },
    { aggregatedOutput: HOME + '-elsewhere\n' },
  ])
    assert.equal(isRemotePwd({ ...sample, ...bad }, HOME), false);
});
