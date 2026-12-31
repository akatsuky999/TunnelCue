'use strict';
const { Agent } = require('./agent');
const { findCLI, choices } = require('./runtime');
const { projectRoot, bounded, requireThat } = require('./policy');
function isRemotePwd(x, cwd) {
  return (
    x.type === 'commandExecution' &&
    x.exitCode === 0 &&
    x.status === 'completed' &&
    x.cwd === cwd &&
    /\bpwd\b/.test(x.command) &&
    !!x.aggregatedOutput?.split(/\r?\n/).includes(cwd)
  );
}
async function exercise(v, log, auth, infer = true, observe = () => {}) {
  const root = projectRoot(v);
  const bin = await findCLI(v);
  let resolve, reject;
  const native = [];
  let last = '',
    reported;
  const next = () =>
    new Promise((r, j) => {
      resolve = r;
      reject = j;
    });
  const result = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  result.catch(() => {});
  const a = new Agent({
    v,
    bin,
    root,
    ...auth,
    fixture: true,
    progress: log,
    authorize: async (type) => type === 'read' || type === 'write',
    event: (kind, data) => {
      if (kind === 'message' && data.phase !== 'commentary') last = data.text;
      if (kind === 'usage') reported = data.modelContextWindow;
      if (kind === 'failed') reject(Error(data));
      if (kind === 'tool') {
        native.push(data);
        log(['native', data.type, data.status, data.exitCode ?? null]);
      }
      if (kind === 'done') resolve(data);
    },
  });
  try {
    observe(a);
    const info = await a.open();
    const { model } = choices(info);
    log([
      'runtime',
      process.platform,
      model,
      a.channel.info.host,
      a.channel.info.os,
      a.channel.info.arch,
    ]);
    if (!infer) return;
    const effort = a.models.find((m) => m.id === model)?.efforts.includes('low')
      ? 'low'
      : undefined;
    const p = a.profiles.get(a.thread);
    const proof = {
      host: info.host,
      model,
      version: p?.version,
      hash: p?.hash,
      remote: true,
      singleAgent: true,
      commands: 0,
      patch: false,
      window: reported,
    };
    {
      await a.ask(
        'Perform ONLY the following synthetic file integration test in the current working directory. Run exactly the shell command pwd and then exactly cat input.txt. Use the native apply_patch tool to create output.txt in this same directory containing the single line read from input.txt. Run exactly cat output.txt to confirm. No other commands, no extra flags, no directory changes, no network. Return only OK on success or ERROR on failure.',
        model,
        effort,
      );

      const end = await bounded(result, new AbortController().signal, 140000, '验收超时。');
      log(['turn', end.status]);
      requireThat(
        end.status === 'completed',
        '模型轮次失败。' + String(end.error?.message || '').slice(0, 180),
      );
      const commands = native.filter(
        (x) => x.type === 'commandExecution' && x.exitCode === 0 && x.status === 'completed',
      );
      const pwd = commands.some((x) => isRemotePwd(x, a.target.cwd));
      const patch = native.some((x) => x.type === 'fileChange' && x.status === 'completed');
      log(['native-proof', commands.length, pwd, patch]);
      requireThat(commands.length >= 2 && pwd && patch, '未取得完整的命令和补丁回执。');
      const check = await a.channel.rpc('verify');
      requireThat(
        check.matched &&
          check.host === info.host &&
          check.cwd === a.target.cwd &&
          a.channel.calls['process/start'] >= 2 &&
          a.channel.calls['fs/writeFile'] >= 1,
        '远端复核失败。',
      );
      log(['verified', check.host, check.user, check.matched, 'remote-only']);
      Object.assign(proof, { commands: commands.length, patch, window: reported });
    }
    if (auth.deep) {
      {
        log('验证官方上下文压缩');
        const finished = next();
        finished.catch(() => {});
        await a.compact();
        const compact = await bounded(
          finished,
          new AbortController().signal,
          95000,
          '压缩结果未确认。',
        );
        proof.compacted = compact.compactOk && compact.status === 'completed';
        requireThat(proof.compacted, '未确认官方压缩完成。');
        log(['stage', 'compacted', proof.compacted, reported]);
      }
      proof.window = reported;
      if (p.window)
        requireThat(
          reported > 0 && reported <= p.window && reported >= p.window * 0.9,
          '上下文窗口未获确认。',
        );
      if (p?.hash) {
        requireThat(a.profiles.get(a.thread)?.hash === p.hash, '规则摘要不一致。');
        auth.assertProfile?.(p, model);
        log('复核压缩后的规则');
        const answer = next();
        answer.catch(() => {});
        last = '';
        const priorTools = native.length;
        await a.ask(
          'Reply only OK. Do not use any tools, access files, or repeat the project instructions.',
          model,
          effort,
        );
        const report = await bounded(answer, new AbortController().signal, 95000, '规则复核超时。');
        proof.ruleAnswer =
          report.status === 'completed' && last.trim() === 'OK' && native.length === priorTools;
        log(['stage', 'rule-review', proof.ruleAnswer]);
        requireThat(proof.ruleAnswer, '压缩后未确认规则和对话响应。');
      }
    }
    return proof;
  } finally {
    log(['rpc', a.channel.calls]);
    a.close();
    if (a.channel.stopping) log(['cleanup', await a.channel.stopping]);
  }
}
module.exports = { exercise, isRemotePwd };
