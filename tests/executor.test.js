'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
const mac = require('../source/wire');

async function executor(t) {
  const extensionPath = path.resolve(__dirname, '../remote');
  const binary = path.join(extensionPath, 'bin', 'x64', 'codex-exec-server');
  const helper = path.join(extensionPath, 'bin', 'x64', 'codex-resources', 'bwrap');
  const fixtureBinary = Buffer.from('synthetic linux executable');
  const digest = require('node:crypto').createHash('sha256').update(fixtureBinary).digest('hex');
  const home = '/srv/example';
  const files = new Map(),
    timers = new Set(),
    api = {};
  let now = 0,
    receive,
    change,
    child;
  const workspace = {
    isTrusted: true,
    workspaceFolders: [{ uri: { path: home, scheme: 'file' } }],
    onDidChangeWorkspaceFolders(fn) {
      change = fn;
    },
  };
  const modules = {
    vscode: {
      workspace,
      env: { appRoot: '/mock', remoteName: 'tunnel' },
      commands: {
        registerCommand(name, fn) {
          assert.equal(name, mac.command);
          receive = fn;
        },
      },
    },
    'node:os': {
      hostname: () => 'worker.example.invalid',
      userInfo: () => ({ username: 'tester' }),
      homedir: () => home,
    },
    'node:path': path,
    'node:crypto': require('node:crypto'),
    './wire': {
      ...require('../remote/wire'),
      validIdentity: (args) =>
        args.binary === digest &&
        mac.validIdentity({
          ...args,
          sandbox: require('../remote/runtime.json').linux.x64.bwrap.sha256,
          binary: require('../remote/runtime.json').linux.x64.sha256,
        }),
    },
    './runtime.json': { linux: { x64: { sha256: digest, bwrap: { sha256: digest } } } },
    'node:fs': {
      createReadStream(p) {
        assert.ok(p === binary || p === helper);
        return [fixtureBinary];
      },
      chmodSync(p, mode) {
        assert.ok(p === binary || p === helper);
        assert.equal(mode, 0o700);
      },
      lstatSync: (p) => ({
        isFile: () => p === binary || p === helper || files.has(p),
        size: files.get(p)?.length,
      }),
      existsSync: (p) => p === '/bin/bash',
      realpathSync: (p) => p,
      statSync: () => ({ isDirectory: () => true }),
      mkdtempSync: (prefix) => prefix + 'mock',
      mkdirSync() {},
      writeFileSync(p, data, opt) {
        if (Buffer.isBuffer(data)) {
          assert.equal(opt.flag, 'wx');
          assert.equal(opt.mode, 0o600);
        }
        files.set(p, data);
      },
      readFileSync: (p) => files.get(p),
      unlinkSync: (p) => files.delete(p),
      rmSync(p) {
        for (const k of files.keys()) if (k.startsWith(p + '/')) files.delete(k);
      },
    },
    'node:child_process': {
      spawn(filename, args) {
        assert.equal(filename, binary);
        assert.deepEqual([...args], ['--listen', 'stdio']);
        child = Object.assign(new EventEmitter(), {
          pid: 1234,
          exitCode: null,
          signalCode: null,
          killed: false,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          kill(sig) {
            assert.equal(sig, 'SIGTERM');
            this.killed = true;
          },
        });
        return child;
      },
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(extensionPath, 'server.js'), 'utf8'), {
    exports: api,
    Buffer,
    require: (name) => modules[name],
    process: { platform: 'linux', arch: 'x64', env: {} },
    performance: { now: () => now },
    setTimeout(fn, ms) {
      const timer = { due: now + ms, fn, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
  });
  await api.activate({ extensionPath, subscriptions: [] });
  t.after(api.deactivate);
  function tick(ms, blocked = false) {
    now += ms;
    if (!blocked)
      for (const timer of timers) {
        if (timer.due <= now) {
          timers.delete(timer);
          timer.fn();
        }
      }
  }
  async function pair(wait = 0, blocked = false) {
    const { id, ...peer } = await receive({ op: 'hello' });
    const { version } = peer;
    assert.equal(version, '0.179.0-alpha.5.1');
    const name = '/tmp/tcx1-' + id;
    const key = files.get(name);
    assert.equal(key.length, 32);
    async function rpc(op, seq = 1, arg = null, tag = mac.sign(key, [id, op, seq, arg])) {
      const reply = await receive({ id, op, seq, arg, tag });
      mac.verify(key, [id, op, seq, reply.value], reply.tag);
      return reply.value;
    }
    tick(wait, blocked);
    const info = await rpc('start', 1, { ...peer, fixture: true });
    assert.equal(files.has(name), false);
    return { info, rpc, child };
  }
  return { pair, tick, files, timers, workspace, change, digest };
}

test('Executor pairing and leases work through the signed transport', async (t) => {
  const { pair, tick, files, timers, workspace, change, digest } = await executor(t);
  await t.test('pairing expires after 90s even when the remote event loop is blocked', async () => {
    await assert.rejects(pair(90_000), /会话已结束/);
    await assert.rejects(pair(90_000, true), /配对已过期/);
    assert.equal(files.size, 0);
    assert.equal(timers.size, 0);
  });
  await t.test('older clients can still tx, rx, verify and stop without sending ping', async () => {
    const { rpc, info, child } = await pair(89_999);
    assert.equal(info.version, mac.version);
    assert.equal(info.binary, digest);
    assert.equal(info.ping, true);
    assert.equal(info.leaseMs, 150_000);
    const empty = rpc('rx');
    tick(5_000);
    assert.equal(await empty, '');
    tick(60_000);
    const data = Buffer.from('mock\n');
    assert.equal(await rpc('tx', 1, data.toString('base64')), true);
    assert.deepEqual(child.stdin.read(), data);
    child.stdout.write(data);
    assert.equal(await rpc('rx', 2), data.toString('base64'));
    files.set(info.cwd + '/output.txt', files.get(info.cwd + '/input.txt'));
    assert.equal((await rpc('verify')).matched, true);
    assert.equal(await rpc('stop'), true);
    assert.equal(child.killed, true);
    assert.equal(files.size, 0);
    assert.equal(timers.size, 0);
  });
  await t.test('ping renews for 150s without consuming stdin, stdout or rx sequence', async () => {
    const { rpc, child } = await pair();
    tick(149_999);
    const rx = rpc('rx');
    assert.equal(await rpc('ping'), true);
    assert.equal(child.stdin.read(), null);
    child.stdout.write('ok');
    assert.equal(await rx, Buffer.from('ok').toString('base64'));
    tick(149_999);
    assert.equal(await rpc('ping', 2), true);
    tick(149_999);
    assert.equal(child.killed, false);
    tick(1);
    assert.equal(child.killed, true);
    await assert.rejects(rpc('ping', 3), /会话已结束/);
  });
  await t.test('invalid, replayed and out-of-workspace pings cannot renew', async () => {
    const { rpc, child } = await pair();
    await rpc('ping');
    tick(149_999);
    await assert.rejects(rpc('ping'), /序号/);
    await assert.rejects(rpc('ping', 2, null, '0'.repeat(64)), /认证/);
    await assert.rejects(rpc('ping', 2, {}), /参数/);
    const uri = workspace.workspaceFolders[0].uri;
    const old = uri.path;
    uri.path += '/other';
    await assert.rejects(rpc('ping', 2), /工作区已切换/);
    uri.path = old;
    workspace.isTrusted = false;
    await assert.rejects(rpc('ping', 2), /工作区不可用/);
    workspace.isTrusted = true;
    tick(1);
    assert.equal(child.killed, true);
  });
  await t.test('late ping cannot revive a session ahead of its delayed timer', async () => {
    const { rpc, child } = await pair();
    tick(150_000, true);
    await assert.rejects(rpc('ping'), /会话已结束/);
    assert.equal(child.killed, true);
    assert.equal(timers.size, 0);
  });
  await t.test('child exit and workspace replacement invalidate ping', async () => {
    const { rpc, child } = await pair();
    tick(149_999);
    child.exitCode = 0;
    await assert.rejects(rpc('ping'), /执行器不可用/);
    tick(1);
    assert.equal(files.size, 0);
    const next = await pair();
    change();
    assert.equal(next.child.killed, true);
    await assert.rejects(next.rpc('ping'), /会话已结束/);
    assert.equal(timers.size, 0);
  });
});
