'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { command, validIdentity, validDir } = require('./wire');
const { projectRoot, isTunnel, requireThat: ok, digest, bounded, version } = require('./policy');

const prefix = 'tunnelcodex.binding.v1.';
function storageKey(root) {
  return prefix + digest(JSON.stringify([root.authority, root.path]));
}
function scope(pin) {
  return JSON.stringify([pin.authority, pin.dir, pin.host, pin.user, pin.arch]);
}
function validBinding(pin, root) {
  return (
    pin &&
    isTunnel(pin.authority) &&
    validDir(pin.dir) &&
    validIdentity(pin) &&
    pin.authority === root.authority &&
    pin.dir === root.path
  );
}
function pinFor(root, remote) {
  ok(
    isTunnel(root.authority) && remote && validIdentity(remote) && remote.dir === root.path,
    'Linux 主机、架构、执行器版本或项目路径不匹配。请核对连接并安装配套的执行器。',
  );
  const { host, user, arch, os, version, binary, sandbox, dir } = remote;
  return Object.freeze({
    authority: root.authority,
    dir,
    host,
    user,
    arch,
    os,
    version,
    binary,
    sandbox,
  });
}
function verifyPeer(root, pin, peer) {
  const current = pinFor(root, peer);
  ok(
    validBinding(pin, root) && scope(current) === scope(pin),
    'Linux 主机、用户或项目与已确认的配置不一致。已停止，请在“管理服务器”中重新核对。',
  );
  return current;
}
function detail(pin) {
  return [pin.authority.slice(7), pin.user + '@' + pin.host + ' · Linux ' + pin.arch, pin.dir].join(
    '\n',
  );
}
class Servers {
  constructor(ctx) {
    this.store = ctx.globalState;
  }
  current(root) {
    const item = this.store.get(storageKey(root));
    if (validBinding(item, root)) return pinFor(root, item);
  }
  all() {
    return this.store
      .keys()
      .filter((k) => k.startsWith(prefix))
      .flatMap((k) => {
        const item = this.store.get(k);
        if (!item) return [];
        const root = { authority: item.authority, path: item.dir };
        return validBinding(item, root) && storageKey(root) === k ? [pinFor(root, item)] : [];
      });
  }
  async save(root, peer) {
    const pin = pinFor(root, peer);
    await this.store.update(storageKey(root), pin);
    return pin;
  }
  async forget(pin) {
    const root = { authority: pin.authority, path: pin.dir };
    const actual = this.current(root);
    ok(actual && scope(actual) === scope(pin), '服务器配置已变化，请重新选择。');
    await this.store.update(storageKey(root), undefined);
  }
}
async function inspect(v, root, signal) {
  projectRoot(v, root);
  let peer;
  try {
    peer = await bounded(
      v.commands.executeCommand(command, { op: 'inspect' }),
      signal,
      30000,
      '远端执行器响应超时。请检查 Tunnel。',
    );
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (String(error?.message).includes(command)) {
      const missing = new Error(
        '未发现 TunnelCodex Executor。请安装到当前 Tunnel；若刚安装，请重载窗口再试。',
      );
      missing.code = 'MISSING_EXECUTOR';
      throw missing;
    }
    throw error;
  }
  signal.throwIfAborted();
  projectRoot(v, root);
  return pinFor(root, peer);
}
async function install(v, ctx, root, signal) {
  projectRoot(v, root);
  const bundle = path.join(ctx.extensionPath, 'bundle');
  const manifest = JSON.parse(await fs.readFile(path.join(bundle, 'executor.json'), 'utf8'));
  ok(
    manifest.version === version && manifest.id === 'tunnelcodex.tunnelcodex-executor',
    '安装包版本不一致。请重新安装 TunnelCodex。',
  );
  const tmp = await fs.mkdtemp('/private/tmp/tcx-install-');
  try {
    const to = path.join(tmp, 'TunnelCodex-Executor-' + version + '.vsix');
    await fs.copyFile(path.join(bundle, 'executor.payload'), to, fs.constants.COPYFILE_EXCL);
    await fs.chmod(to, 0o600);
    const hash = createHash('sha256');
    for await (const chunk of require('node:fs').createReadStream(to)) hash.update(chunk);
    ok(hash.digest('hex') === manifest.sha256, '远端安装包校验失败，已取消安装。');
    signal.throwIfAborted();
    projectRoot(v, root);
    await v.commands.executeCommand('workbench.extensions.installExtension', v.Uri.file(to), {
      donotSync: true,
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
module.exports = { Servers, pinFor, verifyPeer, scope, detail, inspect, install, storageKey };
