'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { requireThat: ok, digest } = require('./policy');
const DEFAULT_RULES =
  '# Project instructions\nWork in the connected Linux project. Keep changes focused and verify the results.\n';
const SIZES = Object.freeze([128000, 256000, 512000, 872000]);
function windows(model) {
  return ['gpt-6.3-astra', 'gpt-6.2-sol'].includes(model) ? SIZES : [];
}
function validWindow(model, value) {
  return (
    value === 0 ||
    (windows(model).length > 0 && Number.isInteger(value) && value > 50000 && value <= 872000)
  );
}
function meta(text) {
  ok(
    typeof text === 'string' &&
      text.trim() &&
      !text.includes('\0') &&
      Buffer.from(text).toString() === text,
    '规则必须是非空 UTF-8 Markdown。',
  );
  ok(Buffer.byteLength(text) <= 131072, '规则超过 128 KiB，已保留上一版，未截断。');
  ok(
    !/(?:-----BEGIN [\w ]*PRIVATE KEY-----|\bsk-[\w-]{20,}|authorization:\s*bearer\s+\S{12,})/i.test(
      text,
    ),
    '规则中可能包含凭据，请先移除。',
  );
  return {
    hash: digest(text),
    bytes: Buffer.byteLength(text),
    lines: text.split(/\r\n?|\n/).length - Number(/[\r\n]$/.test(text)),
  };
}
function publicInfo({ version, hash, bytes, lines, time }) {
  return { version, hash, bytes, lines, time };
}
function readPrivate(file, limit) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    const s = fs.fstatSync(fd);
    ok(
      s.isFile() && s.uid === process.getuid() && !(s.mode & 0o077) && s.size <= limit,
      '本机规则文件类型、权限或大小异常。',
    );
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
class Vault {
  constructor(ctx, scope = 'default') {
    this.scope = 'tunnelcodex.rules.v1.' + digest(scope);
    this.ctx = ctx;
    this.dir = ctx.globalStorageUri.fsPath;
    this.file = path.join(this.dir, this.scope);
    this.seed = this.file + '.import.md';
    this.lock = this.file + '.lock';
  }
  async init({ defaults = false } = {}) {
    const KEY = this.scope;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let key = await this.ctx.secrets.get(KEY);
    if (!key && !fs.existsSync(this.file)) {
      await this.exclusive(async () => {
        key = await this.ctx.secrets.get(KEY);
        if (!key) {
          ok(!fs.existsSync(this.file), '本机规则密钥已丢失。');
          key = crypto.randomBytes(32).toString('base64');
          await this.ctx.secrets.store(KEY, key);
        }
      });
    }
    ok(key, '规则密钥不可用，无法继续。');
    this.key = Buffer.from(key, 'base64');
    if (!fs.existsSync(this.file) && fs.existsSync(this.seed)) {
      const buf = readPrivate(this.seed, 131072),
        text = buf.toString();
      ok(buf.equals(Buffer.from(text)), '导入文件编码错误。');
      await this.save(text, 0);
      if (this.read()[0].hash === digest(buf)) fs.unlinkSync(this.seed);
    }
    if (defaults && !fs.existsSync(this.file)) {
      try {
        await this.save(DEFAULT_RULES, 0);
      } catch (e) {
        if (!fs.existsSync(this.file)) throw e;
        this.current();
      }
    }
    return this;
  }
  async exclusive(fn) {
    for (let n = 0; ; n++) {
      try {
        fs.mkdirSync(this.lock, { mode: 0o700 });
        break;
      } catch (e) {
        if (e.code !== 'EEXIST' || n > 60) throw Error('项目规则正在更新，稍后重试。');
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    try {
      return await fn();
    } finally {
      fs.rmdirSync(this.lock);
    }
  }
  read() {
    const buf = readPrivate(this.file, 4 * 1024 * 1024);
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, 12));
    decipher.setAAD(Buffer.from(this.scope));
    decipher.setAuthTag(buf.subarray(12, 28));
    const data = JSON.parse(
      Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString(),
    );
    ok(
      data.length && data.every((item) => meta(item.text).hash === item.hash),
      '规则完整性校验失败。',
    );
    return data;
  }
  info() {
    try {
      return publicInfo(this.read()[0]);
    } catch {
      return {
        version: 0,
        error: fs.existsSync(this.file)
          ? '规则无法解密或已损坏，已暂停发送。'
          : '请先在设置中保存项目规则。',
      };
    }
  }
  current() {
    try {
      return this.read()[0];
    } catch {
      throw Error(this.info().error || '无法读取规则。');
    }
  }
  async save(text, expected) {
    const fields = meta(text);
    return this.exclusive(async () => {
      const versions = fs.existsSync(this.file) ? this.read() : [];
      ok(expected === (versions[0]?.version || 0), '另一窗口已更新规则，请重新核对。');
      if (versions[0]?.hash === fields.hash) return versions[0];
      const item = { ...fields, text, time: Date.now(), version: expected + 1 };
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
      cipher.setAAD(Buffer.from(this.scope));
      const body = Buffer.concat([
        cipher.update(JSON.stringify([item, ...versions.slice(0, 3)])),
        cipher.final(),
      ]);
      const tmp = this.file + '.' + crypto.randomUUID();
      try {
        fs.writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), body]), {
          mode: 0o600,
          flag: 'wx',
          flush: true,
        });
        fs.renameSync(tmp, this.file);
      } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
      return this.current();
    });
  }
}
function profile(rule, model, window = 0) {
  ok(validWindow(model, window), '当前模型不支持此上下文大小。');
  ok(rule?.version > 0 && meta(rule.text).hash === rule.hash, '规则未就绪。');
  return Object.freeze({ version: rule.version, hash: rule.hash, text: rule.text, model, window });
}
function instructions(p) {
  if (!p) return {};
  return {
    developerInstructions: p.text,
    config: {
      agents: { enabled: false },
      features: { multi_agent: false, multi_agent_v2: false, subagent_thread_environments: false },
      ...(p.window ? { model_context_window: p.window } : {}),
    },
  };
}
module.exports = { Vault, profile, windows, validWindow, meta, publicInfo, instructions };
