'use strict';
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs/promises');
const path = require('node:path');
const { requireThat: check, projectRoot } = require('./policy');
const oauth = require('./oauth');
const KEY = 'tunnelcodex.oauth.v1',
  USAGE = 'https://chatgpt.com/settings/usage';
async function locked(dir, fn) {
  const file = path.join(dir, 'oauth.lock');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  for (let n = 0; ; n++) {
    try {
      await fs.mkdir(file, { mode: 0o700 });
      break;
    } catch (e) {
      if (e.code !== 'EEXIST' || n > 80) throw Error('另一个窗口正在登录或刷新，请稍后再试。');
      const st = await fs.stat(file).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 15 * 60 * 1000) await fs.rmdir(file).catch(() => {});
      await wait(250);
    }
  }
  try {
    return await fn();
  } finally {
    await fs.rmdir(file).catch(() => {});
  }
}
class Account {
  constructor(v, ctx, changed) {
    this.v = v;
    this.ctx = ctx;
    this.changed = changed;
    this.state = 'offline';
    this.run = (fn) => locked(ctx.globalStorageUri.fsPath, fn);
    ctx.subscriptions.push(
      ctx.secrets.onDidChange((e) => {
        if (e.key === KEY) void this.sync().catch(() => changed(true));
      }),
    );
  }
  async read() {
    return JSON.parse((await this.ctx.secrets.get(KEY)) || '{}');
  }
  async save(data) {
    await this.ctx.secrets.store(KEY, JSON.stringify(data));
    await this.sync();
  }
  async sync() {
    const d = await this.read(),
      r = d.session;
    const prev = this.grant;
    this.grant = r?.grant;
    this.historyIdentity = r?.sub && r?.client ? [r.sub, r.client] : null;
    this.state = !r ? 'offline' : d.checked === r.grant ? 'confirmed' : 'pending';
    this.changed(!!prev && prev !== this.grant);
  }
  usage() {
    return this.v.env.openExternal(this.v.Uri.parse(USAGE));
  }
  async login(signal, fresh = false) {
    const root = projectRoot(this.v);
    const first = await this.run(async () => {
      const d = await this.read();
      if (d.session && !fresh) {
        await this.sync();
        return;
      }
      check(!d.session, '请先退出当前授权。');
      d.host ||= 'urn:uuid:' + randomUUID();
      await this.save(d);
      signal.throwIfAborted();
      const r = await oauth.signIn(
        d.host,
        fresh ? null : d.prior,
        (url) => this.v.env.openExternal(this.v.Uri.parse(url)),
        signal,
      );
      if (signal.aborted) {
        await oauth.revoke(r).catch(() => {});
        signal.throwIfAborted();
      }
      await this.save({ host: d.host, prior: { sub: r.sub, client: r.client }, session: r });
      return !d.prior;
    });
    signal.throwIfAborted();
    projectRoot(this.v, root);
    if (first) return this.confirm(true, signal);
    return true;
  }
  async confirm(first = false, signal) {
    const root = projectRoot(this.v);
    const grant = (await this.read()).session?.grant;
    check(grant, '需要先授权。');
    const ok = '已核对，不使用额外点数',
      usage = 'Manage usage';
    const reply = await this.v.window.showInformationMessage(
      first ? '你正在使用 ChatGPT 套餐' : '请核对 ChatGPT 套餐与额外点数',
      {
        modal: true,
        detail:
          (first
            ? '模型请求计入 ChatGPT 套餐。点击输入框上方的“ChatGPT 套餐”可管理用量。\n\n'
            : '') + '请确认账号和用量上限，确保不会使用额外点数。插件无法读取或调整这些限制。',
      },
      usage,
      ok,
    );
    signal?.throwIfAborted();
    projectRoot(this.v, root);
    if (reply === usage) {
      await this.usage();
      return false;
    }
    if (reply !== ok) return false;
    await this.run(async () => {
      const d = await this.read();
      check(d.session?.grant === grant, '授权已变化。');
      await this.save({ ...d, checked: grant });
    });
    return true;
  }
  async logout() {
    return this.run(async () => {
      const d = await this.read();
      const revoked = await oauth.revoke(d.session).catch(() => false);
      await this.save({ host: d.host, prior: d.prior });
      check(revoked, '已清除本插件本地凭据，远端撤销未确认，请在 ChatGPT 连接管理中解除授权。');
    });
  }
  async access(expected, requireCap = true) {
    projectRoot(this.v);
    return this.run(async () => {
      const d = await this.read();
      let r = d.session;
      check(r && (!expected || expected === r.grant), '授权已断开或账号已改变，请重新登录。');
      check(!requireCap || d.checked === r.grant, '请先核对额外点数限制。');
      const now = Date.now();
      if (r.expires - now < 180000 && r.earliest <= now) {
        r = await oauth.renew(r);
        await this.save({ ...d, session: r });
      }
      check(r.expires > Date.now() + 5000, '授权已过期或尚未到续期时间。');
      return { access: r.access, grant: r.grant, revision: r.revision, expires: r.expires };
    });
  }
}
module.exports = { Account, locked };
