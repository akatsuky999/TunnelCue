'use strict';
const fs = require('node:fs'),
  net = require('node:net'),
  path = require('node:path');
const { fileURLToPath } = require('node:url');
const { command, ok, sign, verify, limit } = require('./wire');
const { bounded, visible, projectRoot } = require('./policy');
const rpcTimeout = 90000;
const maxLine = 32 * 1024 * 1024;
const metadata = new Set([
  'fs/getMetadata',
  'fs/getMetadataBatch',
  'fs/canonicalize',
  'fs/realpath',
]);
const { verifyPeer } = require('./servers');
const toPath = (u) => (typeof u === 'string' && u.startsWith('file:///') ? fileURLToPath(u) : '');
function inside(root, p) {
  return (
    typeof p === 'string' && path.posix.resolve(p) === p && (p === root || p.startsWith(root + '/'))
  );
}
function safeFixture(cmd) {
  return cmd
    .split(/(?:&&|;|\n)/)
    .every((t) =>
      /^(?:pwd|hostname(?: -s)?|uname(?: -[sm]+)?|id -un|ls(?: -[la]+)?|cat (?:\.\/)?(?:input\.txt|output\.txt|AGENTS\.md))$/.test(
        t.trim(),
      ),
    );
}
const readonly =
  /^(?:pwd|hostname(?: -s)?|id -un|uname -[sm]+|ls(?: -[lah]+)?|(?:cat|head|tail|wc -l) (?:[a-zA-Z0-9_+-][\w+.-]*\/)*[a-zA-Z0-9_+-][\w+.-]*\.(?:py|md|txt|sh|rs|ts|js|out|log|err|toml|yaml|json|sbatch))$/;
const sensitive =
  /(^|\/)(?:\.[^/]+|authorized_keys|id_(?:rsa|ed25519)|auth\.json|(?:[a-z0-9_-]+[-_])?(?:secrets?|credentials?|api[_-]?key|passwords?|tokens?)(?:\.[^/]+)?|[^/]+\.(?:key|pem|p12|pfx|env))(?:$|\/)/i;
const owners = new Map();
function intent(name, p) {
  if (/^fs\/(?:writeFile|createDirectory|remove|copy|rename)$/.test(name)) {
    const paths = [p.path, p.sourcePath, p.destinationPath, p.from, p.to]
      .filter(Boolean)
      .map(toPath);
    return paths.length && paths.every(Boolean) ? paths.map((x) => path.posix.resolve(x)) : ['*'];
  }
  if (name === 'process/start') {
    const a = p.argv;
    if (
      Array.isArray(a) &&
      a.length === 3 &&
      /^\/(?:usr\/)?bin\/(?:bash|sh|zsh)$/.test(a[0]) &&
      ['-lc', '-c'].includes(a[1]) &&
      readonly.test(a[2])
    )
      return [];
    return ['*'];
  }
  if (name === 'process/write' || name === 'process/writeStdin') return ['*'];
  return [];
}
function overlap(a, b) {
  return a === '*' || b === '*' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}
class Channel {
  claimWrites(name, p) {
    if (this.fixture) return true;
    const incoming = intent(name, p);
    if (!incoming.length) return true;
    for (const [other, old] of owners) {
      if (other === this || other.root.authority !== this.root.authority) continue;
      if (incoming.some((file) => [...old].some((x) => overlap(x, file)))) return false;
    }
    const set = owners.get(this) || new Set();
    for (const file of incoming) set.add(file);
    owners.set(this, set);
    return true;
  }
  releaseWrites() {
    owners.delete(this);
  }

  constructor(v, root, dir, fixture, onFail, authorize, pin) {
    Object.assign(this, { v, root, dir, fixture, onFail, authorize, pin });
    this.address = dir + '/bridge.sock';
    this.seq = {};
    this.life = new AbortController();
    this.calls = {};
  }
  async rpc(op, arg = null) {
    const seq = (this.seq[op] = (this.seq[op] || 0) + 1),
      id = this.id;
    const msg = { id, seq, op, arg, tag: sign(this.key, [id, op, seq, arg]) };
    const reply = await bounded(
      this.v.commands.executeCommand(command, msg),
      op === 'stop' ? AbortSignal.timeout(5000) : this.life.signal,
      op === 'stop' ? 5000 : rpcTimeout,
      '远端执行器响应超时。',
    );
    verify(this.key, [id, op, seq, reply.value], reply.tag);
    return reply.value;
  }
  async ensureLive() {
    ok(!this.closed, '执行器通道断开，未切换本机。');
    ok(this.info?.ping === true && (await this.rpc('ping')) === true, '远端执行器未确认存活。');
  }
  async connect({ listen = true } = {}) {
    const { v, root } = this,
      guard = this.life.signal;
    const r = await bounded(
      v.commands.executeCommand(command, { op: 'hello' }),
      guard,
      rpcTimeout,
      '无法连接远端扩展。',
    );
    projectRoot(v, root);
    const peer = verifyPeer(root, this.pin, r);
    ok(typeof r.id === 'string' && /^[a-f0-9]{40}$/.test(r.id), '远端配对无效。');
    const file = root.with({ path: '/tmp/tcx1-' + r.id });
    const st = await bounded(v.workspace.fs.stat(file), guard, rpcTimeout, '配对文件检查超时。');
    ok(st.type === 1 && st.size === 32, '临时配对文件无效。');
    this.key = Buffer.from(
      await bounded(v.workspace.fs.readFile(file), guard, rpcTimeout, '配对文件读取超时。'),
    );
    guard.throwIfAborted();
    ok(this.key.length === 32, '配对数据无效。');
    this.id = r.id;
    projectRoot(v, root);
    const { authority, ...identity } = peer;
    const info = await this.rpc('start', { ...identity, fixture: this.fixture });
    verifyPeer(root, this.pin, info);
    projectRoot(v, root);
    ok(
      info.ping === true &&
        info.fixture === this.fixture &&
        (this.fixture
          ? /^\/tmp\/tcx1-run-[a-zA-Z0-9]+\/project$/.test(info.cwd)
          : info.cwd === root.path),
      '远端执行环境验证失败。',
    );
    guard.throwIfAborted();
    this.info = info;
    if (!listen) return info;
    this.server = net.createServer((socket) => {
      if (this.socket || this.closed) {
        socket.destroy();
        return;
      }
      this.socket = socket;
      socket.on('error', (e) => this.fail(e));
      socket.on('close', () => this.fail(Error('执行器通道断开，未切换本机。')));
      this.transmit().catch((e) => this.fail(e));
      this.receive().catch((e) => this.fail(e));
    });
    await new Promise((resolve, reject) =>
      this.server.once('error', reject).listen(this.address, resolve),
    );
    fs.chmodSync(this.address, 0o600);
    return info;
  }
  async checkEnvironment() {
    ok(this.info && !this.server && !this.socket, '检查通道已占用。');
    const init = {
      id: 1,
      method: 'initialize',
      params: { clientName: 'TunnelCodex', clientVersion: require('./policy').version },
    };
    await this.push(Buffer.from(JSON.stringify(init) + '\n'));
    const parts = [];
    let length = 0;
    for (let n = 0; n < 8; n++) {
      const part = Buffer.from(await this.rpc('rx'), 'base64');
      length += part.length;
      ok(length <= limit, '远端初始化响应过大。');
      parts.push(part);
      if (!part.includes(10)) continue;
      const line = Buffer.concat(parts).toString().split('\n')[0];
      const reply = JSON.parse(line);
      const env = reply?.result?.environmentInfo;
      ok(
        reply?.id === 1 && env?.platformOs === 'linux' && toPath(env.cwd) === this.info.cwd,
        'Linux 执行器未确认项目路径。',
      );
      await this.push(Buffer.from(JSON.stringify({ method: 'initialized', params: {} }) + '\n'));
      return this.ensureLive();
    }
    throw Error('Linux 执行器初始化超时，请检查执行权限。');
  }
  fail(e) {
    if (this.closed) return;
    this.close();
    this.onFail(e);
  }
  async receive() {
    while (!this.closed) {
      const chunk = await this.rpc('rx');
      if (chunk) {
        const b = Buffer.from(chunk, 'base64');
        await new Promise((r, j) => this.socket.write(b, (e) => (e ? j(e) : r())));
      }
    }
  }
  async push(data) {
    for (let n = 0; n < data.length; n += limit) {
      if (this.closed) return;
      await this.rpc('tx', data.subarray(n, n + limit).toString('base64'));
    }
  }
  async transmit() {
    const fragments = [];
    let buffered = 0;
    for await (const piece of this.socket) {
      const batch = [];
      let size = 0,
        batchFull;
      const flush = async () => {
        if (!size || this.closed) return;
        projectRoot(this.v, this.root);
        await this.push(batch.length === 1 ? batch[0] : Buffer.concat(batch, size));
        batch.length = 0;
        size = 0;
      };
      for (let start = 0; start < piece.length;) {
        if (this.closed) return;
        const index = piece.indexOf(10, start);
        const part = piece.subarray(start, index === -1 ? piece.length : index + 1);
        const split = buffered > 0;
        buffered += part.length;
        ok(buffered < maxLine, '执行消息超过上限。');
        if (index === -1) {
          fragments.push(part);
          break;
        }
        start = index + 1;
        const line = split ? Buffer.concat([...fragments, part], buffered) : part;
        fragments.length = 0;
        buffered = 0;
        ok(!this.guardLine || this.guardLine(line), '执行消息中包含受保护的认证字段。');
        const msg = JSON.parse(line.toString());
        const name = msg.method || 'reply';
        this.calls[name] = (this.calls[name] || 0) + 1;
        const smallRead = !split && line.length <= 8192 && msg.id != null && metadata.has(name);
        if (
          size &&
          (!smallRead ||
            size + line.length > limit ||
            batch.length >= 32 ||
            batchFull !== (this.isFull?.() === true))
        ) {
          await flush();
          if (this.closed) return;
        }
        const privileged = this.isFull?.() === true;
        const accepted =
          (await this.allowed(name, msg.params || {})) && (!privileged || this.isFull?.() === true);
        if (this.closed) return;
        const conflict = accepted && !this.claimWrites(name, msg.params || {});
        if (!accepted || conflict) {
          if (size) await flush();
          if (this.closed) return;
          ok(msg.id != null, '请求未授权。');
          this.socket.write(
            JSON.stringify({
              id: msg.id,
              error: {
                code: -32600,
                message: conflict
                  ? 'Another conversation is changing this workspace. Wait for it to finish. Do not retry automatically.'
                  : 'Operation declined by TunnelCodex workspace. Do not retry.',
              },
            }) + '\n',
          );
          continue;
        }
        projectRoot(this.v, this.root);
        if (smallRead) {
          batchFull = privileged;
          batch.push(line);
          size += line.length;
        } else await this.push(line);
      }
      if (size) await flush();
    }
  }
  async stateAt(filename, missing = false) {
    const { v, root } = this;
    projectRoot(v, root);
    const cwd = this.info.cwd;
    if (filename === cwd) return 'directory';
    if (!inside(cwd, filename)) return null;
    const names = filename.slice(cwd.length + 1).split('/');
    if (names.length > 48 || !names.every(visible)) return null;
    let uri = root.with({ path: cwd });
    for (const [i, part] of names.entries()) {
      uri = v.Uri.joinPath(uri, part);
      const last = i === names.length - 1;
      if (
        v.workspace.textDocuments.some(
          (doc) => doc.isDirty && doc.uri.toString() === uri.toString(),
        )
      )
        return null;
      let st;
      try {
        st = await bounded(
          v.workspace.fs.stat(uri),
          this.life.signal,
          rpcTimeout,
          '文件检查超时。',
        );
      } catch (e) {
        if (missing && e.code === 'FileNotFound' && last) return 'missing';
        return null;
      }
      if (!last && st.type !== v.FileType.Directory) return null;
      if (last) {
        if (st.type === v.FileType.Directory) return 'directory';
        if (st.type !== v.FileType.File) return null;
        return [st.type, st.mtime, st.size].join('/');
      }
    }
    return null;
  }
  async allowed(name, p) {
    const cwd = this.info.cwd;
    const full = this.isFull?.() === true;
    if (name === 'process/start') {
      const args = p.argv,
        where = toPath(p.cwd);
      if (
        !where ||
        !Array.isArray(args) ||
        !args.length ||
        !args.every((x) => typeof x === 'string')
      )
        return false;
      if (full && !this.fixture) return true;
      if (!inside(cwd, where)) return false;
      const isShell =
        args.length === 3 &&
        /^\/(?:usr\/)?bin\/(?:bash|zsh|sh)$/.test(args[0]) &&
        ['-c', '-lc'].includes(args[1]);
      const cmd = isShell ? args[2] : JSON.stringify(args);
      if (this.fixture) {
        if (!isShell || where !== cwd) return false;
        if (full && cmd === 'cp input.txt ../proof.txt') return true;
        if (!safeFixture(cmd)) return false;
      }
      if (full) return true;
      if ((await this.stateAt(where)) !== 'directory') return false;
      if (this.fixture) return this.authorize('read', cmd, where);
      if (isShell && readonly.test(cmd) && !sensitive.test(cmd.split(' ').at(-1))) {
        if (/^(cat|head|tail|wc) /.test(cmd)) {
          const file = path.posix.join(where, cmd.split(' ').at(-1));
          if (!(await this.stateAt(file))) return false;
        }
        return this.authorize('read', cmd, where);
      }
      return this.authorize('command', cmd, where);
    }
    if (name === 'process/writeStdin' || name === 'process/write') {
      if (this.fixture) return false;
      if (full) return true;
      return this.authorize('command', JSON.stringify(p), cwd);
    }
    if (name.startsWith('fs/')) {
      if (metadata.has(name)) return true;
      const filename = toPath(p.path);
      if (name === 'fs/readFile' || name === 'fs/readDirectory' || name === 'fs/readFileStream') {
        if (full && !this.fixture) return Boolean(filename);
        if (!inside(cwd, filename) || sensitive.test(filename)) return false;
        if (
          this.fixture &&
          ![cwd, cwd + '/AGENTS.md', cwd + '/input.txt', cwd + '/output.txt'].includes(filename)
        )
          return false;
        if (full) return true;
        return !!(await this.stateAt(filename)) && this.authorize('read', filename, cwd);
      }
      if (
        this.fixture &&
        !(
          name === 'fs/writeFile' &&
          filename === cwd + '/output.txt' &&
          typeof p.dataBase64 === 'string' &&
          p.dataBase64.length < 200
        )
      )
        return false;
      if (
        !['fs/writeFile', 'fs/createDirectory', 'fs/remove', 'fs/copy', 'fs/rename'].includes(name)
      )
        return false;
      const targets = [p.path, p.sourcePath, p.destinationPath, p.from, p.to]
        .filter(Boolean)
        .map(toPath);
      if (full) {
        if (!targets.length || targets.some((x) => !x)) return false;
        return !this.v.workspace.textDocuments.some(
          (d) =>
            d.isDirty &&
            d.uri.scheme === this.root.scheme &&
            d.uri.authority === this.root.authority &&
            targets.some((x) => inside(x, d.uri.path)),
        );
      }
      if (
        targets.length !== (['fs/copy', 'fs/rename'].includes(name) ? 2 : 1) ||
        targets.some((x) => !inside(cwd, x) || x === cwd || sensitive.test(x))
      )
        return false;
      const before = await Promise.all(targets.map((x) => this.stateAt(x, true)));
      if (before.some((x) => !x) || (name === 'fs/remove' && before.includes('directory')))
        return false;
      if (
        name === 'fs/writeFile' &&
        (typeof p.dataBase64 !== 'string' ||
          p.dataBase64.length > 170000 ||
          before.includes('directory'))
      )
        return false;
      const content = p.dataBase64 ? Buffer.from(p.dataBase64, 'base64').toString('utf8') : '';
      if (content.includes('\0') || content.includes('\ufffd')) return false;
      const approved = await this.authorize(
        name === 'fs/writeFile' ? 'write' : 'change',
        name + ' ' + targets.join(' → ') + '\n' + content,
        cwd,
      );
      if (!approved || this.closed) return false;
      const after = await Promise.all(targets.map((x) => this.stateAt(x, true)));
      return after.every((x, i) => x && x === before[i]);
    }
    return [
      'initialize',
      'initialized',
      'reply',
      'environment/info',
      'environment/status',
      'environmentConfig/read',
      'process/terminate',
      'process/resize',
      'process/read',
      'process/ack',
      'process/list',
      'process/wait',
      'process/resizePty',
      'process/closeStdin',
      'session/close',
      'session/resume',
      'session/ack',
    ].includes(name);
  }
  close() {
    this.releaseWrites();
    if (this.closed) return;
    this.closed = true;
    if (this.id && this.key) this.stopping = this.rpc('stop').catch(() => false);
    this.life.abort();
    this.socket?.destroy();
    this.server?.close();
  }
}
module.exports = { Channel, safeFixture, inside };
