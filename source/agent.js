'use strict';
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const { fileURLToPath } = require('node:url');
const { policy, settingsMatch, fullTurn } = require('./permission');
const { version, requireThat, bounded, projectRoot } = require('./policy');
const { Channel } = require('./channel');
const { API, PROVIDER, NAME } = require('./oauth');
const { instructions, profile } = require('./rules');
const rollout = require('./rollout');
const { verifyCLI } = require('./runtime');
function safeError(message) {
  const s = String(message);
  if (/(?:401|403|unauthorized|invalid_grant|expired token)/i.test(s))
    return '授权失效或套餐权限不足，已停止。请在设置中重新登录。';
  if (/(?:429|quota|usage.limit|rate.limit)/i.test(s))
    return '已达用量或速率上限。已暂停，请查看 ChatGPT 用量。';
  if (/(?:bearer|token|authorization|sk-|eyJ)/i.test(s)) return '授权请求未成功，详细信息已隐藏。';
  return s.slice(0, 300);
}
function localEnv(env) {
  const result = {};
  for (const [k, v] of Object.entries(env)) {
    if (
      /^(HOME|USER|LOGNAME|LANG|LC_ALL|LC_CTYPE|TZ|SHELL|TMPDIR|PATH|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|CURL_CA_BUNDLE)$/i.test(
        k,
      )
    )
      result[k] = v;
  }
  return result;
}
function request(target) {
  return {
    ephemeral: false,
    modelProvider: PROVIDER,
    allowProviderModelFallback: false,
    approvalPolicy: 'on-request',
    sandbox: 'workspace-write',
    environments: [target],
  };
}
function matchesTarget(a, target) {
  return (
    target?.environmentId === 'tunnelcodex' &&
    a?.length === 1 &&
    a[0].environmentId === target.environmentId &&
    a[0].cwd === target.cwd &&
    a[0].runtimeWorkspaceRoots?.length === 1 &&
    a[0].runtimeWorkspaceRoots[0] === target.cwd
  );
}
function verified(r, target) {
  const a = r?.thread?.environments;
  requireThat(
    target.environmentId === 'tunnelcodex' &&
      r?.modelProvider === PROVIDER &&
      r?.thread?.ephemeral === false &&
      r.thread.id &&
      !r.thread.parentThreadId &&
      !r.isolatedDynamicTools &&
      matchesTarget(a, target),
    '工作区执行环境不一致，已停止。',
  );
  return r.thread.id;
}
function init(rpc) {
  return rpc
    .rpc('initialize', {
      clientInfo: { name: NAME, title: 'TunnelCodex', version },
      capabilities: { experimentalApi: true },
    })
    .then(() => rpc.send({ method: 'initialized' }));
}
function inputFor(text, images) {
  return [
    { type: 'text', text, text_elements: [] },
    ...images.map((url) => ({ type: 'image', url })),
  ];
}
class Client {
  constructor({ bin, cwd, env }) {
    this.next = 0;
    this.pending = new Map();
    const child = (this.child = spawn(bin, verifyCLI(bin).args, { env, cwd, stdio: 'pipe' }));
    const died = () => this.fail(Error('本机官方 Codex 进程已退出。'));
    child.on('error', died);
    child.once('close', died);
    child.stderr.resume();
    child.stdin.on('error', died);
    child.stdout.on('error', died);
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.closed) return;
      try {
        if (this.hasCredential?.(line))
          return this.fail(Error('官方客户端返回可能含有凭据的数据，已停止。'));
        this.receive(JSON.parse(line));
      } catch {
        this.fail(Error('官方客户端通信失败。'));
      }
    });
  }
  receive({ id, result, error, method }) {
    if (method) {
      if (id != null) this.send({ id, error: { code: -32601, message: 'Unsupported request' } });
      return;
    }
    this.pending.get(id)?.(result, error ? Error(safeError(error.message)) : null);
    this.pending.delete(id);
  }
  fail() {
    this.close();
  }

  send(m) {
    if (!this.closed) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  }
  rpc(method, params, ms = 30000) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(Error('Codex 会话已停止。'));
      const id = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error(method + ' 超时。'));
      }, ms);
      this.pending.set(id, (res, e) => {
        clearTimeout(timer);
        if (e) reject(e);
        else resolve(res);
      });
      this.send({ id, method, params });
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.active) {
      clearTimeout(this.active.timer);
      this.active.abort();
      this.active = null;
    }
    for (const done of this.pending.values()) done(null, Error('进程已关闭。'));
    this.pending.clear();
    this.child.stdin.end();
    const timer = setTimeout(() => {
      if (this.child.exitCode === null && this.child.signalCode === null)
        this.child.kill('SIGTERM');
    }, 2000);
    timer.unref();
    this.child.once('close', () => clearTimeout(timer));
  }
}
function modelsFor(catalog, data) {
  return catalog.flatMap((x) => {
    const m = data.find((m) => !m.hidden && m.model === x.slug);
    if (!m) return [];
    const available = x.supported_reasoning_levels?.map?.((r) => r.effort ?? r);
    const efforts = m.supportedReasoningEfforts
      .map((r) => r.reasoningEffort)
      .filter((e) => e !== 'ultra' && (!available || available.includes(e)));
    if (!efforts.length) return [];
    return [
      {
        id: x.slug,
        label: x.display_name || m.displayName || x.slug,
        efforts,
        effort: efforts.includes(m.defaultReasoningEffort) ? m.defaultReasoningEffort : undefined,
        preferred: m.isDefault,
        images: m.inputModalities?.includes('image'),
      },
    ];
  });
}
function layout(dir, credential) {
  const home = dir + '/state',
    cwd = dir + '/host';
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
  fs.accessSync('/usr/bin/nc', fs.constants.X_OK);
  const quote = JSON.stringify;
  fs.writeFileSync(
    home + '/environments.toml',
    [
      'include_local = false',
      'default = "none"',
      '[[environments]]',
      'id = "tunnelcodex"',
      'program = ' + quote('/usr/bin/env'),
      'args = ' + quote(['-i', '/usr/bin/nc', '-U', dir + '/bridge.sock']),
      'initialize_timeout_sec = 110',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    home + '/config.toml',
    [
      'check_for_update_on_startup=false',
      'tools.update_plan.enabled=true',
      'web_search="disabled"',
      'model_provider=' + quote(PROVIDER),
      '[model_providers.' + PROVIDER + ']',
      'name="ChatGPT plan"',
      'base_url=' + quote(API),
      'wire_api="responses"',
      'env_key="ACCESS_TOKEN"',
      'requires_openai_auth=false',
      'supports_websockets=false',
      'request_max_retries=0',
      'stream_max_retries=0',
      '[analytics]',
      'enabled=false',
      '[agents]',
      'enabled=false',
      '[features]',
      'hooks=false',

      'multi_agent=false',
      'multi_agent_v2=false',
      'subagent_thread_environments=false',
      'shell_snapshot=false',
      'code_mode=false',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  return {
    cwd,
    env: { ...localEnv(process.env), HOME: dir, CODEX_HOME: home, ACCESS_TOKEN: credential.access },
  };
}
class Agent extends Client {
  constructor({
    bin,
    v,
    root,
    event,
    authorize,
    credential,
    catalog,
    resume,
    saved,
    prepareProfile,
    assertProfile,
    pin,
    fixture = false,
    progress = () => {},
  }) {
    requireThat(
      credential?.access && credential.expires > Date.now() && catalog?.length,
      '尚未确认套餐授权或模型目录。',
    );
    requireThat(
      !resume || (resume.grant === credential.grant && resume.root === root.toString()),
      '恢复账号或工作区不匹配。',
    );
    requireThat(
      !saved || (!resume && !fixture && saved.root === root.toString()),
      '目标项目与历史记录不匹配。',
    );
    const dir = resume?.dir || fs.mkdtempSync('/private/tmp/tcx1-');
    try {
      const options = layout(dir, credential);
      super({ bin, ...options });
      Object.assign(this, {
        bin,
        v,
        root,
        event,
        fixture,
        catalog,
        revision: credential.revision,
        grant: credential.grant,
        expires: credential.expires,
        resume,
        saved,
        progress,
        dir,
        cwd: options.cwd,
        authorize,
      });
      const protectedValues = [
        credential.access,
        ...[credential.grant, credential.revision].filter(
          (x) => typeof x === 'string' && x.length >= 12,
        ),
      ];
      this.hasCredential = (bytes) => protectedValues.some((x) => bytes.includes(x));
      this.credentialSpan = Math.max(...protectedValues.map((x) => x.length));
      this.lastCompleted = resume?.lastCompleted;
      this.prepareProfile = prepareProfile;
      this.assertProfile = assertProfile;
      this.profiles = new Map(resume?.profiles);
      this.permissions = new Map();
      this.channel = new Channel(v, root, dir, fixture, (e) => this.fail(e), authorize, pin);
      this.channel.isFull = () => fullTurn(this);
      this.child.once('close', async () => {
        await Promise.allSettled([...(this.captures || [])]);
        if (!this.retained) fs.rm(dir, { recursive: true, force: true }, () => {});
      });
      this.channel.guardLine = (line) =>
        !line.includes(credential.access) && !line.includes('ACCESS_TOKEN');
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async release() {
    requireThat(
      !this.active && !this.changing && !this.closed && this.thread,
      '执行期间不能切换授权。',
    );
    const saved = {
      dir: this.dir,
      root: this.root.toString(),
      grant: this.grant,
      host: this.channel.info.host,
      profiles: [...this.profiles],
      ids: [...this.permissions.keys()],
      thread: this.thread,
    };
    saved.lastCompleted = this.lastCompleted;
    this.retained = true;
    const ended = new Promise((resolve) => this.child.once('close', resolve));
    this.close();
    try {
      await bounded(
        Promise.all([ended, this.channel.stopping]),
        new AbortController().signal,
        10000,
        '旧执行连接未退出。',
      );
      return saved;
    } catch (e) {
      this.retained = false;
      fs.rmSync(this.dir, { recursive: true, force: true });
      throw e;
    }
  }
  async serverRequest(id, method, p) {
    const t = this.active;
    let accept = false;
    if (
      !['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)
    ) {
      this.send({
        id,
        error: { code: -32601, message: 'Request not enabled for the remote-only workspace' },
      });
      return;
    }
    if (
      !this.fixture &&
      this.active === t &&
      t?.id &&
      t.id === p.turnId &&
      this.thread === p.threadId &&
      !t.signal.aborted &&
      (!p.environmentId || p.environmentId === 'tunnelcodex')
    ) {
      const detail =
        p.command || this.changes?.get(p.itemId) || p.reason || p.grantRoot || '仅限本次操作';
      accept = await this.authorize(
        'escalate',
        detail + '\n' + (p.reason || ''),
        p.cwd || this.target.cwd,
      );
    }
    this.send({
      id,
      result: {
        decision:
          accept &&
          this.active === t &&
          !t.signal.aborted &&
          this.thread === p.threadId &&
          t.id === p.turnId
            ? 'accept'
            : 'decline',
      },
    });
  }
  receive(msg) {
    const { id, method, params: p } = msg;
    if (!method) return super.receive(msg);
    if (id != null) {
      this.serverRequest(id, method, p).catch(() =>
        this.send({ id, error: { code: -32603, message: 'Request was not authorized' } }),
      );
      return;
    }
    if (method === 'thread/settings/updated') {
      const expected =
        this.changing?.thread === p.threadId
          ? this.changing.mode
          : this.permissions.get(p.threadId);
      if (!expected) return;
      const running = this.active;
      if (
        running?.thread === p.threadId &&
        running.effort &&
        (running.effort !== p.threadSettings?.effort || running.model !== p.threadSettings?.model)
      )
        return this.fail(Error('官方回执的模型或强度不匹配，已停止。'));
      if (!settingsMatch(p.threadSettings, this.target, expected)) {
        return this.fail(Error('官方权限或远程环境回执不匹配，连接已关闭。'));
      }
      if (this.changing?.thread === p.threadId) this.changing.accept(p.threadSettings);
      return;
    }
    if (method === 'thread/environment/disconnected' && p.environmentId === 'tunnelcodex')
      return this.fail(Error('远端执行器已断开，未回落到 Mac。'));

    const t = this.active;
    if (!this.thread) return;
    if (
      (method === 'thread/started' && p?.thread?.parentThreadId === this.thread) ||
      (p?.threadId === this.thread &&
        ['subAgentActivity', 'collabAgentToolCall'].includes(p?.item?.type))
    )
      return this.fail(Error('单代理模式检测到意外协作请求，已停止连接。'));
    if (!t || p?.threadId !== this.thread) return;
    if (method === 'turn/started') {
      if (t.id && t.id !== p.turn.id) return;
      t.id = p.turn.id;
      t.started = true;
      if (t.signal.aborted) void this.interrupt();
    }
    if (!t.id || (p.turnId || p.turn?.id) !== t.id) return;
    if (
      t.idleTimeout &&
      !t.signal.aborted &&
      (method === 'item/started' ||
        method === 'item/completed' ||
        (method === 'turn/plan/updated' && Array.isArray(p.plan)) ||
        (typeof p.delta === 'string' &&
          p.delta.length > 0 &&
          [
            'item/agentMessage/delta',
            'item/plan/delta',
            'item/reasoning/summaryTextDelta',
            'item/commandExecution/outputDelta',
            'item/fileChange/outputDelta',
          ].includes(method)))
    )
      t.timer?.refresh();
    if (method === 'turn/completed') {
      this.changes?.clear();
      t.finished = true;
      this.active = null;
      clearTimeout(t.timer);
      t.abort();
      if (['completed', 'interrupted'].includes(p.turn.status)) {
        this.lastCompleted = {
          thread: this.thread,
          turn: t.id,
          model: t.model || this.lastCompleted?.model || this.profiles?.get(this.thread)?.model,
        };
      }
      const compactOk = !t.compact || !!(t.compactId && t.compacted);
      this.event('done', {
        compact: t.compact || undefined,
        compactOk,
        status: p.turn.status,
        error: p.turn.error ? { message: safeError(p.turn.error.message) } : null,
      });
    } else if (!t.signal.aborted) {
      if (method === 'turn/plan/updated')
        return this.event('plan', { plan: p.plan, explanation: p.explanation });
      if (method === 'item/plan/delta' && typeof p.delta === 'string')
        return this.event('proposal', { id: p.itemId, delta: p.delta });
      if (method === 'item/commandExecution/outputDelta') {
        if (typeof p.delta !== 'string' || !p.delta || !t.liveIds?.has(p.itemId)) return;
        const combined = t.liveIds.get(p.itemId) + p.delta;
        if (this.hasCredential?.(combined))
          return this.fail(Error('命令输出可能包含凭据，连接已停止。'));
        const suffix = this.credentialSpan ? combined.slice(-this.credentialSpan) : '';
        t.liveIds.set(
          p.itemId,
          combined.length > 65536 ? Buffer.from(suffix, 'utf16le').toString('utf16le') : suffix,
        );
        return this.event('output', { id: p.itemId, delta: p.delta });
      }
      if (method === 'item/started' && p.item?.type === 'commandExecution') {
        t.liveIds ??= new Map();
        if (t.liveIds.size < 16 && !t.liveIds.has(p.item.id)) t.liveIds.set(p.item.id, '');
      }
      if (method === 'item/completed') t.liveIds?.delete(p.item?.id);
      if (method === 'item/started' && p.item?.type === 'fileChange') {
        this.changes ??= new Map();
        this.changes.set(p.item.id, JSON.stringify(p.item.changes));
      }
      if (method === 'item/completed') this.changes?.delete(p.item?.id);
      if (
        method === 'item/completed' &&
        ['commandExecution', 'fileChange', 'plan'].includes(p.item?.type)
      )
        this.event('tool', p.item);
      if (method === 'item/started' && p.item?.type === 'agentMessage') this.event('phase', p.item);
      if (method === 'item/started' && p.item?.type === 'contextCompaction') {
        t.compactId = p.item.id;
        this.event('compacting', {});
      }
      if (
        method === 'item/completed' &&
        p.item?.type === 'contextCompaction' &&
        t.compactId === p.item.id
      )
        t.compacted = true;
      if (method === 'item/started' && ['commandExecution', 'fileChange'].includes(p.item?.type)) {
        this.event('working', { type: p.item.type, id: p.item.id, command: p.item.command });
        if (
          p.item.type === 'commandExecution' &&
          typeof p.item.aggregatedOutput === 'string' &&
          p.item.aggregatedOutput
        )
          this.event('output', { id: p.item.id, delta: p.item.aggregatedOutput });
      }
      if (method === 'item/reasoning/summaryTextDelta') this.event('summary', p);
      if (
        method === 'item/completed' &&
        p.item?.type === 'reasoning' &&
        Array.isArray(p.item.summary)
      )
        p.item.summary.forEach((text, summaryIndex) =>
          this.event('summary', { itemId: p.item.id, summaryIndex, text }),
        );
      if (method === 'thread/tokenUsage/updated') this.event('usage', p.tokenUsage);
      if (method === 'item/agentMessage/delta') this.event('delta', p);
      if (method === 'item/completed' && p.item?.type === 'agentMessage')
        this.event('message', p.item);
      if (method === 'error' && p.willRetry) this.event('retry');
    }
  }
  async open() {
    await init(this);
    this.progress('Mac 官方 app-server 已初始化');
    const { data } = await this.rpc('model/list', {
      modelProvider: PROVIDER,
      includeHidden: false,
      limit: 100,
    });
    this.models = modelsFor(this.catalog, data);
    requireThat(this.models.length, '未找到模型。');
    this.progress('模型目录 ' + this.models.length);
    const info = await this.channel.connect();
    this.progress('远端执行器 ' + info.host + ' ' + info.version);
    this.target = {
      environmentId: 'tunnelcodex',
      cwd: info.cwd,
      runtimeWorkspaceRoots: [info.cwd],
    };
    const probe = await this.rpc('environment/info', { environmentId: 'tunnelcodex' }, 115000);
    requireThat(probe.cwd && fileURLToPath(probe.cwd) === info.cwd, '执行器工作目录不匹配。');
    const local = await this.rpc('environment/status', { environmentId: 'local' });
    requireThat(local.status === 'unknown', '检测到本地执行环境，已拒绝。');
    this.progress('local 禁用 · 远端 ' + probe.shell.name);
    let r;
    if (this.saved) {
      const saved = this.saved;
      requireThat(
        info.host === saved.host &&
          info.user === saved.user &&
          info.cwd === saved.cwd &&
          info.cwd === this.root.path,
        '历史会话的节点、账号或远端目录已变更。',
      );
      requireThat(
        this.models.some((m) => m.id === saved.model),
        '原会话模型已不可用，请在新会话选择模型。',
      );
      const current = this.prepareProfile(this.models, { model: saved.model });
      requireThat(
        current.model === saved.model && current.hash === saved.rulesHash,
        '规则或模型已变更，无法直接恢复。',
      );
      const restored = profile(current, saved.model, saved.window);
      this.profiles.set(saved.thread, restored);
      const expected = await rollout.restore(
        path.join(this.dir, 'state'),
        saved,
        this.hasCredential,
      );
      r = await this.startThread(saved.thread, { model: saved.model });
      requireThat(
        r.model === saved.model && this.rolloutPath === expected,
        '未恢复到原始模型及官方会话。',
      );
      this.lastCompleted = { thread: saved.thread, turn: saved.turn, model: saved.model };
      this.saved = undefined;
    } else if (this.resume) {
      requireThat(info.host === this.resume.host, '节点变更，拒绝恢复。');
      for (const id of [
        ...this.resume.ids.filter((x) => x !== this.resume.thread),
        this.resume.thread,
      ]) {
        r = await this.startThread(id);
      }
      this.resume = null;
    } else r = await this.startThread();
    return { models: this.models, model: r.model, effort: r.reasoningEffort, host: info.host };
  }
  measureRollout() {
    if (this.closed || this.fixture || !this.thread) return;
    return rollout.measure(path.join(this.dir, 'state'), this.rolloutPath, this.thread);
  }
  snapshot() {
    const result = this.captureSnapshot();
    (this.captures ??= new Set()).add(result);
    const done = () => this.captures.delete(result);
    result.then(done, done);
    return result;
  }
  async captureSnapshot() {
    const { thread, turn, model } = this.lastCompleted || {};
    if (!turn) return null;
    const info = this.channel.info,
      p = this.profiles.get(thread);
    requireThat(
      !this.fixture &&
        p &&
        thread === this.thread &&
        info?.cwd === this.root.path &&
        info.os === 'linux' &&
        this.target.environmentId === 'tunnelcodex',
      '无法保存非当前工作区的官方会话。',
    );
    const file =
      this.rolloutPath ||
      (await this.rpc('thread/read', { threadId: thread, includeTurns: false })).thread?.path;
    const native = await rollout.capture({
      home: path.join(this.dir, 'state'),
      file,
      thread,
      turn,
      hasCredential: this.hasCredential,
    });
    return {
      ...native,
      root: this.root.toString(),
      cwd: info.cwd,
      user: info.user,
      host: info.host,
      model,
      window: p.window,
      rulesHash: p.hash,
    };
  }
  async ready() {
    requireThat(!this.channel.closed && this.target, '远端已断开。');
    const state = await this.rpc('environment/status', { environmentId: 'tunnelcodex' }, 95000);
    requireThat(state.status === 'ready', '远端执行器不可用。');
  }
  async startThread(resumeId, selected) {
    requireThat(!this.active && !this.closed, '当前对话仍在运行。');
    await this.ready();
    requireThat(!this.changing, '权限正在切换。');
    const prof = resumeId
      ? this.profiles?.get(resumeId)
      : this.prepareProfile?.(this.models, selected);
    if (this.prepareProfile) requireThat(prof, '项目规则未就绪。');
    const model = prof?.model || (this.models.find((x) => x.preferred) || this.models[0]).id;
    const r = resumeId
      ? await this.rpc(
          'thread/resume',
          {
            threadId: resumeId,
            ...(this.cwd ? { cwd: this.cwd, runtimeWorkspaceRoots: [this.cwd] } : {}),
            ...(selected?.model ? { model: selected.model } : {}),
            excludeTurns: true,
            ...instructions(prof),
            modelProvider: PROVIDER,
            approvalPolicy: 'on-request',
            sandbox: 'workspace-write',
          },
          120000,
        )
      : await this.rpc(
          'thread/start',
          { ...request(this.target), model, ...instructions(prof) },
          290000,
        );
    try {
      if (resumeId) {
        requireThat(
          r.thread?.id === resumeId &&
            r.modelProvider === PROVIDER &&
            (!r.thread.environments?.length || matchesTarget(r.thread.environments, this.target)),
          '恢复环境不匹配。',
        );
        if (!r.thread.environments?.length) {
          await this.bindResumedEnvironment(resumeId);
          r.thread = (
            await this.rpc('thread/read', { threadId: resumeId, includeTurns: false })
          ).thread;
        }
      }
      this.thread = verified(r, this.target);
      this.rolloutPath = r.thread.path;
      requireThat(
        this.models.some((m) => m.id === r.model),
        '会话模型不在本次授权目录中。',
      );
      requireThat(
        r.approvalPolicy === 'on-request' &&
          r.sandbox?.type === 'workspaceWrite' &&
          !r.sandbox.networkAccess,
        '默认权限验证未通过。',
      );
      if (prof) {
        requireThat(!resumeId ? r.model === prof.model : true, '新建会话模型与设置不匹配。');
        this.profiles.set(this.thread, prof);
      }
      this.permissions.set(this.thread, 'ask');
    } catch (e) {
      this.fail(e);
      throw e;
    }
    this.progress(
      '已绑定唯一执行端 ' + this.target.cwd + ' · 指令源 ' + (r.instructionSources?.length || 0),
    );
    return r;
  }

  async bindResumedEnvironment(thread) {
    const signal = this.channel?.life?.signal;
    let accept;
    const receipt = new Promise((resolve) => {
      accept = resolve;
    });
    this.changing = { thread, mode: 'ask', accept };
    try {
      await this.rpc('thread/settings/update', {
        threadId: thread,
        environments: [this.target],
        ...policy('ask'),
      });
      if (signal) {
        const settings = await bounded(receipt, signal, 12000, '未确认恢复后的远程权限。');
        requireThat(settingsMatch(settings, this.target, 'ask'), '恢复后权限不匹配。');
      }
    } finally {
      this.changing = null;
    }
  }
  async ensureTarget() {
    projectRoot(this.v, this.root);
    const [, local] = await Promise.all([
      this.ready(),
      this.rpc('environment/status', { environmentId: 'local' }),
    ]);
    requireThat(
      !this.closed &&
        !this.channel.closed &&
        local.status === 'unknown' &&
        this.channel.info.cwd === this.target.cwd &&
        this.target.environmentId === 'tunnelcodex' &&
        this.channel.info.os === 'linux',
      '没有确认唯一远程环境。',
    );
    projectRoot(this.v, this.root);
  }
  async setPermission(mode) {
    const thread = this.thread;
    const options = policy(mode);
    requireThat(
      thread && !this.closed && !this.active && !this.changing && this.permissions.has(thread),
      '尚未就绪或会话忙。',
    );
    if (this.permissions.get(thread) === mode) return;
    let accept;
    const receipt = new Promise((resolve) => {
      accept = resolve;
    });
    this.changing = { thread, mode, accept };
    try {
      await this.ensureTarget();
      requireThat(this.thread === thread && !this.active, '会话已切换。');
      await this.rpc(
        'thread/settings/update',
        { threadId: thread, environments: [this.target], ...options },
        15000,
      );
      const settings = await bounded(
        receipt,
        this.channel.life.signal,
        10000,
        '未收到官方权限回执。',
      );
      requireThat(
        this.thread === thread && !this.closed && settingsMatch(settings, this.target, mode),
        '权限回执已过期。',
      );
      this.permissions.set(thread, mode);
      return settings;
    } catch (e) {
      this.fail(e);
      throw e;
    } finally {
      this.changing = null;
    }
  }
  async steer(text, images = []) {
    const t = this.active;
    requireThat(t?.id && !t.signal.aborted, '当前轮次暂时无法追加，请稍后重试或排队。');
    requireThat(!t.compact, '正在压缩。');
    this.assertProfile?.(this.profiles.get(this.thread));
    const reply = await this.rpc('turn/steer', {
      threadId: this.thread,
      expectedTurnId: t.id,
      input: inputFor(text, images),
    });
    requireThat(reply.turnId === t.id, '追加响应的轮次不匹配。');
  }
  async ask(text, model, effort, images = [], mode = 'ask', guard = () => {}, idleTimeout = false) {
    requireThat(this.expires > Date.now() + 2000, '授权到期，未启动任务。');
    requireThat(!this.active && this.thread && !this.closed, '会话尚未就绪。');
    requireThat(
      effort !== 'ultra' &&
        this.models.some((m) => m.id === model && (!effort || m.efforts.includes(effort))),
      '模型或推理强度不支持。',
    );
    const thread = this.thread;
    requireThat(!this.changing && this.permissions.get(thread) === mode, '尚未确认当前对话权限。');
    await this.ensureTarget();
    requireThat(
      !this.changing &&
        !this.active &&
        !this.closed &&
        thread === this.thread &&
        this.permissions.get(thread) === mode,
      '会话或权限已发生变化。',
    );
    this.assertProfile?.(this.profiles.get(thread), model);
    requireThat(this.expires > Date.now() + 2000, '授权到期，未启动任务。');
    guard();
    const t = (this.active = new AbortController());
    t.thread = thread;
    t.full = mode === 'full';
    t.effort = effort;
    t.model = model;
    if (!['max', 'persistent'].includes(effort)) {
      t.idleTimeout = idleTimeout === true;
      t.timer = setTimeout(() => {
        if (this.active !== t) return;
        this.fail(
          Error(
            t.idleTimeout
              ? '本轮连续 15 分钟没有新进展，连接已停止。'
              : '本轮超过 15 分钟，连接已停止。',
          ),
        );
      }, 900000);
    }
    try {
      const r = await this.rpc('turn/start', {
        threadId: this.thread,
        environments: [this.target],
        ...policy(mode),
        input: inputFor(text, images),
        model,
        ...(effort ? { effort } : {}),
      });
      if (this.active !== t) return;
      requireThat(r?.turn?.id && (!t.id || t.id === r.turn.id), '轮次回执不一致。');
      t.id = r.turn.id;
    } catch (e) {
      if (t.finished || (this.active && this.active !== t)) return;
      if (this.active === t) this.fail(e);
      throw e;
    }
  }
  async compact() {
    const thread = this.thread;
    requireThat(
      !this.active && !this.changing && thread && this.expires > Date.now() + 2000,
      '当前无法压缩。',
    );
    await this.ensureTarget();
    requireThat(
      this.thread === thread && !this.active && !this.changing && !this.closed,
      '对话已切换。',
    );
    this.assertProfile?.(this.profiles.get(thread));
    const t = (this.active = new AbortController());
    Object.assign(t, { thread, compact: true, full: false });
    t.timer = setTimeout(() => this.fail(Error('压缩状态未知，不会重试。')), 180000);
    try {
      await this.rpc('thread/compact/start', { threadId: thread }, 30000);
    } catch (e) {
      if (this.active === t) {
        clearTimeout(t.timer);
        t.abort();
        this.active = null;
        throw e;
      }
    }
  }
  async interrupt() {
    const t = this.active;
    if (!t) return;
    if (!t.signal.aborted) {
      t.abort(Error('已停止生成。'));
      clearTimeout(t.timer);
      t.timer = setTimeout(() => {
        if (this.active === t) this.fail(Error('停止超时，已断开本会话。'));
      }, 12000);
    }
    if (!t.started || !t.id || t.stopping) return;
    t.stopping = true;
    for (
      let attempt = 0;
      this.active === t && this.thread === t.thread && !this.closed;
      attempt++
    ) {
      try {
        await this.rpc('turn/interrupt', { threadId: t.thread, turnId: t.id }, 10000);
        return;
      } catch (e) {
        if (this.active !== t) return;
        if (attempt >= 8 || !/no active turn to interrupt/i.test(e.message)) return this.fail(e);
        await new Promise((resolve) => setTimeout(resolve, Math.min(600, 100 * (attempt + 1))));
      }
    }
  }
  fail(e) {
    if (!this.closed) {
      this.close();
      this.event('failed', e?.message || '执行端已断开。');
    }
  }
  close() {
    if (this.closed) return;
    this.permissions?.clear();
    this.channel?.close();

    super.close();
  }
}
module.exports = { Agent, modelsFor, layout, request, verified, localEnv };
