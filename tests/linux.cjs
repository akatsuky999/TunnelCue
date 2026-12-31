'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: wait } = require('node:timers/promises');

async function fixture(dir) {
  if (process.env.TC_TEST_UNPACKED) {
    dir = path.resolve(process.env.TC_TEST_UNPACKED);
  } else {
    const pkg = require('../package.json');
    const file = path.join(__dirname, '../dist/TunnelCue-Executor-' + pkg.version + '.vsix');
    execFileSync('unzip', ['-q', file, 'extension/*', '-d', dir]);
    dir = path.join(dir, 'extension');
  }
  const wire = require(path.join(dir, 'wire.js'));
  const root = fs.mkdtempSync('/tmp/tcx-project-');
  const user = os.userInfo().username;
  let command, onChange;
  const workspace = {
    isTrusted: true,
    workspaceFolders: [{ uri: { scheme: 'file', path: root } }],
    onDidChangeWorkspaceFolders(fn) {
      onChange = fn;
    },
  };
  const v = {
    env: { appRoot: dir, remoteName: 'tunnel' },
    workspace,
    commands: {
      registerCommand(name, fn) {
        assert.equal(name, wire.command);
        command = fn;
      },
    },
  };
  const original = Module._load;
  let api;
  try {
    Module._load = function (name, ...args) {
      if (name === 'vscode') return v;
      return original.call(this, name, ...args);
    };
    api = require(path.join(dir, 'server.js'));
  } finally {
    Module._load = original;
  }
  await api.activate({ extensionPath: dir, subscriptions: [] });
  const helper = path.join(dir, 'bin', process.arch, 'codex-resources', 'bwrap');
  assert.match(execFileSync(helper, ['--version'], { encoding: 'utf8' }), /bubblewrap/i);
  const peer = await command({ op: 'inspect' });
  assert(wire.validIdentity(peer));
  assert.equal(peer.arch, process.arch);
  assert.equal(peer.dir, root);
  assert.equal(peer.user, user);
  assert.equal(peer.host, os.hostname());
  return {
    wire,
    version: require(path.join(dir, 'package.json')).version,
    root,
    command,
    peer,
    workspace,
    onChange,
    close() {
      api.deactivate();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

async function standalone({ wire, root, command, peer, workspace, onChange, version }) {
  const { id } = await command({ op: 'hello' });
  const file = '/tmp/tcx1-' + id;
  const key = fs.readFileSync(file);
  assert.equal(key.length, 32);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const seqs = {};
  async function rpc(op, arg = null, invalid = false) {
    const seq = (seqs[op] || 0) + 1;
    const tag = invalid ? '0'.repeat(64) : wire.sign(key, [id, op, seq, arg]);
    const reply = await command({ id, op, seq, arg, tag });
    wire.verify(key, [id, op, seq, reply.value], reply.tag);
    seqs[op] = seq;
    return reply.value;
  }
  await assert.rejects(rpc('start', { ...peer, fixture: true }, true), /认证/);
  const info = await rpc('start', { ...peer, fixture: true });
  assert.equal(info.dir, root);
  assert.equal(fs.existsSync(file), false);
  assert.equal(info.binary, peer.binary);
  assert.notEqual(root, info.cwd);
  assert.equal(await rpc('ping'), true);
  let next = 0;
  let buffer = '';
  async function call(method, params, notification = false) {
    const id = ++next;
    const line = JSON.stringify({ ...(notification ? {} : { id }), method, params }) + '\n';
    await rpc('tx', Buffer.from(line).toString('base64'));
    if (notification) return;
    for (let i = 0; i < 4; i++) {
      buffer += Buffer.from(await rpc('rx'), 'base64').toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const raw of lines) {
        const msg = JSON.parse(raw);
        if (msg.id === id) {
          if (msg.error) throw Error(method + ' ' + JSON.stringify(msg.error).slice(0, 500));
          return msg.result;
        }
      }
    }
    throw Error('Missing receipt for ' + method);
  }
  const init = await call('initialize', { clientName: 'TunnelCue', clientVersion: version });
  if (process.env.TC_TEST_TRACE) console.log('protocol', JSON.stringify(init).slice(0, 620));
  await call('initialized', {}, true);
  const env = await call('environment/info', {});
  assert.equal(env.platformOs, 'linux');
  assert.equal(env.cwd, 'file://' + info.cwd);
  assert.equal(init.environmentInfo.cwd, env.cwd);
  const processId = 'offline-check';
  await call('process/start', {
    processId,
    argv: [
      '/bin/sh',
      '-c',
      'test -z "${ACCESS_TOKEN-}${OPENAI_API_KEY-}${TC_TEST_CANARY-}" && uname -s && pwd',
    ],
    env: {},
    cwd: env.cwd,
    tty: false,
    pipeStdin: false,
  });
  let result;
  for (let n = 0; n < 50; n++) {
    await wait(40);
    result = await call('process/read', { processId });
    if (result.closed) break;
  }
  assert.equal(result.closed, true);
  assert.equal(result.exitCode, 0);
  assert.equal(
    result.chunks.map((x) => Buffer.from(x.chunk, 'base64').toString()).join(''),
    'Linux\n' + info.cwd + '\n',
  );
  const input = await call('fs/readFile', { path: env.cwd + '/input.txt' });
  assert(input.dataBase64);
  await call('fs/writeFile', { path: env.cwd + '/output.txt', dataBase64: input.dataBase64 });
  assert.equal((await rpc('verify')).matched, true);
  await assert.rejects(rpc('ping', null, true), /认证/);
  assert.equal(await rpc('stop'), true);
  assert.equal(fs.existsSync(info.cwd), false);
  assert.deepEqual(fs.readdirSync(root), []);
  await assert.rejects(rpc('ping'), /结束/);
  const nextHello = await command({ op: 'hello' });
  onChange();
  assert(!fs.existsSync('/tmp/tcx1-' + nextHello.id));
  workspace.isTrusted = false;
  await assert.rejects(command({ op: 'inspect' }), /不可用/);
  await wait(20);
  console.log(
    'PASS Linux',
    process.arch,
    'ELF digests, sandbox helper, identity, pairing, authenticated RPC, native commands, I/O and cleanup',
  );
}

async function serial({ wire, root, command, peer }) {
  assert(
    process.env.TC_TEST_VM === '1' && (fs.existsSync('/dev/hvc0') || fs.existsSync('/dev/ttyS0')),
  );
  const emit = (obj) =>
    process.stdout.write('TCX ' + Buffer.from(JSON.stringify(obj)).toString('base64') + '\n');
  const handle = async ({ id, op, arg }) => {
    try {
      let value;
      if (op === 'command') value = await command(arg);
      else {
        assert.equal(typeof arg, 'string');
        assert(
          (path.resolve(arg) === arg && (arg === root || arg.startsWith(root + '/'))) ||
            /^\/tmp\/tcx1-[a-f0-9]{40}$/.test(arg),
        );
        if (op === 'read') {
          assert(/^\/tmp\/tcx1-[a-f0-9]{40}$/.test(arg));
          value = fs.readFileSync(arg).toString('base64');
        } else if (op === 'stat') {
          const s = fs.lstatSync(arg);
          value = {
            type: s.isDirectory() ? 2 : s.isFile() ? 1 : 64,
            size: s.size,
            mtime: Math.trunc(s.mtimeMs),
          };
        } else throw Error('invalid adapter operation');
      }
      emit({ id, value });
    } catch (e) {
      emit({ id, error: e.message, code: e.code });
    }
  };
  emit({ ready: true, peer });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line === 'exit') break;
    if (!line.startsWith('TCX ')) continue;
    void handle(JSON.parse(Buffer.from(line.slice(4), 'base64').toString()));
  }
  rl.close();
  process.stdin.pause();
}

(async () => {
  assert.equal(process.platform, 'linux', 'Use an isolated Linux host for this test.');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tcx-test-'));
  let env;
  process.env.TC_TEST_CANARY = 'fixture-must-not-be-inherited';
  const limit = setTimeout(() => {
    console.error('Test timeout');
    process.exit(1);
  }, 120000);
  try {
    env = await fixture(tmp);
    if (process.argv.includes('--serial')) await serial(env);
    else await standalone(env);
  } finally {
    clearTimeout(limit);
    env?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
