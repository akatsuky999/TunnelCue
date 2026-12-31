'use strict';
const v = require('vscode'),
  os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  cp = require('node:child_process');
const { command, ok, sign, verify, random, limit, version, validIdentity } = require('./wire');
const target = require('./runtime.json').linux[process.arch];
const digest = target?.sha256;
const sandbox = target?.bwrap.sha256;
const pairingMs = 90_000,
  leaseMs = 150_000;
const host = os.hostname(),
  user = os.userInfo().username;
const pending = new Map(),
  active = new Map();
let file;
function identity(dir) {
  return {
    dir,
    host,
    user,
    version,
    os: process.platform,
    arch: process.arch,
    binary: digest,
    sandbox,
  };
}
function root() {
  const folders = v.workspace.workspaceFolders,
    dir = folders?.[0]?.uri.path;
  ok(v.workspace.isTrusted && folders?.length === 1 && dir, '当前工作区不可用。');
  ok(
    v.env.remoteName === 'tunnel' && ['vscode-remote', 'file'].includes(folders[0].uri.scheme),
    '需要 VS Code Remote Tunnels。',
  );
  ok(
    validIdentity(identity(dir)) && fs.realpathSync(dir) === dir && fs.statSync(dir).isDirectory(),
    '工作区根路径与 Linux 实际目录不一致。',
  );
  return dir;
}
function forget(id) {
  const q = pending.get(id);
  if (!q) return;
  pending.delete(id);
  clearTimeout(q.timer);
  try {
    fs.unlinkSync(q.file);
  } catch {}
}
function hello() {
  ok(pending.size < 4 && active.size < 4, '连接过多。');
  const dir = root(),
    id = random(),
    key = crypto.randomBytes(32),
    name = '/tmp/tcx1-' + id;
  fs.writeFileSync(name, key, { flag: 'wx', mode: 0o600 });
  const expiresAt = performance.now() + pairingMs;
  const timer = setTimeout(() => forget(id), pairingMs);
  timer.unref();
  pending.set(id, { file: name, key, timer, dir, expiresAt });
  return { id, ...identity(dir) };
}
function finish(s) {
  if (!active.delete(s.id)) return;
  clearTimeout(s.timer);
  s.dead = true;
  s.wake?.();
  const child = s.child;
  if (child) {
    child.stdin.destroy();
    child.stdout.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  if (s.temp && s.temp.startsWith('/tmp/tcx1-run-')) {
    try {
      fs.rmSync(s.temp, { recursive: true, force: true });
    } catch {}
  }
}
function lease(s) {
  clearTimeout(s.timer);
  s.expiresAt = performance.now() + leaseMs;
  s.timer = setTimeout(() => finish(s), leaseMs);
  s.timer.unref();
}
function checkLease(s) {
  if (performance.now() >= s.expiresAt) finish(s);
  ok(!s.dead, '远端会话已结束。');
}
function canPing(s) {
  const c = s.child;
  return (
    !s.failure &&
    c?.pid > 0 &&
    c.exitCode === null &&
    c.signalCode === null &&
    !c.killed &&
    c.stdin.writable &&
    c.stdout.readable
  );
}
function start(id, key, args) {
  const dir = root();
  ok(
    validIdentity(args) &&
      dir === args.dir &&
      args.host === host &&
      args.user === user &&
      args.arch === process.arch &&
      typeof args.fixture === 'boolean',
    '主机、用户或项目已变化。',
  );
  const temp = fs.mkdtempSync('/tmp/tcx1-run-'),
    fixture = args.fixture === true;
  const s = {
    id,
    key,
    temp,
    dir,
    fixture,
    cwd: fixture ? temp + '/project' : dir,
    seq: {},
    bytes: 0,
    chunks: [],
    stderr: '',
    dead: false,
  };
  active.set(id, s);
  try {
    fs.mkdirSync(temp + '/state', { mode: 0o700 });
    if (fixture) {
      fs.mkdirSync(s.cwd, { mode: 0o700 });
      fs.writeFileSync(
        s.cwd + '/AGENTS.md',
        'This is a disposable synthetic test folder. Only use this folder. Do not interact with any jobs or services.\n',
      );
      s.marker = random().slice(0, 14);
      fs.writeFileSync(s.cwd + '/input.txt', s.marker + '\n', { flag: 'wx', mode: 0o600 });
    }
    const rg = path.join(v.env.appRoot, 'node_modules/@vscode/ripgrep/bin');
    const env = {
      PATH: [
        rg,
        ...(fixture ? [] : [path.join(os.homedir(), '.local', 'bin')]),
        '/usr/local/bin',
        '/usr/bin',
        '/bin',
        ...(fixture
          ? []
          : (process.env.PATH || '')
              .split(':')
              .filter((p) => p.startsWith('/') && !/[\r\n]/.test(p))),
      ].join(':'),
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      SHELL: fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh',
      USER: user,
      LOGNAME: user,
      HOME: fixture ? temp + '/state' : os.homedir(),
      CODEX_HOME: temp + '/state',
      TMPDIR: temp,
      TERM: 'xterm-256color',
    };
    const child = (s.child = cp.spawn(file, ['--listen', 'stdio'], {
      cwd: s.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    child.stdout.on('data', (b) => {
      s.chunks.push(b);
      s.bytes += b.length;
      if (s.bytes > limit * 4) child.stdout.pause();
      s.wake?.();
    });
    child.stderr.on('data', (b) => {
      s.stderr = (s.stderr + b.toString()).slice(-1100);
    });
    child.on('error', (e) => {
      s.failure = e.code;
      s.wake?.();
    });
    child.on('close', (code, signal) => {
      s.failure = s.failure || String(signal || 'exit ' + code);
      s.wake?.();
    });
    child.stdin.on('error', (e) => {
      s.failure = e.code;
      s.wake?.();
    });
    lease(s);
    return {
      host,
      dir,
      cwd: s.cwd,
      user,
      os: process.platform,
      arch: process.arch,
      version,
      fixture,
      binary: digest,
      sandbox,
      leaseMs,
      ping: true,
    };
  } catch (e) {
    finish(s);
    throw e;
  }
}
async function pull(s) {
  ok(!s.wake, '重复收包。');
  if (!s.bytes && !s.failure && !s.dead)
    await new Promise((r) => {
      const t = setTimeout(() => s.wake?.(), 5000);
      s.wake = () => {
        clearTimeout(t);
        s.wake = null;
        r();
      };
    });
  ok(!s.dead, '会话已关闭。');
  if (!s.bytes && s.failure)
    throw Error('远端执行器退出 ' + s.failure + (s.fixture ? ' ' + s.stderr.slice(-260) : ''));
  let size = 0;
  const data = [];
  while (s.chunks.length && size < limit) {
    const b = s.chunks.shift();
    size += b.length;
    data.push(b);
  }
  s.bytes -= size;
  if (s.bytes < limit) s.child.stdout.resume();
  return Buffer.concat(data, size).toString('base64');
}
async function receive(m) {
  if (m?.op === 'inspect') return identity(root());
  if (m?.op === 'hello') return hello();
  const { id, op, arg, seq, tag } = m || {};
  ok(
    ['start', 'tx', 'rx', 'stop', 'verify', 'ping'].includes(op) &&
      Number.isSafeInteger(seq) &&
      seq >= 1,
    '无效操作。',
  );
  const q = pending.get(id);
  const s = active.get(id);
  const key = op === 'start' ? q?.key : s?.key;
  ok(key, '远端会话已结束。');
  verify(key, [id, op, seq, arg], tag);
  let value = true;
  if (op === 'start') {
    if (performance.now() >= q.expiresAt) {
      forget(id);
      throw Error('远端配对已过期。');
    }
    ok(seq === 1 && q.dir === arg.dir, '错误连接。');
    forget(id);
    value = start(id, key, arg);
  } else {
    checkLease(s);
    ok(seq === (s.seq[op] || 0) + 1, '远端包序号错误。');
    if (op === 'stop') finish(s);
    else {
      ok(root() === s.dir, '工作区已切换。');
      checkLease(s);
      if (op === 'ping') {
        ok(arg === null, '心跳参数无效。');
        ok(canPing(s), '远端执行器不可用。');
      }
      s.seq[op] = seq;
      lease(s);
      if (op === 'tx') {
        ok(typeof arg === 'string' && arg.length < limit * 1.4 && !s.failure, '执行器不可写。');
        await new Promise((resolve, reject) =>
          s.child.stdin.write(Buffer.from(arg, 'base64'), (err) => (err ? reject(err) : resolve())),
        );
      } else if (op === 'rx') value = await pull(s);
      else if (op === 'verify') {
        ok(s.fixture, '仅允许检查隔离样例。');
        const name = s.cwd + '/output.txt';
        const st = fs.lstatSync(name);
        ok(st.isFile() && st.size < 150, '缺少样例输出。');
        value = {
          matched: fs.readFileSync(name, 'utf8').trim() === s.marker,
          host,
          cwd: s.cwd,
          user,
        };
      }
    }
  }
  return { value, tag: sign(key, [id, op, seq, value]) };
}
function closeAll() {
  for (const id of pending.keys()) forget(id);
  for (const s of active.values()) finish(s);
}
exports.activate = async (ctx) => {
  ok(process.platform === 'linux' && digest, '需要 Linux x64 或 ARM64 执行器。');
  ok(v.env.remoteName === 'tunnel', '执行器仅支持 Remote Tunnels。');
  const dir = path.join(ctx.extensionPath, 'bin', process.arch);
  file = path.join(dir, 'codex-exec-server');
  const helper = path.join(dir, 'codex-resources', 'bwrap');
  for (const [executable, expected] of [
    [file, digest],
    [helper, sandbox],
  ]) {
    ok(
      fs.lstatSync(executable).isFile() && fs.realpathSync(executable) === executable,
      '执行器路径异常。',
    );
    const hash = crypto.createHash('sha256');
    for await (const bytes of fs.createReadStream(executable)) hash.update(bytes);
    ok(hash.digest('hex') === expected, '执行器或沙箱组件校验失败。请重新安装配套版本。');
    if (!(fs.statSync(executable).mode & 0o100)) fs.chmodSync(executable, 0o700);
  }
  ctx.subscriptions.push(
    v.commands.registerCommand(command, receive),
    v.workspace.onDidChangeWorkspaceFolders(closeAll),
  );
};
exports.deactivate = closeAll;
