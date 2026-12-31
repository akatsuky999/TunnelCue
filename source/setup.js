'use strict';
const fs = require('node:fs/promises');
const { setTimeout: wait } = require('node:timers/promises');
const { projectRoot, requireThat: ok } = require('./policy');
const { findCLI } = require('./runtime');
const { Channel } = require('./channel');
const { Servers, inspect, install, scope, detail, verifyPeer } = require('./servers');

class Setup {
  constructor(v, ctx, { busy, render, refresh }) {
    Object.assign(this, { v, ctx, busy, render, refresh });
    this.servers = new Servers(ctx);
    this.issue = '';
  }
  reset(root) {
    this.job?.abort();
    this.job = undefined;
    this.installing = undefined;
    this.issue = '';
    this.missing = false;
    this.missingCLI = false;
    this.root = root;
    this.pin = root && this.servers.current(root);
    return this.pin;
  }
  state() {
    return {
      tunnel: this.root?.authority.slice(7),
      user: this.pin?.user,
      host: this.pin?.host,
      arch: this.pin?.arch,
      pending: !!this.job,
      installing: !!this.job && this.installing === this.job,
      issue: this.issue,
      missing: this.missing,
      missingCLI: this.missingCLI,
    };
  }
  requirePin() {
    const root = projectRoot(this.v, this.root);
    const current = this.servers.current(root);
    ok(
      this.pin && current && scope(this.pin) === scope(current),
      '请先在 TunnelCodex 中配置并确认当前服务器。',
    );
    return this.pin;
  }
  async run(action) {
    ok(!this.job && !this.busy(), '请先结束当前操作。');
    const w = this.v.window;
    const job = (this.job = new AbortController());
    const signal = job.signal;
    this.issue = '';
    this.render();
    try {
      if (action === 'servers') return await this.manage(signal);
      if (
        action === 'setup' &&
        !this.root &&
        !this.v.env?.remoteName &&
        process.platform === 'darwin'
      ) {
        return await this.v.commands.executeCommand('workbench.action.remote.showMenu');
      }
      const root = projectRoot(this.v, this.root);
      const guard = () => {
        signal.throwIfAborted();
        projectRoot(this.v, root);
        ok(!this.busy(), '请先结束当前操作。');
      };
      if (action === 'installExecutor') {
        const yes = '安装到当前 Tunnel';
        const decision = await w.showInformationMessage(
          '安装 TunnelCodex Executor？',
          {
            modal: true,
            detail:
              root.authority.slice(7) + '\n' + root.path + '\n\n如需重载 VS Code，请先保存工作。',
          },
          yes,
        );
        if (decision !== yes) return false;
        guard();
        this.installing = job;
        this.render();
        try {
          await install(this.v, this.ctx, root, signal);
        } catch (e) {
          signal.throwIfAborted();
          throw Error(
            '未能安装执行器。请在当前 Tunnel 窗口用“从 VSIX 安装”选择随附的 Executor 包。' +
              String(e.message || '').slice(0, 120),
          );
        }
        guard();
        this.installing = undefined;
        this.render();
        await wait(450, undefined, { signal });
      }
      let peer;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          peer = await inspect(this.v, root, signal);
          this.missing = false;
          break;
        } catch (e) {
          if (e.code !== 'MISSING_EXECUTOR' || action !== 'installExecutor' || attempt === 3)
            throw e;
          await wait(750, undefined, { signal });
        }
      }
      guard();
      if (action === 'check') {
        verifyPeer(root, this.requirePin(), peer);
        await this.probe(root, peer, signal);
        guard();
        void w.showInformationMessage(
          'TunnelCodex · ' + peer.user + '@' + peer.host + ' · Linux ' + peer.arch + ' · 连接正常',
        );
        return true;
      }
      const yes = '确认并绑定';
      const existing = this.servers.current(root);
      const changed = existing && scope(peer) !== scope(existing);
      const answer = await w.showWarningMessage(
        changed ? '远端身份已变化，请重新确认' : '确认当前 Linux 服务器和项目？',
        {
          modal: true,
          detail:
            detail(peer) +
            (changed ? '\n\n原配置\n' + detail(existing) : '') +
            '\n\n仅连接可信服务器。命令在 Linux 执行，默认请求批准。提示、文件内容和工具输出可能由 Mac 发送至 OpenAI。',
        },
        yes,
      );
      if (answer !== yes) return false;
      guard();
      const confirmed = await inspect(this.v, root, signal);
      guard();
      verifyPeer(root, peer, confirmed);
      await this.probe(root, peer, signal);
      guard();
      await this.servers.save(root, peer);
      signal.throwIfAborted();
      this.refresh();
      void this.v.commands.executeCommand('tunnelCodex.chat.focus');
      return true;
    } catch (e) {
      if (signal.aborted) return false;
      this.issue = String(e.message || e).slice(0, 480);
      this.missing = e.code === 'MISSING_EXECUTOR';
      this.missingCLI = e.code === 'MISSING_CLI';
      if (this.missing && !this.pin) return false;
      throw e;
    } finally {
      if (this.job === job) {
        this.job = undefined;
        this.render();
      }
    }
  }
  async probe(root, pin, signal) {
    await findCLI(this.v);
    signal.throwIfAborted();
    const dir = await fs.mkdtemp('/private/tmp/tcx-check-');
    const channel = new Channel(
      this.v,
      root,
      dir,
      false,
      () => {},
      async () => false,
      pin,
    );
    const cancel = () => channel.close();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      await channel.connect({ listen: false });
      await channel.checkEnvironment();
    } finally {
      signal.removeEventListener('abort', cancel);
      channel.close();
      await channel.stopping;
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
  async manage(signal) {
    const w = this.v.window;
    const list = this.servers.all().map((pin) => ({
      label: pin.user + '@' + pin.host,
      description: pin.authority.slice(7) + ' · ' + pin.arch,
      detail: pin.dir,
      pin,
    }));
    if (this.root)
      list.unshift({
        label: this.pin ? '重新核对当前项目' : '绑定当前项目',
        detail: this.root.path,
        action: 'bind',
      });
    list.push({
      label: '连接其他 Tunnel…',

      action: 'connect',
    });
    const item = await w.showQuickPick(list, {
      title: 'TunnelCodex · 管理服务器',
      placeHolder: '选择项目',
    });
    signal.throwIfAborted();
    if (!item) return false;
    if (item.action === 'connect')
      return this.v.commands.executeCommand('workbench.action.remote.showMenu');
    if (item.action === 'bind') {
      this.job = undefined;
      return this.run('setup');
    }
    if (!item.pin) return false;
    const action = await w.showQuickPick(
      [
        { label: '在新窗口打开', action: 'open' },
        { label: '解除绑定…', action: 'forget', detail: '保留加密历史和项目规则。' },
      ],
      { title: item.label + ' · ' + item.pin.dir, placeHolder: item.pin.authority.slice(7) },
    );
    signal.throwIfAborted();
    if (action?.action === 'open') {
      const uri = this.v.Uri.from({
        scheme: 'vscode-remote',
        authority: item.pin.authority,
        path: item.pin.dir,
      });
      verifyPeer(uri, this.servers.current(uri), item.pin);
      return this.v.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
    }
    if (action?.action !== 'forget') return false;
    const yes = '解除绑定';
    const answer = await w.showWarningMessage(
      '解除此项目的服务器绑定？',
      {
        modal: true,
        detail:
          detail(item.pin) +
          '\n\n不会删除服务器文件、加密历史或规则。重新确认相同身份和目录后可恢复使用。',
      },
      yes,
    );
    if (answer !== yes) return false;
    signal.throwIfAborted();
    ok(!this.busy(), '请先结束当前操作。');
    await this.servers.forget(item.pin);
    if (!signal.aborted && this.pin && scope(item.pin) === scope(this.pin)) this.refresh();
    return true;
  }
}
module.exports = { Setup };
