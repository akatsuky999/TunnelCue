'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { mock, until, deferred } = require('./fixture');
const { setup } = require('./sidebar-fixture');
const {
  Servers,
  scope,
  pinFor,
  verifyPeer,
  inspect,
  install,
  storageKey,
} = require('../source/servers');
const { projectRoot, digest, version } = require('../source/policy');
const { Vault } = require('../source/rules');
const { History } = require('../source/history');
const { command, validDir, validIdentity, random, sign, verify } = require('../source/wire');
const runtime = require('../source/runtime.json');
const { Setup } = require('../source/setup');
const { Channel } = require('../source/channel');

function endpoint(root, arch = 'x64') {
  return {
    version: runtime.version,
    os: 'linux',
    arch,
    user: 'dev_user',
    host: 'compute-9.example.invalid',
    dir: root.path,
    binary: runtime.linux[arch].sha256,
    sandbox: runtime.linux[arch].bwrap.sha256,
  };
}
async function storage(t) {
  const file = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-bindings-'));
  t.after(() => fs.rm(file, { recursive: true, force: true }));
  const keys = new Map(),
    records = new Map();
  return {
    globalStorageUri: { fsPath: file },
    globalState: {
      keys: () => [...records.keys()],
      get: (k) => records.get(k),
      update: (k, v) => (v === undefined ? records.delete(k) : records.set(k, v)),
    },
    secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) },
    keys,
    records,
  };
}
function bindMock(t, options = {}) {
  const m = setup(t, false, { unbound: true });
  const orig = m.v.commands.executeCommand;
  const calls = [];
  m.v.commands.executeCommand = async (name, ...args) => {
    if (name !== command) return orig(name, ...args);
    assert.deepEqual(args, [{ op: 'inspect' }]);
    calls.push(name);
    if (options.error) throw Error(options.error);
    return structuredClone(m.peer);
  };
  let probes = 0;
  t.mock.method(Setup.prototype, 'probe', async (root, pin) => {
    assert.equal(root.path, pin.dir);
    probes++;
    if (options.hold) await options.hold;
    if (options.failed) throw Error('test probe unavailable');
  });
  return { m, calls, probes: () => probes };
}

test('Linux x64 and ARM64 targets accept independently selected Tunnels, usernames and Unicode folders', async (t) => {
  const ctx = await storage(t);
  const profiles = new Servers(ctx);
  const { root, v } = mock();
  for (const [i, arch] of ['arm64', 'x64'].entries()) {
    const uri = root.with({ authority: 'tunnel+dev-' + i, path: '/srv/项目 1/alpha' });
    v.workspace.workspaceFolders = [{ uri }];
    assert.equal(projectRoot(v).path, uri.path);
    assert.equal(profiles.current(uri), undefined);
    const peer = endpoint(uri, arch);
    await profiles.save(uri, { ...peer, secret: 'never-store', unrelated: 123 });
    const record = profiles.current(uri);
    assert.equal(record.arch, arch);
    assert(!Object.hasOwn(record, 'secret'));
    assert(!Object.hasOwn(record, 'unrelated'));
    assert(Object.isFrozen(record));
    assert.deepEqual(verifyPeer(uri, record, peer), record);
    assert(!JSON.stringify(ctx.globalState.keys()).includes('alpha'));
  }
  const list = profiles.all();
  assert.equal(list.length, 2);
  assert.notEqual(scope(list[0]), scope(list[1]));
  await profiles.forget(list[0]);
  assert.deepEqual(profiles.all(), [list[1]]);
  await assert.rejects(profiles.forget(list[0]), /变化/);
});

test('reject unsupported transports, unsafe names, noncanonical roots and invalid native digests', () => {
  const { v, root } = mock();
  for (const value of [
    '/',
    '/a/../b',
    '/a//b',
    '/a/./b',
    '/sys',
    '/dev/shm',
    '/proc/123',
    '/.ssh',
    '/a/ b',
    '/lin\ne',
    '/a\u202e/s',
    'relative',
    '/a\\x',
    '/a/' + 'x'.repeat(256),
  ])
    assert(!validDir(value), value);
  for (const a of [
    'ssh-remote+srv',
    'wsl+ubuntu',
    'tunnel+',
    'tunnel+../dev',
    'tunnel+unknown@host',
    'tunnel+user\nname',
  ]) {
    v.workspace.workspaceFolders = [{ uri: root.with({ authority: a }) }];
    assert.throws(() => projectRoot(v));
  }
  v.workspace.workspaceFolders = [{ uri: root }];
  v.env.remoteName = 'ssh-remote';
  assert.throws(() => projectRoot(v));
  const good = endpoint(root);
  for (const extra of [
    { os: 'darwin' },
    { arch: '__proto__' },
    { arch: 'riscv64' },
    { user: 'x\ny' },
    { host: 'bad host' },
    { host: 'bad\u202ename' },
    { host: 42 },
    { dir: '/proc' },
    { binary: '0'.repeat(64) },
    { sandbox: '0'.repeat(64) },
    { version: '9.9' },
  ]) {
    assert(!validIdentity({ ...good, ...extra }));
    assert.throws(() => pinFor(root, { ...good, ...extra }));
  }
});

test('a stale or unbound peer cannot reach pairing-file reads or signed start', async () => {
  const { v, root } = mock();
  const peer = endpoint(root);
  const pin = pinFor(root, peer);
  let fileRead = false;
  v.workspace.fs.stat = () => {
    fileRead = true;
    throw Error('unexpected pairing');
  };
  for (const [p, extra] of [
    [null, {}],
    [pin, { host: 'other' }],
    [pin, { user: 'other' }],
    [pin, { dir: '/srv/other' }],
    [pin, endpoint(root, 'arm64')],
  ]) {
    v.commands.executeCommand = async (name, args) => {
      assert.equal(name, command);
      assert.deepEqual(args, { op: 'hello' });
      return { ...peer, ...extra, id: random() };
    };
    const c = new Channel(
      v,
      root,
      '/tmp/mock',
      false,
      () => {},
      () => false,
      p,
    );
    await assert.rejects(c.connect(), /不一致|不匹配/);
    assert(!fileRead);
    assert.equal(c.id, undefined);
    c.close();
  }
});

test('first run starts no Agent, reads no workspace files and requires explicit local confirmation', async (t) => {
  const { m, calls, probes } = bindMock(t);
  assert.equal(m.state.enabled, false);
  assert.equal(m.available, true);
  assert.equal(m.configured, false);
  assert.equal(m.state.setup.tunnel, 'example');
  await m.send('connect');
  await m.ask();
  assert.equal(m.agents.length, 0);
  assert.equal(m.reads, 0);
  assert.equal(calls.length, 0);
  m.allow = false;
  await m.send('setup');
  assert.equal(m.alerts[0].options.modal, true);
  for (const part of [m.root.path, m.peer.host, m.peer.user, m.peer.arch])
    assert(m.alerts[0].options.detail.includes(part));
  assert.equal(m.store.has(storageKey(m.root)), false);
  assert.equal(probes(), 0);
  m.allow = true;
  await m.send('setup');
  await until(() => m.state.enabled && m.state.rules.version === 1);
  assert.equal(m.configured, true);
  assert.equal(probes(), 1);
  assert.equal(m.agents.length, 0);
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.state.setup.user, m.peer.user);
  await m.send('check');
  assert.equal(probes(), 2);
  assert.equal(m.agents.length, 0);
  await m.send('connect');
  assert.deepEqual(m.agent.pin, pinFor(m.root, m.peer));
  const publicStatus = JSON.stringify(m.api.status());
  for (const sensitive of [
    m.root.path,
    m.peer.host,
    m.root.authority,
    m.peer.user,
    m.state.rules.hash,
  ])
    assert(!publicStatus.includes(sensitive));
});
test('missing companion offers offline install without silently launching or installing anything', async (t) => {
  const { m, probes } = bindMock(t, { error: 'command ' + command + ' not found' });
  await m.send('setup');
  assert.equal(m.state.setup.missing, true);
  assert(m.state.setup.issue.includes('Executor'));
  assert.equal(m.state.enabled, false);
  assert.equal(m.alerts.length, 0);
  assert.equal(probes(), 0);
  assert.equal(m.agents.length, 0);
});

test('changed user during setup modal invalidates the approval', async (t) => {
  const { m, probes } = bindMock(t);
  m.answer = (_msg, first) => {
    m.peer.user = 'another';
    return first;
  };
  await m.send('setup');
  assert.equal(probes(), 0);
  assert.match(m.state.setup.issue, /不一致/);
  assert.equal(m.store.has(storageKey(m.root)), false);
});

test('a workspace change or second setup cannot reuse an outstanding confirmation', async (t) => {
  const { m, probes } = bindMock(t);
  const answer = deferred();
  m.answer = () => answer.promise;
  const job = m.send('setup');
  await until(() => m.alerts.length === 1);
  await m.send('setup');
  assert.equal(m.alerts.length, 1);
  m.v.workspace.workspaceFolders = [{ uri: m.root.with({ authority: 'tunnel+new' }) }];
  m.events.emit('change');
  answer.resolve('确认并绑定');
  await job;
  assert.equal(m.store.has(storageKey(m.root)), false);
  assert.equal(m.state.enabled, false);
  assert.equal(probes(), 0);
});

test('native probe failure does not save a binding', async (t) => {
  const { m } = bindMock(t, { failed: true });
  await m.send('setup');
  assert.match(m.state.setup.issue, /probe unavailable/);
  assert.equal(m.store.has(storageKey(m.root)), false);
  assert.equal(m.state.enabled, false);
});

test('rebinding same path isolates project rules and rejects actions from previous sidebar generation', async (t) => {
  const { m } = bindMock(t);
  await m.send('setup');
  await until(() => m.state.rules.version === 1);
  await m.send('saveRules', { text: 'Only for the first instance', version: 1 });
  const oldContext = m.state.contextId,
    oldHash = m.state.rules.hash,
    oldHost = m.peer.host;
  m.peer.host = 'another-node';
  await m.send('check');
  assert.match(m.state.setup.issue, /不一致/);
  assert.equal(m.store.get(storageKey(m.root)).host, oldHost);
  await m.send('setup');
  await until(() => m.state.rules.version === 1);
  assert.notEqual(m.state.contextId, oldContext);
  assert.notEqual(m.state.rules.hash, oldHash);
  await m.recv({ type: 'saveRules', text: 'bad', contextId: oldContext, version: 1 });
  await m.recv({ type: 'ask', contextId: oldContext, text: 'should not run' });
  assert.equal(m.state.rules.version, 1);
  assert.equal(m.agents.length, 0);
  m.peer.host = oldHost;
  await m.send('setup');
  await until(() => m.state.rules.version === 2);
  assert.equal(m.state.rules.hash, oldHash);
  m.v.window.showQuickPick = async (items) => items.find((x) => x.pin || x.action === 'forget');
  await m.send('servers');
  assert.equal(m.state.enabled, false);
  assert.equal(m.configured, false);
  await m.send('setup');
  await until(() => m.state.rules.version === 2);
  assert.equal(m.state.rules.hash, oldHash);
});

test('rules and history keys differ for two Linux principals in the same project', async (t) => {
  const ctx = await storage(t);
  const { root } = mock();
  const a = scope(pinFor(root, endpoint(root)));
  const b = scope(pinFor(root, { ...endpoint(root), user: 'second' }));
  const va = await new Vault(ctx, a).init({ defaults: true });
  const vb = await new Vault(ctx, b).init({ defaults: true });
  await va.save('synthetic instructions', 1);
  assert.notEqual(va.current().text, vb.current().text);
  assert.notEqual(va.file, vb.file);
  assert(!va.key.equals(vb.key));
  assert(!(await fs.readFile(va.file)).includes('synthetic instructions'));
  const ha = await new History(ctx, a).init();
  const hb = await new History(ctx, b).init();
  assert.notEqual(ha.dir, hb.dir);
  assert.notEqual(ha.name, hb.name);
  assert(ha.dir.includes('storage/history-v1'));
  assert(!ha.dir.includes(root.authority));
});

test('installation uses only a hash-checked bundled VSIX, a fixed install command and a private staging file', async (t) => {
  const ctx = await storage(t);
  const { root, v } = mock();
  ctx.extensionPath = ctx.globalStorageUri.fsPath;
  const dir = path.join(ctx.extensionPath, 'bundle');
  await fs.mkdir(dir);
  const payload = Buffer.from('synthetic VSIX');
  await fs.writeFile(path.join(dir, 'executor.payload'), payload);
  await fs.writeFile(
    path.join(dir, 'executor.json'),
    JSON.stringify({ version, id: 'tunnelcodex.tunnelcodex-executor', sha256: digest(payload) }),
  );
  const calls = [];
  v.commands.executeCommand = async (name, uri, opts) => {
    assert.equal(name, 'workbench.extensions.installExtension');
    assert.equal(uri.scheme, 'file');
    assert.equal(path.extname(uri.fsPath), '.vsix');
    assert.deepEqual(opts, { donotSync: true });
    assert.deepEqual(await fs.readFile(uri.fsPath), payload);
    assert.equal((await fs.stat(uri.fsPath)).mode & 0o777, 0o600);
    calls.push(uri.fsPath);
  };
  await install(v, ctx, root, new AbortController().signal);
  await assert.rejects(fs.stat(calls[0]), { code: 'ENOENT' });
  await fs.writeFile(path.join(dir, 'executor.payload'), Buffer.from('changed'));
  await assert.rejects(install(v, ctx, root, new AbortController().signal), /校验/);
  assert.equal(calls.length, 1);
});

test('an untrusted folder cannot be probed or cause a VSIX installation', async (t) => {
  const ctx = await storage(t);
  const { root, v } = mock();
  v.workspace.isTrusted = false;
  let sent = 0;
  v.commands.executeCommand = () => {
    sent++;
  };
  await assert.rejects(inspect(v, root, new AbortController().signal));
  await assert.rejects(install(v, ctx, root, new AbortController().signal));
  assert.equal(sent, 0);
});

test('native preflight only initializes stdio and pings, then closes the channel', async (t) => {
  const { v, root } = mock();
  const peer = endpoint(root);
  const pin = pinFor(root, peer);
  const id = random(),
    key = Buffer.alloc(32, 7);
  v.workspace.fs.stat = async () => ({ type: 1, size: 32 });
  v.workspace.fs.readFile = async () => key;
  const requestTypes = [];
  let closed = false;
  v.commands.executeCommand = async (name, msg) => {
    assert.equal(name, command);
    const { op, arg, seq, tag } = msg;
    if (op === 'hello') return { ...peer, id };
    verify(key, [id, op, seq, arg], tag);
    let value = true;
    if (op === 'start') value = { ...peer, fixture: false, cwd: peer.dir, ping: true };
    else if (op === 'tx') requestTypes.push(JSON.parse(Buffer.from(arg, 'base64')).method);
    else if (op === 'rx')
      value = Buffer.from(
        JSON.stringify({
          id: 1,
          result: { environmentInfo: { platformOs: 'linux', cwd: 'file://' + root.path } },
        }) + '\n',
      ).toString('base64');
    else if (op === 'stop') closed = true;
    else assert.equal(op, 'ping');
    return { value, tag: sign(key, [id, op, seq, value]) };
  };
  const c = new Channel(
    v,
    root,
    '/tmp/unused',
    false,
    () => {},
    () => false,
    pin,
  );
  t.after(() => c.close());
  await c.connect({ listen: false });
  await c.checkEnvironment();
  assert.equal(c.server, undefined);
  assert.deepEqual(requestTypes, ['initialize', 'initialized']);
  c.close();
  await c.stopping;
  assert.equal(closed, true);
});

test('server manager opens only a saved project in a new VS Code window', async (t) => {
  const { m } = bindMock(t);
  await m.send('setup');
  await until(() => m.state.enabled && m.state.rules.version);
  const original = m.v.commands.executeCommand;
  const opened = [];
  m.v.commands.executeCommand = (name, ...args) => {
    if (name === 'vscode.openFolder') {
      opened.push(args);
      return;
    }
    return original(name, ...args);
  };
  m.v.window.showQuickPick = async (items) => items.find((x) => x.pin || x.action === 'open');
  await m.send('servers', { uri: 'file:///unknown' });
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0].toString(), m.root.toString());
  assert.deepEqual(opened[0][1], { forceNewWindow: true });
  assert.equal(m.state.enabled, true);
  assert.equal(m.agents.length, 0);
});

test('connection checks retain draft edits while keeping dispatch suspended', async (t) => {
  const opt = {};
  const { m, probes } = bindMock(t, opt);
  await m.send('setup');
  await until(() => m.state.rules?.version === 1);
  await m.send('new');
  const id = m.state.id;
  const hold = deferred();
  opt.hold = hold.promise;
  const pending = m.send('check');
  await until(() => probes() === 2 && m.state.setup.pending);
  await m.send('draft', { text: 'typed during check' });
  await m.send('ask', { text: 'must stay local', clientId: 'held' });
  assert.equal(m.ack.ok, false);
  assert.equal(m.agents.length, 0);
  hold.resolve();
  await pending;
  assert.equal(m.state.setup.pending, false);
  assert.equal(m.state.draft, 'typed during check');
  assert.equal(m.state.id, id);
});
