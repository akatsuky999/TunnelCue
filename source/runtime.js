'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const run = require('node:util').promisify(require('node:child_process').execFile);
const { requireThat } = require('./policy');
function supportedWriter(version) {
  const match =
    typeof version === 'string' &&
    version.length <= 64 &&
    /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})(?:-(?:alpha|beta|rc)(?:\.\d{1,6}){1,3})?$/.exec(
      version,
    );
  return !!match && (+match[1] > 0 || +match[2] >= 179);
}

function supportsProtocol(requests, notifications, approvals) {
  function method(schema, name) {
    return schema?.oneOf?.find((entry) => {
      const tag = entry?.properties?.method;
      return tag?.const === name || (Array.isArray(tag?.enum) && tag.enum.includes(name));
    });
  }
  function fields(obj, names) {
    return names.every((key) => Object.hasOwn(obj?.properties || {}, key));
  }
  const required = {
    initialize: ['clientInfo', 'capabilities'],
    'environment/info': ['environmentId'],
    'environment/status': ['environmentId'],
    'model/list': ['modelProvider'],
    'thread/start': [
      'modelProvider',
      'allowProviderModelFallback',
      'environments',
      'ephemeral',
      'approvalPolicy',
      'sandbox',
      'developerInstructions',
    ],
    'thread/resume': [
      'threadId',
      'modelProvider',
      'runtimeWorkspaceRoots',
      'excludeTurns',
      'approvalPolicy',
      'sandbox',
      'developerInstructions',
    ],
    'thread/read': ['threadId', 'includeTurns'],
    'thread/settings/update': ['threadId', 'environments', 'approvalPolicy', 'sandboxPolicy'],
    'thread/compact/start': ['threadId'],
    'turn/start': ['threadId', 'input', 'environments', 'approvalPolicy', 'sandboxPolicy'],
    'turn/steer': ['threadId', 'input', 'expectedTurnId'],
    'turn/interrupt': ['threadId', 'turnId'],
  };
  for (const [name, keys] of Object.entries(required)) {
    const params = method(requests, name)?.properties?.params;
    const ref = params?.$ref;
    const definition = ref?.startsWith('#/definitions/')
      ? requests.definitions?.[ref.slice('#/definitions/'.length)]
      : params;
    if (!fields(definition, keys)) return false;
    if (keys.includes('environments')) {
      const item = definition.properties.environments?.items;
      const target = item?.$ref?.startsWith('#/definitions/')
        ? requests.definitions?.[item.$ref.slice('#/definitions/'.length)]
        : item;
      if (!fields(target, ['environmentId', 'cwd', 'runtimeWorkspaceRoots'])) return false;
    }
  }
  return (
    [
      'thread/settings/updated',
      'turn/started',
      'turn/completed',
      'item/started',
      'item/completed',
      'item/agentMessage/delta',
    ].every((x) => method(notifications, x)) &&
    ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].every((x) =>
      method(approvals, x),
    )
  );
}

const checked = new Map();
const probing = new Map();
function identity(bin) {
  const st = fs.statSync(bin, { bigint: true });
  requireThat(st.isFile() && fs.realpathSync(bin) === bin, '官方 Codex 路径已变化。');
  return [bin, st.dev, st.ino, st.size, st.ctimeNs].join(':');
}
function verifyCLI(bin) {
  const result = checked.get(bin);
  requireThat(result && result.id === identity(bin), '官方 Codex 已变化，请重新连接并核验。');
  return result;
}
async function inspectCLI(bin, id) {
  const dir = await fs.promises.mkdtemp('/private/tmp/tcx-caps-');
  let version,
    stage = '读取版本';
  try {
    const probe = async (args, timeout = 10000) => {
      const { stdout } = await run(bin, args, {
        cwd: dir,
        encoding: 'utf8',
        env: { HOME: dir, CODEX_HOME: dir, PATH: '/usr/bin:/bin' },
        timeout,
        maxBuffer: 1024 * 1024,
      });
      return stdout;
    };
    let banner;
    try {
      banner = await probe(['--version'], 20000);
    } catch (e) {
      if (!e.killed && e.code !== 'ETIMEDOUT') throw e;
      requireThat(identity(bin) === id, 'changed');
      banner = await probe(['--version'], 10000);
    }
    version = /^codex-cli (\S+)$/.exec(banner.trim())?.[1];
    requireThat(supportedWriter(version), 'version');
    let args = ['app-server', '--stdio'];
    if (version !== '0.179.0-alpha.5.1') {
      stage = '检测通信方式';
      const schema = path.join(dir, 'schema');
      try {
        const preferred = ['app-server', '--listen', 'stdio://'];
        await probe([...preferred, '--help']);
        args = preferred;
      } catch (e) {
        if (e.killed || e.code === 'ETIMEDOUT') throw e;
        await probe([...args, '--help']);
      }
      stage = '生成接口描述';
      await probe(['app-server', 'generate-json-schema', '--experimental', '--out', schema]);
      stage = '校验远端执行与会话恢复接口';
      const load = async (name) =>
        JSON.parse(await fs.promises.readFile(path.join(schema, name + '.json'), 'utf8'));
      const schemas = await Promise.all(
        ['ClientRequest', 'ServerNotification', 'ServerRequest'].map(load),
      );
      requireThat(supportsProtocol(...schemas), 'protocol');
    }
    stage = '核对程序文件';
    requireThat(identity(bin) === id, 'changed');
    const result = Object.freeze({ id, version, args: Object.freeze(args) });
    checked.set(bin, result);
    return result;
  } catch (e) {
    const label = supportedWriter(version) ? ' ' + version : '';
    const cause = e.killed || e.code === 'ETIMEDOUT' ? '超时' : '失败';
    throw Error(
      '官方 Codex' +
        label +
        ' ' +
        stage +
        cause +
        '。请在更新或系统检查结束后重新连接，历史已保留。',
    );
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}
async function prepareCLI(bin) {
  const id = identity(bin);
  if (checked.get(bin)?.id === id) return;
  if (!probing.has(id)) {
    probing.set(
      id,
      inspectCLI(bin, id).finally(() => probing.delete(id)),
    );
  }
  await probing.get(id);
  verifyCLI(bin);
}

async function findCLI(v) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const dir = path.join(os.homedir(), '.vscode', 'extensions');
  const installed = v?.extensions?.getExtension?.('openai.chatgpt');
  const local = installed?.extensionUri?.scheme === 'file' ? installed.extensionPath : null;
  const candidates = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((n) =>
      new RegExp('^openai[.]chatgpt-[0-9]+[.][0-9]+[.][0-9]+-darwin-' + arch + '$').test(n),
    )
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((n) => path.join(dir, n));
  if (local) candidates.unshift(local);
  let incompatible;
  for (const base of new Set(candidates)) {
    const bin = path.join(
      base,
      'bin',
      arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64',
      'codex',
    );
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'));
      if (
        meta.publisher !== 'openai' ||
        meta.name !== 'chatgpt' ||
        fs.realpathSync(bin) !== bin ||
        !fs.statSync(bin).isFile()
      )
        continue;
      fs.accessSync(bin, fs.constants.X_OK);
      try {
        await prepareCLI(bin);
      } catch (e) {
        incompatible ??= e;
        continue;
      }
      return bin;
    } catch {}
  }
  if (incompatible) throw incompatible;
  const missing = Error('请在 Mac 本地安装或更新官方 Codex 扩展（openai.chatgpt），然后重新检查。');
  missing.code = 'MISSING_CLI';
  throw missing;
}
function choices(info, saved) {
  const actual =
    info.models.find((x) => x.id === saved?.model) ||
    info.models.find((x) => x.id === info.model) ||
    info.models.find((x) => x.preferred) ||
    info.models[0];
  requireThat(actual, '没有可选模型。');
  const effort = [
    saved?.model === actual.id ? saved.effort : null,
    actual.id === info.model ? info.effort : null,
    actual.effort,
    ...actual.efforts,
  ].find((x) => actual.efforts.includes(x));
  return { model: actual.id, effort };
}
module.exports = { findCLI, choices, verifyCLI, supportedWriter, supportsProtocol };
