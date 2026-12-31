'use strict';
const { createHash } = require('node:crypto');
const { version } = require('./package.json');
const { validDir } = require('./wire');
const isTunnel = (a) => typeof a === 'string' && /^tunnel\+[a-z0-9][a-z0-9._-]{0,127}$/i.test(a);
const MAX_FILE = 2 * 1024 * 1024,
  PAGE_BYTES = 48 * 1024;
const digest = (data) => createHash('sha256').update(data).digest('hex');
function requireThat(ok, msg) {
  if (!ok) throw new Error(msg);
}
const control = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u;
const hidden =
  /^(node_modules|__pycache__|id_[^/]+|auth|authorized_keys|known_hosts|secrets?|credentials?|passwd|shadow|tokens?|kubeconfig|private_key|service[_-]?account|api[_-]?key|passwords?|access[_-]?token|netrc|keychain|oauth|[a-z0-9_-]+[_-](?:credentials?|secrets?|private[_-]?key|tokens?|password|api[_-]?key))(\.|$)|\.(pem|key|p12|pfx|jks|kdbx|keystore|env|der|crt)$/i;
function visible(p) {
  return (
    !!p &&
    Buffer.byteLength(p) <= 255 &&
    !p.startsWith('.') &&
    p.trim() === p &&
    !/[\\/]/.test(p) &&
    !control.test(p) &&
    !hidden.test(p)
  );
}
function parts(rel) {
  if (rel === undefined) return [];
  const names = rel.split('/');
  requireThat(
    names.length <= 24 && names.every(visible),
    '仅允许项目内的普通相对路径，跳过隐藏项和敏感文件。',
  );
  return names;
}
function workspaceRoot(v) {
  const ws = v.workspace,
    folders = ws.workspaceFolders;
  requireThat(
    process.platform === 'darwin' && ws.isTrusted && folders?.length === 1,
    '请用 Mac 桌面版打开单个可信项目。',
  );
  const root = folders[0].uri;
  requireThat(
    root.scheme === 'vscode-remote' &&
      isTunnel(root.authority) &&
      v.env?.remoteName === 'tunnel' &&
      !root.query &&
      !root.fragment,
    '请使用 VS Code Remote Tunnels 打开 Linux 项目。',
  );
  return root.path.endsWith('/') && root.path !== '/'
    ? root.with({ path: root.path.slice(0, -1) })
    : root;
}
function projectRoot(v, selected) {
  const root = workspaceRoot(v);
  requireThat(!selected || root.toString() === selected.toString(), '左侧工作区已经切换。');
  requireThat(
    validDir(root.path),
    '请直接打开远端项目的真实目录，不能使用根目录、系统设备目录或非规范路径。',
  );
  return root;
}
async function bounded(promise, signal, ms, reason) {
  let timer, abort;
  const fence = new Promise((_, reject) => {
    abort = () => reject(signal.reason || Error('操作已取消。'));
    timer = setTimeout(() => reject(Error(reason)), ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([promise, fence]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
module.exports = {
  version,
  isTunnel,
  hidden,
  MAX_FILE,
  PAGE_BYTES,
  digest,
  requireThat,
  visible,
  parts,
  workspaceRoot,
  projectRoot,
  bounded,
};
