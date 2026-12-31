'use strict';
const fs = require('node:fs/promises');
const { constants: flags } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const { setTimeout: wait } = require('node:timers/promises');
const compress = promisify(zlib.deflateRaw),
  expand = promisify(zlib.inflateRaw);
const codec = require('./record-codec');
const MAX = 256 * 1024 * 1024;
const FILE = /^[a-f0-9]{64}\.chat$/;
const CARD_MAX = 16 * 1024;
const TEMP = /^\.pending-[a-f0-9]{32}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const CHECK = 'check';
const nonce = () => crypto.randomBytes(16).toString('hex');
const conflict = '其他窗口已更改或删除此对话，本次保存已暂停。请先核对历史记录。';
function ensure(condition, message) {
  if (!condition) throw Error(message);
}
function valid(id, updated) {
  ensure(typeof id === 'string' && UUID.test(id), '历史对话标识无效。');
  ensure(Number.isSafeInteger(updated) && updated >= 0, '历史对话时间无效。');
}
function privateFile(s) {
  ensure(
    s.isFile() &&
      s.uid === BigInt(process.getuid()) &&
      s.nlink === 1n &&
      !(s.mode & 0o077n) &&
      s.size >= 28n &&
      s.size <= BigInt(MAX + 1024 * 1024),
    '会话文件类型、大小或访问权限异常。',
  );
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}
async function privateDirectory(dir) {
  const s = await fs.lstat(dir);
  ensure(
    s.isDirectory() &&
      s.uid === process.getuid() &&
      !(s.mode & 0o077) &&
      (await fs.realpath(dir)) === dir,
    '会话目录的类型或访问权限异常。',
  );
  return s.dev + '/' + s.ino;
}
async function prepare(dir) {
  let parent = dir;
  for (;;) {
    const s = await fs.lstat(parent).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (s) {
      ensure(
        s.isDirectory() && (await fs.realpath(parent)) === parent,
        '会话目录不能经过符号链接。',
      );
      break;
    }
    parent = path.dirname(parent);
  }
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return privateDirectory(dir);
}
async function syncDir(dir) {
  const handle = await fs.open(dir, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function exclusive(dir, task) {
  const gate = path.join(dir, '.writer'),
    ticket = path.join(dir, '.claim-' + nonce());
  const owner = process.pid + '-' + nonce();
  await fs.mkdir(ticket, { mode: 0o700 });
  let acquired = false;
  try {
    await fs.writeFile(path.join(ticket, owner), '', { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(ticket, gate);
        acquired = true;
        break;
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e;
        ensure(attempt < 250, '其他窗口正在更新历史记录，请稍后重试。');
        try {
          await privateDirectory(gate);
          const names = await fs.readdir(gate);
          if (!names.length) continue;
          const pid = /^([1-9][0-9]*)-[a-f0-9]{32}$/.exec(names[0]);
          ensure(names.length === 1 && pid, '历史记录锁异常。');
          try {
            process.kill(Number(pid[1]), 0);
          } catch (err) {
            if (err.code === 'ESRCH') {
              await fs.unlink(path.join(gate, names[0]));
              continue;
            }
            if (err.code !== 'EPERM') throw err;
          }
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        await wait(25);
      }
    }
    return await task();
  } finally {
    const d = acquired ? gate : ticket;
    await fs.unlink(path.join(d, owner)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    await fs.rmdir(d).catch((e) => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e;
    });
  }
}
class History {
  #key;
  #tail = Promise.resolve();
  #seen = new Map();
  #identity;
  #marker;
  constructor(ctx, scope, base = path.join(ctx.globalStorageUri.fsPath, 'storage')) {
    ensure(typeof scope === 'string' && scope.trim(), '缺少会话归属。');
    ensure(
      path.isAbsolute(base) && base !== '/' && !base.split('/').includes('..'),
      '会话目录无效。',
    );
    base = path.resolve(base);
    if (process.platform === 'darwin' && /^\/(?:var|tmp)\//.test(base)) base = '/private' + base;
    this.secrets = ctx.secrets;
    this.scope = crypto.createHash('sha256').update(scope).digest('hex');
    this.name = 'tunnelcodex.history.v1.' + this.scope;
    this.dir = path.join(base, 'history-v1', this.scope);
    this.warnings = [];
  }
  async init() {
    const identity = await prepare(this.dir);
    await exclusive(this.dir, async () => {
      const names = await fs.readdir(this.dir);
      const initialized = names.includes(CHECK);
      ensure(
        initialized || !names.some((n) => FILE.test(n)),
        '会话密钥校验文件丢失，已保留原始数据。',
      );
      let saved = await this.secrets.get(this.name);
      if (saved === undefined) {
        ensure(!initialized, '本机历史密钥不可用，未覆盖原始数据。');
        saved = crypto.randomBytes(32).toString('base64');
        await this.secrets.store(this.name, saved);
        ensure((await this.secrets.get(this.name)) === saved, '会话密钥写入失败。');
      }
      ensure(typeof saved === 'string' && /^[a-zA-Z0-9+/]{43}=$/.test(saved), '会话密钥格式无效。');
      this.#key = Buffer.from(saved, 'base64');
      if (initialized) {
        const marker = await this.#read(CHECK).catch(() => null);
        ensure(
          marker?.plain.toString() === 'history-v1',
          '会话密钥不匹配或校验失败，未覆盖原始数据。',
        );
      } else {
        await this.#commit(CHECK, Buffer.from('history-v1'));
      }
      for (const name of names.filter((n) => TEMP.test(n)))
        await fs.unlink(path.join(this.dir, name));
      this.#marker = privateFile(await fs.lstat(path.join(this.dir, CHECK), { bigint: true }));
      this.#identity = identity;
    });
    return this;
  }
  #queue(fn) {
    const job = this.#tail.then(async () => {
      ensure(
        this.#identity && (await privateDirectory(this.dir)) === this.#identity,
        '历史目录已变更，请重新连接。',
      );
      return fn();
    });
    this.#tail = job.catch(() => {});
    return job;
  }
  flush() {
    return this.#tail;
  }
  #file(id) {
    return crypto.createHmac('sha256', this.#key).update(id).digest('hex') + '.chat';
  }
  #aad(name) {
    return Buffer.from('history-v1/' + this.scope + '/' + name);
  }
  async #read(name, maxBytes = MAX + 1024 * 1024) {
    const handle = await fs.open(
      path.join(this.dir, name),
      flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK,
    );
    try {
      const st = await handle.stat({ bigint: true });
      const rev = privateFile(st);
      ensure(st.size <= BigInt(maxBytes), '记录超过读取上限。');
      const data = await handle.readFile();
      ensure(rev === privateFile(await handle.stat({ bigint: true })), conflict);
      const cipher = crypto.createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12));
      cipher.setAAD(this.#aad(name));
      cipher.setAuthTag(data.subarray(12, 28));
      const plain = cipher.update(data.subarray(28));
      ensure(cipher.final().length === 0, '会话解密结果无效。');
      return { plain, rev };
    } finally {
      await handle.close();
    }
  }
  async #commit(name, plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(this.#aad(name));
    const body = cipher.update(plain);
    cipher.final();
    return this.#install(name, iv, cipher.getAuthTag(), body);
  }
  async #install(name, iv, tag, body) {
    const tmp = path.join(this.dir, '.pending-' + nonce()),
      file = path.join(this.dir, name);
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      if (name.endsWith('.chat.card')) {
        await handle.writeFile(Buffer.concat([iv, tag, body]));
        await fs.rename(tmp, file);
      } else {
        await handle.writeFile(iv);
        await handle.writeFile(tag);
        await handle.writeFile(body);
        await handle.sync();
        await fs.rename(tmp, file);
        await syncDir(this.dir);
      }
      return privateFile(await handle.stat({ bigint: true }));
    } finally {
      await handle.close();
      await fs.unlink(tmp).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
    }
  }
  async #decode(name) {
    const { plain, rev } = await this.#read(name);
    const raw = await expand(plain, { maxOutputLength: MAX });
    const data = JSON.parse(raw.toString());
    valid(data.id, data.updated);
    ensure(this.#file(data.id) === name, conflict);
    return { data, rev, bytes: raw.length };
  }
  async #entry(name, preview, pending) {
    if (preview) {
      const rev = privateFile(await fs.lstat(path.join(this.dir, name), { bigint: true }));
      try {
        const { plain } = await this.#read(name + '.card', CARD_MAX);
        const card = JSON.parse(plain.toString());
        const { id, updated } = card.data;
        valid(id, updated);
        if (
          card.version === 1 &&
          card.rev === rev &&
          this.#file(id) === name &&
          Number.isSafeInteger(card.bytes) &&
          card.bytes > 0 &&
          card.bytes <= MAX
        )
          return { data: card.data, rev, bytes: card.bytes };
      } catch {}
    }
    const decoded = await this.#decode(name);
    if (!preview) return decoded;
    const { rev, bytes } = decoded;
    const data = preview(decoded.data);
    ensure(data.id === decoded.data.id && data.updated === decoded.data.updated, conflict);
    const value = Buffer.from(JSON.stringify({ version: 1, rev, bytes, data }));
    if (value.length + 28 <= CARD_MAX) pending.push({ name, value, rev });
    return { data: JSON.parse(value.toString()).data, rev, bytes };
  }
  async #publish(pending) {
    if (!pending.length) return;
    const batch = pending.splice(0);
    try {
      await exclusive(this.dir, async () => {
        await this.#validateKey();
        for (let i = 0; i < batch.length; i += 4) {
          await Promise.allSettled(
            batch.slice(i, i + 4).map(async ({ name, value, rev }) => {
              if (privateFile(await fs.lstat(path.join(this.dir, name), { bigint: true })) === rev)
                await this.#commit(name + '.card', value);
            }),
          );
        }
      });
    } catch {}
  }
  list(preview, preserve = []) {
    return this.#queue(async () => {
      await this.#validateKey();
      const entries = [],
        pending = [];
      const skip = new Set(preserve.map((id) => this.#file(id)));
      this.warnings = [];
      for (const name of (await fs.readdir(this.dir)).filter((n) => FILE.test(n))) {
        if (skip.has(name)) continue;
        try {
          const { data, rev, bytes } = await this.#entry(name, preview, pending);
          if (pending.length >= 32) await this.#publish(pending);
          this.#seen.set(data.id, { rev, updated: data.updated, bytes });
          entries.push(data);
        } catch (e) {
          if (e.code === 'ENOENT') continue;
          this.warnings.push('一条历史记录未通过读取校验，已保留原文件。');
        }
      }
      await this.#publish(pending);
      return entries.sort((a, b) => b.updated - a.updated);
    });
  }
  read(id) {
    valid(id, 0);
    return this.#queue(async () => {
      const name = this.#file(id);
      ensure(await this.#compare(id, name), conflict);
      const { data, rev } = await this.#decode(name);
      ensure(rev === this.#seen.get(id)?.rev && data.id === id, conflict);
      ensure(await this.#compare(id, name), conflict);
      return data;
    });
  }
  recordBytes(id) {
    return this.#seen.get(id)?.bytes;
  }
  async #validateKey() {
    ensure(
      (await this.secrets.get(this.name)) === this.#key.toString('base64'),
      '历史密钥已更改，请重新连接。',
    );
    ensure(
      privateFile(await fs.lstat(path.join(this.dir, CHECK), { bigint: true })) === this.#marker,
      '密钥校验文件已更改，请重新连接。',
    );
  }
  async #compare(id, name, updated) {
    await this.#validateKey();
    const known = this.#seen.get(id);
    const st = await fs.lstat(path.join(this.dir, name), { bigint: true }).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    ensure(!known?.deleted && (st ? privateFile(st) : undefined) === known?.rev, conflict);
    ensure(updated === undefined || !known || updated >= known.updated, conflict);
    return !!st;
  }
  async save(snapshot) {
    const { id, updated } = snapshot;
    valid(id, updated);
    const staged = codec.large(snapshot) ? codec.staged(snapshot) : null;
    const raw = staged ? null : JSON.stringify(snapshot);
    if (raw) codec.checkBytes(Buffer.byteLength(raw), MAX);
    return this.#queue(async () => {
      const name = this.#file(id);
      let publish, bytes;
      if (staged) {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.#key, iv);
        cipher.setAAD(this.#aad(name));
        const encoded = await codec.encode(staged, cipher, MAX);
        bytes = encoded.bytes;
        const tag = cipher.getAuthTag();
        publish = () => this.#install(name, iv, tag, encoded.body);
      } else {
        bytes = Buffer.byteLength(raw);
        const data = await compress(raw, { level: 1 });
        publish = () => this.#commit(name, data);
      }
      await exclusive(this.dir, async () => {
        await this.#compare(id, name, updated);
        const rev = await publish();
        this.#seen.set(id, { rev, updated, bytes });
      });
    });
  }
  async remove(id, { reusable = false } = {}) {
    valid(id, 0);
    return this.#queue(() =>
      exclusive(this.dir, async () => {
        const name = this.#file(id);
        if (await this.#compare(id, name)) {
          await fs.unlink(path.join(this.dir, name + '.card')).catch((e) => {
            if (e.code !== 'ENOENT') throw e;
          });
          await fs.unlink(path.join(this.dir, name));
          await syncDir(this.dir);
        }
        if (reusable) this.#seen.delete(id);
        else this.#seen.set(id, { deleted: true });
      }),
    );
  }
}
module.exports = { History };
