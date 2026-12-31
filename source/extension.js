'use strict';
const v = require('vscode');
const { window: w, workspace: ws, commands: cmd } = v;
const { randomUUID } = require('node:crypto');
const { projectRoot, requireThat, bounded, version } = require('./policy');
const { findCLI, choices } = require('./runtime');
const { makeFiles } = require('./files');
const { exercise } = require('./diagnostic');
const { Agent } = require('./agent');
const { Setup } = require('./setup');
const { scope: bindingScope } = require('./servers');
let setup,
  contextId = randomUUID();
const { html } = require('./view');
const { reference, describe, withReferences, validateDraft } = require('./context');
const E = require('./efforts');
let extras = E.visibility();
const Timeline = require('./timeline');
const { ViewFeed } = require('./delivery');
const feed = new ViewFeed();
let compactState = false,
  bindingVersion = 0;
const { resizeThread } = require('./resize');
const { Vault, profile, publicInfo, windows, validWindow } = require('./rules');
let vault,
  initVault,
  initAccount,
  ruleInfo = { version: 0 },
  sequence = 0;
const contextValue = (model) => {
  const size = ctx.globalState.get('context:' + model);
  return validWindow(model, size) ? size : 0;
};
function currentRules() {
  setup.requirePin();
  requireThat(vault, '项目规则尚未就绪。');
  const x = vault.current();
  ruleInfo = publicInfo(x);
  return x;
}
function stale(s) {
  return (
    s && s.ruleVersion && (s.ruleVersion !== ruleInfo.version || s.rulesHash !== ruleInfo.hash)
  );
}
function assertProfile(p, model) {
  const cur = currentRules();
  requireThat(
    p && p.version === cur.version && p.hash === cur.hash,
    '规则版本变化，请使用新会话。',
  );
  requireThat(!p.window || !model || model === p.model, '上下文窗口与模型不匹配，请新建对话。');
}
function agentConfig() {
  return {
    pin: setup.requirePin(),
    prepareProfile(models, chosen) {
      const model = choices(
        { models, model: models.find((m) => m.preferred)?.id },
        chosen || recall('selection'),
      ).model;
      return profile(currentRules(), model, contextValue(model));
    },
    assertProfile,
  };
}
const threads = new Map();
const C = require('./conversations');
const Recovery = require('./recovery');
const Live = require('./live');
const { setTimeout: pause } = require('node:timers/promises');
const allBusy = () => [...threads.values()].some((t) => t.delivery || C.busy(t));
let library,
  historyRoot,
  historyLoad,
  historyError = '',
  lastModels,
  epoch = 0;
const bound = (s) => !!s && threads.get(s.id) === s && !s.removed;
const remembered = (s) => {
  if (s?.resizing) {
    s.resizeDirty = true;
    return;
  }
  if (!s?.store || s.lazy) return;
  const failed = s.saveFailed,
    pending = s.store.remember(s);
  pending.then(
    (ok) => {
      if (!bound(s)) return;
      if (failed || !ok || (session === s && s.lastWriting)) schedule();
      if (s !== session) trimShelf();
    },
    () => {},
  );
  return pending;
};
function holdQueue(s) {
  if (s.queue.length) (s.held ??= []).push(...s.queue.splice(0));
  s.resumeQueue = false;
}
const clock = () => performance.now();
function finishTiming(s) {
  const m = s.metrics;
  if (!m || m.totalMs != null) return;
  const now = clock();
  if (m.toolStart != null) {
    m.toolMs += now - m.toolStart;
    delete m.toolStart;
  }
  m.totalMs = now - m.start;
}
function timings(m) {
  if (m?.sent == null) return;
  const ms = (n) => (n == null ? undefined : Math.max(0, Math.round(n)));
  return {
    prepMs: ms(m.sent - m.start),
    firstTextMs: ms(m.firstTextMs),
    toolMs: ms(m.toolMs + (m.toolStart == null ? 0 : clock() - m.toolStart)),
    totalMs: ms(m.totalMs),
  };
}
const preferredPermission = () => 'ask';
const offlinePhase = (s) => s && ['history', 'draft', 'error'].includes(s.phase);

async function applyServerPermission(s, client, mode, signal) {
  check(s, signal);
  const thread = s.thread;
  requireThat(client === s.agent && thread && client.thread === thread, '远端线程已变化。');
  await client.setPermission(mode);
  check(s, signal);
  requireThat(
    client === s.agent &&
      client.thread === thread &&
      s.thread === thread &&
      client.permissions.get(thread) === mode,
    '未能核实远端权限。',
  );
  s.permission = mode;
}
const ending = new Set();
function finishLater(job) {
  ending.add(job);
  job.finally(() => ending.delete(job)).catch(() => {});
}
function beginHistory() {
  if (!enabled || !selected || !account.historyIdentity) return;
  const root = selected;
  const scope = JSON.stringify([
    'tunnelcodex-v1',
    ...account.historyIdentity,
    root.authority,
    bindingScope(setup.requirePin()),
    root.path,
  ]);
  if (historyRoot === scope && (library || historyLoad)) return historyLoad;
  if (historyRoot && historyRoot !== scope) stop();
  const generation = epoch;
  historyRoot = scope;
  let warning = '';
  const lib = new C.Library(ctx, scope, (msg, owner) => {
    if (epoch !== generation || historyRoot !== scope) return;
    if (!owner) {
      warning = msg;
      historyError = msg;
    } else if (bound(owner) && (owner !== session || !view?.visible)) {
      owner.unread = true;
      if (!owner.saveNoticeAt || Date.now() - owner.saveNoticeAt > 60000) {
        owner.saveNoticeAt = Date.now();
        noticeFor(owner, '保存待处理，请核对恢复点');
      }
    }
    schedule();
  });
  historyLoad = (async () => {
    try {
      await Promise.allSettled([...ending]);
      const list = await lib.shelf(root);
      if (epoch !== generation || scope !== historyRoot) return;
      if (!session) {
        const recent = list.filter((t) => !t.archived).sort((a, b) => b.lastOpened - a.lastOpened);
        for (const t of recent) {
          try {
            const current = await lib.open(t);
            list[list.indexOf(t)] = current;
            break;
          } catch {
            warning = '最近的对话无法读取，已保留原文件。请核对本机存储或其他窗口的更改。';
          }
        }
      }
      if (epoch !== generation || scope !== historyRoot) return;
      const collision = list.some((t) => threads.has(t.id));
      requireThat(!collision, '历史标识冲突，当前窗口的内容已保留，未覆盖磁盘。');
      library = lib;
      historyError = warning;
      for (const t of list)
        if (Number.isSafeInteger(t.lastOpened) && t.lastOpened < Date.now() + 60000)
          lastOpen = Math.max(lastOpen, t.lastOpened);
      for (const s of list) {
        s.store = lib;
        s.written = true;
        threads.set(s.id, s);
      }
      const pending = [];
      for (const s of threads.values())
        if (!s.store) {
          s.store = lib;
          pending.push(remembered(s));
        }
      if (pending.length) await Promise.all(pending);
      if (epoch !== generation || scope !== historyRoot) return;
      if (!session) {
        session = list
          .filter((s) => !s.archived && !s.lazy)
          .sort((a, b) => (b.lastOpened || b.updated) - (a.lastOpened || a.updated))[0];
        if (!session) createDraft();
        else session.unread = false;
      }
    } catch (e) {
      if (epoch === generation) historyError = '无法加载历史，暂时仅在内存中工作。' + note(e);
    } finally {
      if (epoch === generation) {
        historyLoad = null;
        render();
      }
    }
  })();
  return historyLoad;
}
let selection = 0,
  lastOpen = 0;
function opened() {
  lastOpen = Math.max(lastOpen + 1, Date.now());
  return lastOpen;
}
function trimShelf() {
  const cold = [...threads.values()]
    .filter(
      (t) =>
        t !== session &&
        !t.lazy &&
        t.store === library &&
        !!t.store &&
        t.written &&
        !t.agent &&
        !C.busy(t) &&
        !t.parking &&
        !t.saving &&
        !t.writing &&
        !t.saveDraft &&
        !t.partial &&
        !t.saveFailed &&
        !t.delivery &&
        !t.held?.length &&
        !t.queue.length &&
        !t.refs.length &&
        !t.loading &&
        !t.recovering &&
        !t.resizing &&
        ['draft', 'history'].includes(t.phase),
    )
    .sort((a, b) => b.lastOpened - a.lastOpened);
  for (const t of cold.slice(2)) {
    const card = { ...C.describe(t), lastOpened: t.lastOpened };
    threads.set(t.id, library.stub(t.root, card));
    disposeThread(t);
  }
}
async function materialize(t) {
  if (!t.lazy) return t;
  if (t.loading) return t.loading;
  const lib = t.store,
    generation = epoch;
  const promise = lib.open(t).then((full) => {
    requireThat(generation === epoch && lib === library && bound(t), '工作区已改变，取消读取。');
    projectRoot(v, t.root);
    threads.set(t.id, full);
    return full;
  });
  t.loading = promise;
  try {
    return await promise;
  } finally {
    t.loading = null;
  }
}
function createDraft(choice) {
  selection++;
  const root = projectRoot(v);
  Live.stopWatching(session);
  const s = C.fresh(root, session?.models?.length ? session : lastModels);
  if (choice) Object.assign(s, choice);
  s.window = contextValue(s.model);
  s.lastOpened = opened();
  s.store = library;
  s.refs = initialRefs;
  initialRefs = [];
  threads.set(s.id, s);
  selected = root;
  session = s;
  trimShelf();
  render();
  return s;
}
function noticeFor(s, reason) {
  if (session === s && view?.visible) return;
  s.unread = true;
  if (w.showInformationMessage) {
    const see = '查看对话';
    void Promise.resolve(
      w.showInformationMessage(
        'TunnelCodex · ' + (s.title || '后台对话').slice(0, 40) + ' · ' + reason,
        see,
      ),
    )
      .then(async (x) => {
        if (x === see && bound(s)) {
          await switchThread(s.id);
          await cmd.executeCommand(namespace + '.chat.focus');
        }
      })
      .catch(() => {});
  }
}
function persistProgress(s) {
  if (!s.store || s.partial) return;
  s.partial = setTimeout(() => {
    s.partial = null;
    if (bound(s) && s.phase === 'running') remembered(s);
  }, 2400);
  s.partial.unref?.();
}
function checkpoint(s, retry = false) {
  clearTimeout(s.partial);
  s.partial = null;
  s.updated = Date.now();
  const job = C.checkpoint(
    s,
    (msg) => {
      if (bound(s)) {
        s.captureError = msg;
        schedule();
      }
    },
    retry,
  );
  job.then(
    () => {
      if (bound(s)) {
        schedule(40);
        if (s !== session) trimShelf();
      }
    },
    () => {
      if (bound(s)) schedule();
    },
  );
  return job;
}
function finishCheckpoint(s, complete) {
  if (complete) return checkpoint(s);
  clearTimeout(s.partial);
  s.partial = null;
  s.interrupted = true;
  remembered(s);
}
function disposeThread(s) {
  Live.stopWatching(s);
  clearTimeout(s.partial);
  clearTimeout(s.saveDraft);
  s.approval?.resolve(false);
  const agent = s.agent;
  s.agent = null;
  s.life.abort(Error('会话已断开。'));
  if (s.saving) finishLater(s.saving.finally(() => agent?.close()));
  else agent?.close();
}

const namespace = 'tunnelCodex';
const { Account } = require('./account');
const { catalog } = require('./oauth');
let account,
  signing,
  testing,
  proof,
  validationEvents = [],
  validation = 'idle';
async function login(fresh = false) {
  setup.requirePin();
  requireThat(
    !signing &&
      !checking &&
      ![...threads.values()].some((t) => t.phase === 'running' || t.applying),
    '当前操作还未完成。',
  );
  signing = new AbortController();
  render();
  try {
    const accepted = await account.login(signing.signal, fresh);
    signing.signal.throwIfAborted();
    await account.sync();
    await beginHistory();
    return accepted;
  } finally {
    signing = null;
    render();
  }
}
async function logout() {
  requireThat(process.platform === 'darwin', '请从 Mac 端退出。');
  requireThat(!signing && !checking && !allBusy(), '请先结束当前操作。');
  const ok = '退出本插件';
  if (
    (await w.showWarningMessage(
      '退出 TunnelCodex 授权并关闭连接？加密历史会保留。',
      { modal: true },
      ok,
    )) !== ok
  )
    return;
  if (allBusy()) return;
  await stop();
  await account.logout();
}
async function grant() {
  setup.requirePin();
  await account.sync();
  if (account.state === 'offline' && (await login()) === false)
    throw Error('用量尚未核对，未发送推理请求。');
  if (account.state !== 'confirmed' && !(await account.confirm()))
    throw Error('尚未核对点数限制。未发送推理请求。');
  await beginHistory();
  const credential = await account.access();
  return { credential, catalog: await catalog(credential.access) };
}

let initialRefs = [],
  renderedView;
const files = makeFiles(v);
const { follow } = require('./links');
let loadingImages = 0;

let ctx,
  view,
  session,
  selected,
  timer,
  streamTimer,
  enabled = false;
const remember = (k, x) => ctx.workspaceState.update('tunnelCodex.' + k, x);
const recall = (k) => ctx.workspaceState.get('tunnelCodex.' + k);
const note = (e) => String(e.message || e).slice(0, 600);
function chatFonts() {
  const config = ws.getConfiguration?.('chat');
  const size = (name) => {
    const value = config?.get?.(name);
    return Number.isFinite(value) && value >= 6 && value <= 100 ? value : undefined;
  };
  return { chat: size('fontSize'), code: size('editor.fontSize') };
}
function state() {
  const s = session;
  const reason = resizeReason(s);
  if (s) s.lastWriting = !!s.writing;
  const restore = Recovery.status(s, C.busy(s) || checking);
  if (restore) {
    restore.warning = Recovery.warning(restore);
    restore.canResume &&= !stale(s);
  }
  return {
    type: 'state',
    bindingVersion,
    setup: setup?.state(),
    contextId,
    fonts: chatFonts(),
    seq: ++sequence,
    plan: account?.state,
    signing: !!signing,
    historyError,
    recovery: restore,
    canRetryHistory: !!historyError && !!account.historyIdentity,
    historyLoading: !!historyLoad,
    draft: s?.draft || '',
    id: s?.id,
    project: (s?.root || selected)?.path,
    enabled,
    phase: s?.phase || 'offline',
    sleeping: !!s?.sleeping,
    host: s?.host,
    models: E.menuModels(s?.models || [], extras),
    extras,
    persistent: !!s?.persistent,
    model: s?.model,
    effort: s?.effort,
    ...(s ? Timeline.page(s) : { items: [] }),
    waiting: !!s?.waiting,
    rules: ruleInfo,
    stale: !!stale(s),
    threadVersion: s?.ruleVersion,
    window: s?.window || 0,
    nextWindow: contextValue(s?.model),
    sizes: windows(s?.model),
    canResize: !reason,
    resizeReason: reason,
    resizing: !!s?.resizing,
    compacting: !!s?.compacting,
    density: recall('density') || 'standard',
    permission: offlinePhase(s) ? preferredPermission(s) : s?.permission || 'ask',
    workspace: enabled ? ws.workspaceFolders?.[0]?.uri.path : undefined,
    preferences: preferences(),
    title: s?.title,
    threads: Array.from(threads.values(), C.describe).sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
    ),
    refs: (s?.refs || initialRefs).map(describe),
    queue: [
      ...(s?.dispatching && !s.dispatching.removed ? [s.dispatching] : []),
      ...(s?.queue || []),
    ].map(({ id, text }) => ({ id, text })),
    staging: !!s?.delivery,
    held: (s?.held || []).map(({ id, text }) => ({ id, text, held: true })),
    usage: s?.usage,
    idleTimeout: recall('idleTimeout') === true,
    timing: timings(s?.metrics),
    started: s?.started,
    turn: s?.turnId,
    executionPlan: s?.executionPlan ? { ...s.executionPlan } : undefined,
    proposal: s?.proposal?.text,
    terminals: Live.terminalMeta(s, Timeline.label),
    canSteer: !!s?.agent?.active && !s?.approval && !s?.applying,
    approval: s?.approval?.display,
    activity: s?.delivery?.cancelled
      ? '已取消发送，等待检查结束'
      : s?.activity || (s?.delivery ? '正在保存上一轮对话' : null),
    applying: !!(s?.applying || s?.recovering),
    version,
  };
}
let streaming;
function cancelDelta() {
  clearTimeout(streamTimer);
  streamTimer = null;
  streaming = null;
}
function render() {
  clearTimeout(timer);
  timer = null;
  cancelDelta();
  if (!view?.visible) {
    feed.reset();
    return;
  }
  const snapshot = state();
  const packet = compactState ? feed.state(snapshot) : snapshot;
  deliver(packet);
}
function deliver(packet) {
  const target = view;
  const onFailure = () => {
    if (target === view) feed.reset();
  };
  try {
    Promise.resolve(target.webview.postMessage(packet)).then((ok) => {
      if (ok === false) onFailure();
    }, onFailure);
  } catch {
    onFailure();
  }
}
let scheduledFor = 0;
function schedule(delay = 36) {
  if (!view?.visible || (timer && Date.now() + delay >= scheduledFor)) return;
  clearTimeout(timer);
  scheduledFor = Date.now() + delay;
  timer = setTimeout(render, delay);
}
function stream(s, row, delta) {
  if (session !== s || !view?.visible || s.readUntil) return;
  if (streaming && (streaming.owner !== s || streaming.id !== row.id)) return render();
  if (!streaming) streaming = { owner: s, id: row.id, parts: [] };
  streaming.parts.push(delta);
  if (!streamTimer)
    streamTimer = setTimeout(() => {
      const next = streaming;
      cancelDelta();
      if (next && session === next.owner && view?.visible && !s.readUntil) {
        const msg = {
          type: 'delta',
          session: s.id,
          seq: ++sequence,
          id: next.id,
          delta: next.parts.join(''),
        };
        if (compactState) feed.delta(msg);
        deliver(msg);
      }
    }, 8);
}
function add(s, kind, text, id) {
  const row = { kind, text, id: id || randomUUID(), time: s.started || Date.now() };
  if (s.started && s.turnId) row.turnId = s.turnId;
  s.items.push(row);
  if (s === session) schedule();
  return row;
}
function check(s, signal) {
  signal.throwIfAborted();
  setup.requirePin();
  s.life.signal.throwIfAborted();
  requireThat(
    bound(s) && projectRoot(v, s.root).toString() === s.root.toString(),
    '项目已经变更，请重新连接。',
  );
}
function invalidate(s) {
  s.permission = 'ask';
  s.life.abort(Error('会话已结束。'));
  s.approval?.resolve(false);
  const previous = s.agent;
  s.agent = undefined;
  previous?.close();
  s.approval = null;
  s.activity = null;
  s.reads.clear();
}
function stop() {
  contextId = randomUUID();
  epoch++;
  selection++;
  feed.reset();
  const old = library;
  historyRoot = null;
  lastOpen = 0;
  historyLoad = null;
  library = null;
  historyError = '';
  lastModels = null;
  for (const t of threads.values()) {
    if (t.phase === 'running') settleWork(t, 'interrupted');
    if (
      !t.deleting &&
      (t.saveFailed ||
        t.saveDraft ||
        t.partial ||
        t.phase === 'running' ||
        (!t.written && C.hasContent(t)))
    )
      remembered(t);
    if (t.resizing) {
      t.resizeDirty = true;
      t.life.abort();
      t.candidate?.close();
      if (t.resizeTask) finishLater(t.resizeTask.catch(() => {}));
    }
    disposeThread(t);
  }
  threads.clear();
  initialRefs = [];
  session = null;
  if (old) finishLater(old.flush());
  render();
  return Promise.allSettled([...ending]);
}
function lostTransport(e) {
  return /^(远端执行器响应超时|执行器通道断开|远端执行器已断开|远端会话已结束|远端执行器退出|远端执行器不可用|会话已关闭|本机官方 Codex 进程已退出|执行端已断开|Connection (closed|lost)|Channel has been closed|Canceled: Canceled|read ECONNRESET|write EPIPE)/i.test(
    note(e),
  );
}
function suspendIdle(s, e) {
  if (
    !bound(s) ||
    s.phase !== 'ready' ||
    C.busy(s) ||
    s.parking ||
    s.queue.length ||
    !lostTransport(e) ||
    stale(s)
  )
    return false;
  if (!s.saving && (!s.native || s.nativeStale) && s.items.some((i) => i.kind === 'user'))
    return false;
  const old = s.agent;
  s.agent = undefined;
  s.life.abort();
  s.life = new AbortController();
  s.permission = 'ask';
  s.persistent = false;
  s.activity = null;
  s.reads.clear();
  s.sleeping = true;
  s.phase = s.native || s.items.length ? 'history' : 'draft';
  old?.close();
  render();
  return true;
}
function fail(s, e) {
  if (!bound(s) || s.phase === 'error') return;
  if (suspendIdle(s, e)) return;
  if (s.phase === 'running') s.interrupted = true;
  settleWork(s, 'failed');
  s.sleeping = false;
  clearTimeout(s.partial);
  s.partial = null;
  invalidate(s);
  s.phase = 'error';
  s.waiting = false;
  s.started = null;
  s.compacting = false;
  holdQueue(s);
  finishTiming(s);
  add(
    s,
    'error',
    note(e) + (s.interrupted ? ' 操作结果可能未知，请先核对文件和队列，避免重复执行。' : ''),
  );
  noticeFor(s, '连接已断开');
  remembered(s);
  render();
}
function observeSize(s) {
  const a = s.agent;
  if (!a?.measureRollout || s.measuring || clock() < (s.nextSizeCheck || 0)) return;
  s.measuring = true;
  s.nextSizeCheck = clock() + 5000;
  const turn = s.turnId;
  Promise.resolve()
    .then(() => a.measureRollout())
    .then((n) => {
      if (
        !bound(s) ||
        a !== s.agent ||
        s.turnId !== turn ||
        s.phase !== 'running' ||
        !Number.isSafeInteger(n)
      )
        return;
      const changed =
        Recovery.level(s.observedBytes, Recovery.nativeLimit) !==
        Recovery.level(n, Recovery.nativeLimit);
      s.observedBytes = n;
      if (changed && session === s) schedule();
    })
    .catch(() => {})
    .finally(() => {
      s.measuring = false;
    });
}
function settleWork(s, status) {
  if (s.executionPlan) {
    s.executionPlan.outcome = status;
    s.executionPlan.revision++;
    s.executionPlan = null;
  }
  s.proposal = null;
  for (const term of s.terminals?.values() || []) {
    const row = add(s, 'tool', '执行结果未确认', term.id);
    Object.assign(row, {
      tool: 'terminal',
      status: 'unknown',
      warning: true,
      tag: '结果未确认',
      command: term.command,
      output: (term.tail.clipped ? '… 仅保留末尾输出\n' : '') + term.tail.value,
      startedAt: term.started,
      endedAt: Date.now(),
    });
    Live.settle(s, row);
  }
  s.toolsInProgress?.clear();
}
function event(s, kind, data) {
  if (!bound(s) || s.life.signal.aborted) return;
  if (s.phase === 'running' && kind !== 'done') {
    observeSize(s);
    persistProgress(s);
  }
  if (kind === 'output') {
    if (s.phase === 'running') s.terminals?.get(data.id)?.append(data.delta);
    return;
  }
  if (kind === 'plan') {
    if (s.phase !== 'running' || s.compacting) return;
    const plan = Live.normalizePlan(data);
    if (!plan) return;
    if (!plan.steps.length) {
      if (s.executionPlan) {
        s.items = s.items.filter((x) => x !== s.executionPlan);
        s.executionPlan = null;
      }
    } else {
      const row = (s.executionPlan ??= add(s, 'plan', '执行计划'));
      Object.assign(row, plan, { revision: (row.revision || 0) + 1 });
    }
    if (s === session) schedule(16);
    return;
  }
  if (kind === 'proposal') {
    if (
      s.phase !== 'running' ||
      s.compacting ||
      !Live.idOK(data.id) ||
      typeof data.delta !== 'string'
    )
      return;
    if (s.proposal?.id !== data.id) s.proposal = { id: data.id, text: '' };
    if (s.proposal.text.length < Live.CAP)
      s.proposal.text = Live.plain(s.proposal.text + data.delta, Live.CAP);
    if (s === session) schedule(80);
    return;
  }
  if (kind === 'phase') {
    s.phases.set(data.id, data.phase);
    const row = s.items.find((i) => i.id === data.id && i.kind === 'assistant' && !i.complete);
    if (row) {
      row.phase = data.phase;
      if (s === session) schedule();
    }
    return;
  }
  if (kind === 'summary') {
    const id = 'summary-' + data.itemId + '-' + data.summaryIndex;
    const row = s.items.findLast((i) => i.id === id) || add(s, 'summary', '', id);
    row.revision = (row.revision || 0) + 1;
    row.text = String(data.text ?? row.text + (data.delta || '')).slice(0, 36000);
    if (s === session) schedule(data.text != null ? 36 : 200);
    return;
  }
  if (kind === 'compacting' || kind === 'working') {
    if (data?.id && s.toolsInProgress) {
      if (!s.toolsInProgress.size && s.metrics) s.metrics.toolStart = clock();
      if (!s.toolsInProgress.has(data.id)) s.toolsInProgress.set(data.id, Date.now());
      Live.start(s, data, s.toolsInProgress.get(data.id));
    }
    s.activity =
      kind === 'compacting'
        ? '正在压缩上下文'
        : (data?.type || data) === 'fileChange'
          ? '正在修改文件'
          : Timeline.label?.(data?.command) || '正在执行命令';
    if (s === session) schedule();
    return;
  }
  if (kind === 'usage') {
    s.usage = data;
    if (s === session) schedule(100);
    return;
  }
  if (kind === 'tool') {
    if (data.id && s.items.findLast((r) => r.id === data.id && r.kind === 'tool')) return;
    const edit = data.type === 'fileChange';
    const plan = data.type === 'plan';
    if (plan && s.proposal?.id === data.id) s.proposal = null;
    const changes = Array.isArray(data.changes) ? data.changes : [];
    const body = edit
      ? changes.map((f) => f.path + '\n' + (f.diff || '')).join('\n\n')
      : plan
        ? data.text
        : undefined;
    const row = add(
      s,
      'tool',
      edit ? '修改 ' + changes.length + ' 个文件' : plan ? '执行计划' : '执行命令',
      data.id,
    );
    row.tool = edit ? 'edit' : plan ? 'list' : 'terminal';
    row.startedAt = s.toolsInProgress?.get(data.id);
    row.endedAt = Date.now();
    row.status = data.status;
    if (
      s.toolsInProgress?.delete(data.id) &&
      !s.toolsInProgress.size &&
      s.metrics?.toolStart != null
    ) {
      s.metrics.toolMs += clock() - s.metrics.toolStart;
      delete s.metrics.toolStart;
    }
    const cutoff = (value, cap) =>
      String(value || '').slice(0, cap) + (value?.length > cap ? '\n… 输出已截短' : '');
    if (row.tool === 'terminal') {
      const term = s.terminals?.get(row.id);
      row.command = Live.plain(data.command || term?.command || '', Live.CAP);
      const output =
        typeof data.aggregatedOutput === 'string' && data.aggregatedOutput
          ? data.aggregatedOutput
          : (term?.tail.clipped ? '… 仅保留末尾输出\n' : '') + (term?.tail.value || '');
      row.output = Live.normalizeOutput(output, Math.max(0, Live.CAP - row.command.length));
    } else row.body = cutoff(body, 36000);
    row.warning =
      ['failed', 'declined', 'interrupted', 'cancelled'].includes(data.status) || !!data.exitCode;
    const job = /^Submitted batch job ([0-9]+)$/m.exec(data.aggregatedOutput || '');
    if (job && /\bsbatch\b/.test(data.command || '')) {
      row.job = job[1];
      row.text = '提交回执 · 作业 ' + row.job;
    }
    row.tag =
      data.exitCode != null
        ? '退出码 ' + data.exitCode
        : { completed: '已完成', failed: '失败', declined: '已拒绝' }[data.status] || data.status;
    if (row.tool === 'terminal') Live.settle(s, row);
    if (edit)
      row.locations = changes
        .filter((f) => f.path?.startsWith(s.root.path + '/'))
        .map((f) => ({ path: f.path.slice(s.root.path.length + 1) }));
    s.activity = s.toolsInProgress?.size
      ? '仍在执行 ' + s.toolsInProgress.size + ' 项操作'
      : '思考中';
    if (s === session) schedule();
    return;
  }
  if (kind === 'failed') {
    if (s.probe) {
      s.probe.failure = data;
      return;
    }
    return fail(s, data);
  }
  if (kind === 'delta' || kind === 'message') {
    const id = data.itemId || data.id;
    let row = s.items.at(-1);
    if (row?.kind !== 'assistant' || row.id !== id)
      row = s.items.findLast((x) => x.kind === 'assistant' && x.id === id);
    const existing = !!row;
    if (!row) row = add(s, 'assistant', '', id);
    if (row.complete) return;
    row.phase = data.phase || s.phases.get(id) || row.phase;
    row.complete = kind === 'message';
    if (row.complete) {
      s.phases.delete(id);
    }
    row.text = kind === 'delta' ? row.text + data.delta : data.text;
    if (row.text.length > 512000) return fail(s, '回复过长，请重新连接并分段查询。');
    s.activity = row.phase === 'commentary' ? '处理中' : '正在回复';
    if (row.text && s.metrics?.sent != null) s.metrics.firstTextMs ??= clock() - s.metrics.sent;
    if (!existing && kind === 'delta' && s === session) {
      render();
    } else if (kind === 'delta') stream(s, row, data.delta);
    else if (s === session) schedule();
  } else if (kind === 'retry') {
    s.activity = '网络重试中';
    render();
  } else if (kind === 'done') {
    finishTiming(s);
    settleWork(s, data.status);
    Timeline.finish(s);
    s.phases.clear();
    s.agent?.channel?.releaseWrites?.();
    if (s.compacting) {
      s.compacting = false;
      s.phase = 'ready';
      s.started = null;
      s.activity = null;
      const ok = data.status === 'completed' && data.compactOk;
      add(
        s,
        ok ? 'info' : 'error',
        ok ? '上下文已压缩 · 项目规则 v' + s.ruleVersion : '未确认压缩完成，请检查会话状态。',
      );
      noticeFor(s, ok ? '上下文已压缩' : '压缩未完成');
      finishCheckpoint(s, ok);
      render();
      return;
    }
    ruleInfo = vault.info();
    s.phase = 'ready';
    s.activity = null;
    s.approval = null;
    if (data.status !== 'completed' && data.status !== 'interrupted')
      add(s, 'info', '队列已暂停。请先核对远端结果，提交、取消和写入不会自动重试。');
    if (data.status === 'interrupted') add(s, 'info', '已停止生成。');
    else if (data.status !== 'completed')
      add(s, 'error', note(data.error?.message || '请求失败，请重试。'));
    const resume = data.status === 'completed' || (s.resumeQueue && data.status === 'interrupted');
    s.resumeQueue = false;
    s.started = null;
    if (!resume || stale(s)) holdQueue(s);
    if (!s.queue.length) noticeFor(s, data.status === 'completed' ? '已完成' : '已停止');
    finishCheckpoint(s, ['completed', 'interrupted'].includes(data.status));
    if (s.queue.length) {
      const next = s.queue.shift();
      void sendQueued(s, next);
    } else render();
  }
}
async function permit(s, question, signal) {
  const id = randomUUID();
  let resolve;
  const answer = new Promise((r) => {
    resolve = r;
  });
  s.approval = { display: { id, ...question, root: s.root.path }, resolve };
  s.activity = '等待确认';
  noticeFor(s, '等待你的批准');
  render();
  try {
    requireThat(await bounded(answer, signal, 240000, '确认已超时。'), '用户已拒绝。');
    check(s, signal);
  } finally {
    if (s.approval?.display.id === id) s.approval = null;
    if (s.phase === 'running' && !signal.aborted) s.activity = '执行中';
    render();
  }
}
function authorize(s, type, body, where) {
  const running = s.agent?.active;
  const startup = s.phase === 'connecting';
  if (!running && (!startup || type !== 'read')) return false;
  const signal = running?.signal || s.life.signal;
  const review = async () => {
    check(s, signal);
    if (running && (s.agent.active !== running || s.agent.thread !== s.thread)) return false;
    if (startup && s.phase !== 'connecting') return false;
    const labels = {
      read: '读取远程文件或状态',
      command: '在远端执行命令',
      change: '更改远程文件',
      write: '保存远程文件',
      escalate: '申请扩展执行权限',
    };
    if (!labels[type] || typeof body !== 'string' || body.length > 128000) return false;
    if (type === 'read') return true;
    const risk = ['escalate', 'command', 'change'].includes(type);
    await permit(
      s,
      {
        label: labels[type],
        risk,
        body: where + '\n\n' + body,
        confirm: '允许一次',
        hint:
          type === 'read'
            ? '读取内容会经 Mac 发送给 OpenAI。'
            : risk
              ? '请核对完整操作及目标。Shell 命令可能改变文件或作业。'
              : '原生补丁将直接保存到服务器，下面显示将要写入的内容。',
      },
      signal,
    );
    check(s, signal);
    return running
      ? s.agent.active === running && s.agent.thread === s.thread
      : s.phase === 'connecting';
  };
  return (s.review = (s.review || Promise.resolve()).then(review).catch(() => false));
}
let checking = false;
async function diagnostics() {
  setup.requirePin();
  requireThat(!checking && !allBusy(), '请先结束当前操作。');
  await initVault;
  currentRules();
  const reply = await w.showInformationMessage(
    '验证 TunnelCodex 与远端的连接？',
    {
      modal: true,
      detail:
        '使用 Mac 的 ChatGPT 套餐和已保存的规则，在远端临时目录读写随机样例后清理。完整验收另测可用的上下文设置、手动压缩与规则复核，会使用更多额度。',
    },
    '完整验收',
    '运行验收',
  );
  if (!['运行验收', '完整验收'].includes(reply) || checking || allBusy()) return;
  const auth = await grant();
  requireThat(!checking && !allBusy(), '对话正在运行，请稍后再验收。');
  const deep = reply === '完整验收';
  const config = agentConfig();
  proof = undefined;
  validationEvents = [];
  checking = true;
  validation = 'running';
  try {
    const live = [...threads.values()].filter((t) => t.agent && !t.agent.closed);
    if (live.length >= 4) {
      const idle = live.find(
        (t) =>
          t !== session &&
          !t.queue.length &&
          !t.delivery &&
          (!t.items.some((x) => x.kind === 'user') ||
            (t.native && !t.missingNative && !t.nativeStale && !t.saveFailed)),
      );
      requireThat(idle && (await park(idle, true)), '请先断开一个空闲对话再验收。');
    }
    proof = await w.withProgress(
      {
        location: v.ProgressLocation.Notification,
        title: 'TunnelCodex · 远程读写验收',
        cancellable: false,
      },
      (p) =>
        exercise(
          v,
          (x) => {
            if (typeof x === 'string') p.report({ message: x });
            else if (
              Array.isArray(x) &&
              ['runtime', 'native-proof', 'verified', 'cleanup', 'stage', 'turn'].includes(x[0])
            )
              validationEvents.push(x);
          },
          {
            ...auth,
            ...config,
            deep,
            prepareProfile(models) {
              const x = config.prepareProfile(
                models,
                deep ? { model: 'gpt-6.3-astra' } : undefined,
              );
              return deep && windows(x.model).includes(512000)
                ? profile(currentRules(), x.model, 512000)
                : x;
            },
          },
          true,
          (a) => {
            testing = a;
          },
        ),
    );
    validation = 'passed';
    void w.showInformationMessage(
      deep
        ? '单代理验收通过。已验证远端文件读写、命令和手动压缩。'
        : '验收通过。Mac 官方 Codex 已在远端执行命令并通过文件读写复核。',
    );
  } finally {
    if (validation === 'running') validation = 'failed';
    testing = null;
    checking = false;
  }
}
function makeAgent(s, auth, bin, resizeValue) {
  const cfg = agentConfig();
  const client = new Agent({
    ...auth,
    ...cfg,
    prepareProfile(models, chosen) {
      const base = cfg.prepareProfile(
        models,
        chosen || (s.model ? { model: s.model, effort: s.effort } : undefined),
      );
      const size = resizeValue ?? (base.model === s.model && !auth.resume ? s.window : undefined);
      return size == null || size === base.window ? base : profile(base, base.model, size);
    },
    bin,
    v,
    root: s.root,
    event: (...args) => {
      if (s.agent === client) event(s, ...args);
    },
    authorize: (...args) => (s.agent === client ? authorize(s, ...args) : false),
    progress: (text) => {
      if (s.agent === client && bound(s)) {
        s.activity = text;
        if (s === session) render();
      }
    },
  });
  return client;
}
async function ensureGrant(s) {
  const old = s.agent,
    credential = await account.access(old.grant);
  if (credential.revision === old.revision) return;
  const [list, bin] = await Promise.all([catalog(credential.access), findCLI(v)]);
  check(s, s.life.signal);
  const resume = await old.release();
  if (s.life.signal.aborted) {
    require('node:fs').rmSync(resume.dir, { recursive: true, force: true });
    s.life.signal.throwIfAborted();
  }
  const client = makeAgent(s, { credential, catalog: list, resume }, bin);
  s.agent = client;
  s.permission = 'ask';
  s.reads.clear();
  const info = await client.open();
  check(s, s.life.signal);
  s.models = info.models;
  requireThat(client.permissions.get(s.thread) === 'ask', '授权续期后未确认原对话。');
  await applyServerPermission(s, client, preferredPermission(s), s.life.signal);
  add(
    s,
    'info',
    'ChatGPT 授权已更新。已恢复远端会话，当前为' +
      (s.permission === 'full' ? '完全访问。' : '请求批准。'),
  );
}
async function park(s, auto = false) {
  requireThat(!s.delivery && !C.busy(s) && !s.parking, '请先结束此对话的当前操作。');
  s.parking = true;
  try {
    if (s.saving) await s.saving;
    if (!bound(s) || C.busy(s) || s.delivery || (auto && s.queue.length)) return false;
    if (
      auto &&
      s.items.some((x) => x.kind === 'user') &&
      (!s.native || s.missingNative || s.nativeStale || s.saveFailed)
    )
      return false;
    const agent = s.agent;
    s.agent = undefined;
    s.thread = undefined;
    s.permission = 'ask';
    s.persistent = false;
    s.activity = null;
    s.phase = s.native || s.items.length ? 'history' : 'draft';
    s.reads.clear();
    holdQueue(s);
    s.life.abort();
    s.life = new AbortController();
    agent?.close();
    render();
    await agent?.channel?.stopping;
    return true;
  } finally {
    s.parking = false;
  }
}
const leases = new Set();
async function acquire(s) {
  for (;;) {
    check(s, s.life.signal);
    const others = [...threads.values()].filter(
      (t) => t !== s && (leases.has(t) || t.parking || (t.agent && !t.agent.closed)),
    );
    if (others.length + resizeLeases.size < 4) {
      s.waiting = false;
      leases.add(s);
      return;
    }
    const candidate = others
      .filter(
        (t) =>
          !C.busy(t) &&
          !t.parking &&
          !t.queue.length &&
          !t.delivery &&
          t.phase === 'ready' &&
          (!t.items.some((x) => x.kind === 'user') ||
            (t.native && !t.missingNative && !t.nativeStale && !t.saveFailed)),
      )
      .sort(
        (a, b) => Number(a === session) - Number(b === session) || a.lastOpened - b.lastOpened,
      )[0];
    if (candidate && (await park(candidate, true))) continue;
    if (!others.some((t) => C.busy(t) || t.parking || t.delivery || (t.saving && !t.missingNative)))
      throw Error('当前执行器已满，请先断开一个空闲对话。');
    if (s.activity !== '等待空闲执行器') {
      s.waiting = true;
      s.activity = '等待空闲执行器';
      render();
    }
    await pause(450, undefined, { signal: s.life.signal });
  }
}
async function connect(chosen, requested) {
  setup.requirePin();
  const initial = epoch;
  const intended = requested ?? session;
  await Promise.all([initVault, initAccount]);
  await beginHistory();
  currentRules();
  if (initial !== epoch) return;
  const root = projectRoot(v);
  requireThat(!checking, '正在验收，请稍后再发送。');
  let s = intended ?? session;
  if (s && (!bound(s) || s.parking || s.deleting)) return;
  if (requested && !chosen && stale(s)) return;
  if (!s || chosen || stale(s)) {
    s = createDraft(s?.requireApproval ? { ...chosen, requireApproval: true } : chosen);
  }
  if (s.phase === 'ready') return s;
  requireThat(
    ['draft', 'history', 'error'].includes(s.phase) && !s.applying,
    '对话正在连接或执行。',
  );
  if (s.saving) await s.saving;
  if (!bound(s) || C.busy(s) || s.parking) return;
  if (s.missingNative || (!s.native && s.items.some((x) => x.kind === 'user'))) {
    throw Error('没有可核验的完整上下文。已保留历史，请新建对话，不会重发旧任务。');
  }
  if (s.life.signal.aborted) s.life = new AbortController();
  s.sleeping = false;
  s.phase = 'connecting';
  s.activity = s.native ? '恢复官方会话' : '连接远端';
  s.permission = 'ask';
  s.persistent = false;
  render();
  const signal = s.life.signal;
  const guard = () => check(s, signal);
  try {
    const auth = await grant();
    guard();
    await acquire(s);
    guard();
    s.activity = s.native ? '恢复官方会话' : '连接远端';
    render();
    const [bin] = await Promise.all([
      findCLI(v),
      bounded(files.health(root, guard), signal, 90000, '远程目录没有响应，请核对 Tunnel。'),
    ]);
    guard();
    const client = makeAgent(s, { ...auth, saved: s.native }, bin);
    s.agent = client;
    const info = await client.open();
    guard();
    s.host = client.channel.info.host;
    s.activity = null;
    s.thread = client.thread;
    s.models = info.models;
    if (s.native) requireThat(s.thread === s.native.thread, '恢复后的官方线程标识不匹配。');
    Object.assign(s, choices(info, chosen || (s.model ? s : recall('selection'))));
    const p = client.profiles.get(s.thread);
    assertProfile(p, s.model);
    s.ruleVersion = p.version;
    s.rulesHash = p.hash;
    s.window = p.window;
    s.effort = E.restore(
      s.models.find((x) => x.id === s.model),
      extras,
      s.effort,
    );
    s.activity = '正在核对远端权限';
    await applyServerPermission(s, client, preferredPermission(s), signal);
    guard();
    lastModels = { models: s.models, model: s.model, effort: s.effort };
    s.activity = null;
    if (!s.native && s.items.every((x) => x.kind === 'error')) s.items = [];
    s.phase = 'ready';
    render();
    return s;
  } catch (e) {
    if (bound(s) && !signal.aborted) fail(s, e);
  } finally {
    if (s.waiting && bound(s) && s.phase === 'connecting' && signal.aborted) {
      s.life = new AbortController();
      s.phase = s.native || s.items.length ? 'history' : 'draft';
      s.activity = null;
      s.waiting = false;
      render();
    }
    s.waiting = false;
    leases.delete(s);
  }
}
async function switchThread(id) {
  const ticket = ++selection;
  let target = threads.get(id);
  requireThat(target && !target.deleting, '找不到这条对话。');
  projectRoot(v, target.root);
  if (target.lazy) target = await materialize(target);
  if (selection !== ticket || !bound(target) || target.deleting) return;
  const previous = session;
  if (previous !== target) Live.stopWatching(previous);
  const changed = target.archived || target.unread;
  session = target;
  selected = target.root;
  target.unread = false;
  target.archived = false;
  target.lastOpened = opened();
  if (previous !== target || changed) remembered(target);
  trimShelf();
  render();
}
async function manage(msg) {
  let t = threads.get(msg.id || session?.id);
  requireThat(t && !t.deleting, '找不到该对话。');
  if (t.lazy) t = await materialize(t);
  requireThat(bound(t) && !t.deleting, '对话状态已变化，请重新打开。');
  requireThat(!t.resizing && !t.recovering, '正在核对上下文，请稍候。');
  if (msg.type === 'rename') {
    requireThat(typeof msg.title === 'string', '对话名称无效。');
    const title = msg.title.trim().replace(/\s+/g, ' ').slice(0, 100);
    if (title) t.title = title;
  } else if (msg.type === 'pin') t.pinned = msg.value === true;
  else if (msg.type === 'archive') {
    requireThat(!t.delivery && !C.busy(t), '请先结束此对话的任务。');
    if (msg.value === true && t.agent) await park(t);
    t.archived = msg.value === true;
  } else if (msg.type === 'forget') {
    requireThat(!t.delivery && !C.busy(t) && !t.parking, '请先结束此对话的任务。');
    if (t.store) await t.store.remove(t);
    disposeThread(t);
    threads.delete(t.id);
  }
  if (msg.type !== 'forget') remembered(t);
  if ((t.archived || msg.type === 'forget') && session === t) {
    const next = [...threads.values()]
      .filter((x) => !x.archived && !x.deleting)
      .sort((a, b) => b.lastOpened - a.lastOpened)[0];
    if (next) return switchThread(next.id);
    createDraft();
  }
  render();
}
async function attach(kind, uri) {
  const s = session,
    root = s?.root || selected;
  requireThat(root && enabled, '请先在远端 Tunnel 打开工作区。');
  projectRoot(v, root);
  let editor, uris;
  if (uri) uris = [uri];
  else if (kind === 'editor') {
    editor = w.activeTextEditor;
    requireThat(editor, '请在编辑器中打开远程文件。');
    uris = [editor.document.uri];
  } else
    uris = await w.showOpenDialog({
      title: '添加文件到 TunnelCodex',
      openLabel: '添加',
      defaultUri: root.with({ path: root.path + '/' }),
      canSelectMany: true,
      canSelectFiles: true,
      canSelectFolders: false,
    });
  if (!uris?.length) return;
  requireThat(s === session && selected === root, '目录已切换。');
  const refs = s ? s.refs : initialRefs;
  const incoming = uris.map((u) => reference(root, u, editor));
  requireThat(refs.length + incoming.length <= 12, '一次最多添加 12 个文件。');
  for (const ref of incoming)
    if (!refs.some((x) => x.path === ref.path && x.label === ref.label)) refs.push(ref);
  await cmd.executeCommand(namespace + '.chat.focus');
  render();
}
function showUser(s, draft) {
  if (s.readUntil) Timeline.move(s, 'latest');
  s.interrupted = false;
  if (!s.title) s.title = draft.text.replace(/\s+/g, ' ').slice(0, 44);
  s.updated = Date.now();
  const row = add(s, 'user', draft.text, draft.id);
  row.attachments = draft.refs
    .map((x) => x.label)
    .concat(draft.images.map((_, i) => '图片 ' + (i + 1)));
}
async function beforeSend(s, queued) {
  const client = s.agent;
  if (!client?.channel?.ensureLive) return true;
  const signal = s.life.signal;
  const probe = (s.probe = {});
  s.phase = 'connecting';
  s.activity = '检查远端连接';
  render();
  try {
    await client.channel.ensureLive();
  } catch (e) {
    probe.failure ??= e;
  } finally {
    s.probe = undefined;
  }
  if (!bound(s) || signal.aborted || client !== s.agent) return false;
  s.phase = 'ready';
  s.activity = null;
  if (!probe.failure) return true;
  if (!suspendIdle(s, probe.failure)) {
    fail(s, probe.failure);
    return false;
  }
  currentRules();
  if (queued || stale(s) || s.delivery?.cancelled) return false;
  return (await connect(undefined, s)) === s;
}
async function sendQueued(s, draft) {
  s.dispatching = draft;
  try {
    return await submit(s, draft, true);
  } catch (e) {
    if (bound(s) && !offlinePhase(s) && !C.busy(s)) fail(s, e);
    return false;
  } finally {
    if (s.dispatching === draft) s.dispatching = null;
    if (bound(s) && !s.items.some((i) => i.kind === 'user' && i.id === draft.id)) {
      holdQueue(s);
      if (!draft.removed) (s.held ??= []).unshift(draft);
      remembered(s);
      render();
    }
  }
}
async function submit(s, draft, queued = false, receivedAt = clock()) {
  check(s, s.life.signal);
  requireThat(!s.delivery, '上一条消息仍在准备中。');
  const ticket = (s.delivery = { cancelled: false, owner: s });
  try {
    if (s.saving) {
      render();
      await s.saving;
    }
    check(s, s.life.signal);
    if (ticket.cancelled) return false;
    if (queued && (s.nativeStale || s.saveFailed)) {
      add(s, 'info', '最近一轮未能保存，已暂停排队消息。请先核对当前对话和远端状态。');
      return false;
    }
    return await submitDraft(s, draft, queued, receivedAt, ticket);
  } finally {
    const owner = ticket.owner;
    if (owner.delivery === ticket) {
      owner.delivery = null;
      if (bound(owner)) {
        if (!queued)
          owner.refs = [...draft.refs, ...owner.refs.filter((r) => !draft.refs.includes(r))];
        if (session === owner) render();
      }
    }
  }
}
async function submitDraft(s, draft, queued, receivedAt, ticket) {
  if (s.sleeping) {
    if (queued || (await connect(undefined, s)) !== s) return false;
  }
  currentRules();
  if (stale(s)) {
    if (queued) return false;
    const old = s;
    s = await connect({ model: old.model, effort: old.effort }, old);
    if (!s || !bound(s)) return false;
    if (ticket.cancelled) return false;
    old.delivery = null;
    ticket.owner = s;
    s.delivery = ticket;
    add(s, 'info', '已按项目规则 v' + s.ruleVersion + ' 新建对话，旧对话可在列表查看。');
  }
  requireThat(
    !checking && s.phase === 'ready' && !s.applying && !s.deleting && !s.parking,
    '请等当前操作完成。',
  );
  const initial = s.life.signal;
  const health = (signal) =>
    bounded(
      files.health(s.root, () => check(s, signal)),
      signal,
      90000,
      '项目无法访问，未发送消息。',
    );
  const stat = health(initial).then(
    () => null,
    (error) => ({ error }),
  );
  const restoreRefs = () => {
    if (!queued && bound(s))
      s.refs = [...draft.refs, ...s.refs.filter((r) => !draft.refs.includes(r))];
  };
  if (s.agent?.channel?.ensureLive && !(await beforeSend(s, queued))) return false;
  if (ticket.cancelled) return false;
  const life = s.life.signal;
  check(s, life);
  requireThat(s.phase === 'ready' && !stale(s), '对话或规则已变化，请核对后再发送。');
  if (s.dispatching === draft) s.dispatching = null;
  if (s.delivery === ticket) s.delivery = null;
  const preparing = (s.preparing = new AbortController());
  const signal = AbortSignal.any([life, preparing.signal]);
  const guard = () => check(s, signal);
  s.phase = 'running';
  s.activity = '检查项目';
  s.turnId = randomUUID();
  s.toolsInProgress = new Map();
  s.started = Date.now();
  s.metrics = { start: receivedAt, toolMs: 0 };
  render();
  let dispatched = false;
  try {
    await ensureGrant(s);
    guard();
    const failure =
      initial === life
        ? await bounded(stat, signal, 90000, '项目无法访问，未发送消息。')
        : await health(signal);
    if (failure && Object.hasOwn(failure, 'error')) throw failure.error;
    guard();
    let prompt;
    try {
      prompt = await bounded(
        withReferences(s, draft, files, guard),
        signal,
        90000,
        '附件读取超时。',
      );
    } catch (e) {
      guard();
      preparing.abort(e);
      throw e;
    }
    guard();
    assertProfile(s.agent.profiles.get(s.thread), s.model);
    const handoff = () => {
      guard();
      requireThat(s.preparing === preparing && !stale(s), '准备期间会话或规则已变化。');
      s.preparing = null;
      dispatched = true;
      showUser(s, draft);
      s.activity = '思考中';
      const turn = s.turnId;
      queueMicrotask(() => {
        if (bound(s) && s.phase === 'running' && turn === s.turnId) {
          if (session === s) render();
          remembered(s);
        }
      });
      s.metrics.sent = clock();
    };
    await s.agent.ask(
      prompt,
      s.model,
      E.effective(s, extras),
      draft.images,
      s.permission,
      handoff,
      recall('idleTimeout') === true,
    );
    if (!queued && s.draft?.trim() === draft.text.trim()) {
      s.draft = '';
      remembered(s);
    }
    if (session === s) render();
    return true;
  } catch (e) {
    if (!dispatched) restoreRefs();
    if (!bound(s) || life.aborted) return false;
    if (!dispatched && preparing.signal.aborted && e === preparing.signal.reason) {
      s.phase = 'ready';
      s.activity = null;
      s.started = null;
      holdQueue(s);
      add(s, e.cancelled ? 'info' : 'error', note(e));
      render();
    } else fail(s, e);
    return false;
  } finally {
    if (s.preparing === preparing) s.preparing = null;
  }
}
function preferences() {
  return {
    follow: recall('follow') || 'queue',
    enter: recall('enter') || 'enter',
  };
}
async function changePermission(s, mode) {
  requireThat(mode === 'ask' || mode === 'full', '模式不可用。');
  if (s.permission === mode) return;
  requireThat(
    s.phase === 'ready' &&
      !s.agent.active &&
      !s.applying &&
      !s.steering &&
      !s.approval &&
      view?.visible,
    '当前无法更改权限。',
  );
  if (mode === 'full') requireThat(!s.queue.length, '请先处理已有的排队消息，再开启完全访问。');
  const thread = s.thread;
  s.applying = true;
  render();
  try {
    if (mode === 'full') {
      const choice = await w.showWarningMessage(
        '允许 Codex 完全访问 Linux 服务器？',
        {
          modal: true,
          detail: [
            setup.pin.user + '@' + s.host,
            s.root.path,
            '',
            '本次连接中，Codex 可用你的 Linux 账号读写项目外的文件、执行命令并访问服务器允许的网络。操作将不再逐项询问。断开重连后恢复请求批准。',
            'Mac 本地执行保持禁用。工具输出可能经 Mac 发送给 OpenAI。',
          ].join('\n'),
        },
        '允许完全访问',
      );
      if (choice !== '允许完全访问') return;
    }
    check(s, s.life.signal);
    if (
      session !== s ||
      !view?.visible ||
      s.thread !== thread ||
      s.agent.thread !== thread ||
      s.agent.active ||
      s.phase !== 'ready'
    )
      return;
    s.activity = '正在核对远端权限';
    render();
    if (mode === 'ask') s.requireApproval = true;
    await applyServerPermission(s, s.agent, mode, s.life.signal);
    if (mode === 'full') delete s.requireApproval;
    await remembered(s);
  } catch (e) {
    if (bound(s)) fail(s, e);
  } finally {
    s.applying = false;
    s.activity = null;
    render();
  }
}
async function compact(s) {
  currentRules();
  requireThat(
    s &&
      s.phase === 'ready' &&
      !s.applying &&
      !s.agent.active &&
      !s.queue.length &&
      !s.steering &&
      !stale(s) &&
      s.items.some((i) => i.kind === 'user'),
    '请先结束任务并确认会话规则有效。',
  );
  if (s.saving) await s.saving;
  requireThat(bound(s) && s.phase === 'ready' && !C.busy(s), '会话状态已更改。');
  s.phase = 'running';
  s.compacting = true;
  s.activity = '正在压缩上下文';
  s.turnId = randomUUID();
  s.toolsInProgress = new Map();
  s.started = Date.now();
  render();
  try {
    await ensureGrant(s);
    check(s, s.life.signal);
    await s.agent.compact();
  } catch (e) {
    if (bound(s) && s.compacting) {
      s.compacting = false;
      fail(s, e);
    }
  }
}
function resizeReason(s) {
  if (!s || !windows(s.model).length) return '请连接支持调整窗口的模型。';
  if (s.resizing) return '正在切换上下文窗口。';
  if (
    !['ready', 'history', 'draft'].includes(s.phase) ||
    checking ||
    C.busy(s) ||
    s.delivery ||
    s.parking ||
    s.steering
  )
    return '请先结束正在进行的操作。';
  if (s.queue.length || s.held?.length || s.dispatching) return '请先处理待发或已暂停的消息。';
  if (stale(s)) return '规则已变更，不能在此对话切换。';
  if (s.interrupted || s.nativeStale || s.missingNative || s.saveFailed)
    return '请先核对上次中断或保存失败的对话。';
  if (s.native && s.native.model !== s.model) return '请恢复原会话模型后再切换窗口。';
  if (!s.saving && !s.native && s.items.some((i) => i.kind === 'user'))
    return '当前没有完整的会话快照。';
  return '';
}
const resizeLeases = new Set();
function occupiedChannels() {
  return (
    resizeLeases.size +
    [...threads.values()].filter((t) => leases.has(t) || t.parking || (t.agent && !t.agent.closed))
      .length
  );
}
async function resizeCurrent(s, value) {
  const reason = resizeReason(s);
  requireThat(!reason, reason);
  if (s.window === value) return true;
  if (s.phase === 'draft') {
    s.window = value;
    await remembered(s);
    render();
    return true;
  }
  if (s.phase === 'history') {
    requireThat(occupiedChannels() <= 2, '恢复历史并切换窗口需要两个空闲连接。');
    const model = s.model;
    if ((await connect(undefined, s)) !== s) return false;
    requireThat(
      session === s && s.model === model && !resizeReason(s),
      '恢复后的会话状态有变化，未切换。',
    );
  }
  const occupied = occupiedChannels();
  const signal = s.life.signal,
    old = s.agent,
    grant = old?.grant;
  requireThat(
    occupied < 4 && grant && grant === account.grant,
    '请确认当前授权并留出一个空闲连接。',
  );
  s.resizing = true;
  s.applying = true;
  s.activity = '正在核对原对话并切换上下文窗口';
  resizeLeases.add(s);
  render();
  const guard = () => {
    check(s, signal);
    requireThat(
      s.resizing && s.applying && account.grant === grant && account.state === 'confirmed',
      '账号或连接已变化，请重新检查。',
    );
    assertProfile(old.profiles.get(s.thread), s.model);
  };
  try {
    await resizeThread(s, value, {
      guard,
      occupied,
      async create(saved) {
        const credential = await account.access(grant);
        guard();
        const [list, bin] = await Promise.all([
          catalog(credential.access),
          findCLI(v),
          bounded(files.health(s.root, guard), signal, 90000, '远端工作区没有响应。'),
        ]);
        guard();
        return (s.candidate = makeAgent(s, { credential, catalog: list, saved }, bin, value));
      },
    });
    if (bound(s)) {
      lastModels = { models: s.models, model: s.model, effort: s.effort };
      if (session === s && view?.visible)
        void w.showInformationMessage(
          '已保留原对话，上下文切换为' +
            (value ? value.toLocaleString() + ' tokens' : '跟随模型') +
            '。实际容量将在下一轮回报。',
        );
    }
    return true;
  } finally {
    s.candidate = null;
    resizeLeases.delete(s);
    s.resizing = false;
    s.applying = false;
    s.activity = null;
    if (s.resizeDirty) {
      s.resizeDirty = false;
      await remembered(s);
    }
    if (bound(s)) render();
  }
}

async function recoveryAction(s, action) {
  requireThat(view?.visible && session === s && bound(s) && !s.lazy, '请在原会话核对恢复点。');
  projectRoot(v, s.root);
  const rec = Recovery.status(s, C.busy(s) || checking);
  requireThat(rec && !s.recovering, '当前没有可操作的恢复点。');
  if (action === 'resume') {
    requireThat(rec.canResume && !stale(s), '无法使用当前规则恢复，请先核对记录。');
    currentRules();
    requireThat(!stale(s), '规则发生变化，请核对后再连接。');
    return (await connect(undefined, s)) === s;
  }
  if (action === 'handoff') {
    requireThat(rec.canHandoff, '请先结束当前操作并处理待发消息。');
    const opt = s.requireApproval ? { requireApproval: true } : {};
    const draft = Recovery.handoff(s);
    const carry = createDraft({ ...opt, draft });
    await remembered(carry);
    return true;
  }
  requireThat(
    ['retry', 'verify', 'review'].includes(action) &&
      (action === 'retry' ? rec.canRetry : action === 'review' ? rec.canReview : rec.canVerify),
    '请等保存结束，再核对当前恢复点。',
  );
  const generation = epoch,
    store = s.store,
    native = s.native;
  const guard = () => {
    requireThat(
      bound(s) &&
        store === s.store &&
        library === store &&
        generation === epoch &&
        s.recovering &&
        native === s.native &&
        !s.deleting &&
        !s.agent?.active,
      '会话已变化，请重新核对。',
    );
    projectRoot(v, s.root);
  };
  s.recovering = true;
  s.verifyError = '';
  render();
  try {
    if (action === 'retry') {
      const capture = Recovery.recapturable(s);
      const saved = capture ? await checkpoint(s, true) : await store.write(s);
      if (saved && bound(s) && session === s)
        void w.showInformationMessage(
          s.nativeStale ? '已保存当前记录。可恢复的上下文仍停留在上次完整轮次。' : '本机保存成功。',
        );
      return saved;
    }
    s.verifiedPoint = false;
    const result = await Recovery.verify(s);
    guard();
    s.verifiedPoint = true;
    if (!s.observedBytes) s.observedBytes = result.bytes;
    if (action === 'verify') {
      if (session === s)
        void w.showInformationMessage(
          '恢复点核对通过。已核对本机加密记录、原线程和最后保存的轮次。',
        );
      return true;
    }
    const label = '已核对并继续';
    if (session !== s || !view?.visible) return false;
    const reply = await w.showWarningMessage(
      '继续使用最近一次已保存的恢复点？',
      {
        modal: true,
        detail:
          '请先核对中断后的文件和作业。恢复点之后的记录仅供查阅。不会重发消息、命令或批准操作。',
      },
      label,
    );
    guard();
    if (reply !== label || session !== s || !view?.visible) return false;
    requireThat(
      s.phase === 'ready' &&
        s.agent?.lastCompleted?.turn === native.turn &&
        s.agent?.thread === native.thread &&
        !s.agent.closed &&
        !s.queue.length &&
        !s.held?.length,
      '原线程已变化，请重新检查。',
    );
    const before = {
      interrupted: s.interrupted,
      nativeStale: s.nativeStale,
      missingNative: s.missingNative,
      captureError: s.captureError,
    };
    const info = s.items.at(-1);
    const oldNotice = info?.restoreNotice ? info.text : null;
    if (oldNotice) {
      info.text = '已核对中断结果，继续使用上次保存的恢复点。';
      delete info.restoreNotice;
    }
    Object.assign(s, {
      interrupted: false,
      nativeStale: false,
      missingNative: false,
      captureError: '',
    });
    if (!(await store.write(s))) {
      Object.assign(s, before);
      if (oldNotice) {
        info.text = oldNotice;
        info.restoreNotice = true;
      }
      return false;
    }
    return true;
  } catch (e) {
    if (bound(s)) s.verifyError = note(e);
    throw e;
  } finally {
    s.recovering = false;
    if (bound(s)) render();
  }
}

async function receive(msg) {
  if (!msg || typeof msg !== 'object') return;
  const receivedAt = clock();
  if (msg.type === 'ready') {
    compactState = msg.incremental === 1;
    bindingVersion++;
    feed.reset();
    renderedView = view;
    render();
    return;
  }
  if (msg.contextId !== contextId) return false;
  if (msg.type === 'officialExtension' && view?.visible && setup.missingCLI) {
    return cmd.executeCommand('workbench.extensions.search', '@id:openai.chatgpt');
  }
  if (['setup', 'servers', 'check', 'installExecutor'].includes(msg.type)) {
    if (!view?.visible) return false;
    try {
      return await setup.run(msg.type);
    } catch (e) {
      if (!enabled && setup.issue && view?.visible) return false;
      throw e;
    }
  }
  if (!enabled || (setup.job && msg.type !== 'draft')) return false;
  if (msg.type === 'draft') {
    let t = threads.get(msg.session);
    if (t?.lazy) t = await materialize(t);
    if (
      !t ||
      t.deleting ||
      typeof msg.text !== 'string' ||
      msg.text.length > 24000 ||
      msg.text === t.draft
    )
      return false;
    t.draft = msg.text;
    clearTimeout(t.saveDraft);
    t.saveDraft = setTimeout(() => {
      t.saveDraft = null;
      if (bound(t)) {
        remembered(t);
        if (t === session) schedule();
      }
    }, 250);
    t.saveDraft.unref?.();
    return;
  }
  if (msg.session !== session?.id) return false;
  if (msg.type === 'watchCommand') {
    const s = session;
    if (
      !s ||
      s.phase !== 'running' ||
      s.turnId !== msg.turn ||
      !Live.idOK(msg.token) ||
      !Live.idOK(msg.id)
    )
      return false;
    const command = s.terminals?.get(msg.id),
      owner = view;
    if (!command) return false;
    if (msg.open === false) {
      command.unsubscribe(msg.token);
      return true;
    }
    if (msg.open !== true || !owner?.visible || s.approval) return false;
    command.subscribe(msg.token, (packet) => {
      if (view !== owner || !owner.visible || !bound(s) || s !== session || s.turnId !== msg.turn)
        return false;
      return owner.webview.postMessage({ ...packet, session: s.id, turn: s.turnId });
    });
    return true;
  }
  if (
    msg.type === 'interrupt' &&
    msg.turn != null &&
    (msg.turn !== session?.turnId || (msg.commandId && !session?.terminals?.has(msg.commandId)))
  )
    return false;
  if (
    msg.type === 'ask' &&
    msg.expectedTurn != null &&
    (session?.phase !== 'running' ||
      msg.mode !== 'steer' ||
      !session.agent?.active ||
      session.turnId !== msg.expectedTurn)
  )
    return false;
  if (msg.type === 'recovery') return recoveryAction(session, msg.action);
  if (msg.type === 'retryHistory') {
    if (!view?.visible || !account.historyIdentity || !historyError) return false;
    if (historyLoad) return historyLoad;
    if (library) {
      const root = selected,
        lib = library,
        generation = epoch;
      projectRoot(v, root);
      historyLoad = (async () => {
        try {
          const items = await lib.shelf(root, [...threads.keys()]);
          if (epoch !== generation || library !== lib) return;
          for (const item of items) if (!threads.has(item.id)) threads.set(item.id, item);
          historyError = lib.storage.warnings[0] || '';
        } catch (e) {
          if (epoch === generation) historyError = '未能重新加载历史。' + note(e);
        } finally {
          if (epoch === generation) {
            historyLoad = null;
            render();
          }
        }
      })();
      render();
      return historyLoad;
    }
    const retry = beginHistory();
    render();
    await retry;
    return !!library;
  }
  if (msg.type === 'new') {
    if (
      msg.reuseBlank &&
      session?.phase === 'draft' &&
      !session.refs.length &&
      !C.hasContent(session)
    ) {
      render();
      return;
    }
    createDraft();
    return;
  }
  if (msg.type === 'switch') return switchThread(msg.id);
  if (['rename', 'pin', 'archive', 'forget'].includes(msg.type)) return manage(msg);

  if (msg.type === 'editRules') {
    const target = vault;
    await initVault;
    if (msg.contextId !== contextId || target !== vault) return false;
    setup.requirePin();
    const versions = target.info().version ? target.read() : [];
    if (view?.visible)
      await view.webview.postMessage({ type: 'editor', contextId, versions, session: session?.id });
    return;
  }
  if (msg.type === 'saveRules') {
    requireThat(!resizeLeases.size, '正在切换上下文窗口，请稍后再修改规则。');
    const target = vault;
    await initVault;
    if (msg.contextId !== contextId || target !== vault) return false;
    setup.requirePin();
    requireThat(view?.visible, '请打开项目规则编辑器。');
    const result = await target.save(msg.text, msg.version);
    if (msg.contextId !== contextId || target !== vault) return false;
    ruleInfo = publicInfo(result);
    await view.webview.postMessage({ type: 'saved', contextId, version: result.version });
    render();
    return;
  }
  if (msg.type === 'density' && ['standard', 'compact'].includes(msg.value)) {
    await remember('density', msg.value);
    render();
    return;
  }
  if (msg.type === 'usage') return account.usage();
  if (msg.type === 'logout') return logout();
  if (msg.type === 'login') return login(msg.fresh === true);
  if (msg.type === 'cancelLogin') return signing?.abort();
  if (msg.type === 'checkPlan') return account.confirm();
  let s = session;
  if (msg.type === 'connect' && selected && (!s || ['error', 'history', 'draft'].includes(s.phase)))
    return connect();
  if (msg.type === 'attach') return attach(msg.kind);
  if (msg.type === 'unref') {
    const refs = s ? s.refs : initialRefs;
    const i = refs.findIndex((x) => x.id === msg.id);
    if (i >= 0) refs.splice(i, 1);
    render();
    return;
  }
  if (msg.type === 'pref') {
    requireThat(
      (msg.key === 'enter' && ['enter', 'cmdIfMultiline', 'cmdAlways'].includes(msg.value)) ||
        (msg.key === 'follow' && ['queue', 'steer', 'interrupt'].includes(msg.value)),
      '选项无效。',
    );
    await remember(msg.key, msg.value);
    render();
    return;
  }
  if (s?.applying || s?.deleting || s?.parking || s?.recovering) return false;
  if (
    s?.delivery &&
    ['ask', 'runQueued', 'permission', 'model', 'window', 'compact', 'persistent', 'stop'].includes(
      msg.type,
    )
  )
    return false;
  if (msg.type === 'idleTimeout') {
    if (s && !['ready', 'error', 'history', 'draft'].includes(s.phase)) return false;
    requireThat(typeof msg.enabled === 'boolean', '停止条件无效。');
    await remember('idleTimeout', msg.enabled);
    render();
    return;
  }
  if (msg.type === 'extra') {
    if (resizeLeases.size) return false;
    if (s && !['ready', 'error', 'history', 'draft'].includes(s.phase)) return false;
    requireThat(E.advanced.includes(msg.key) && typeof msg.enabled === 'boolean', '推理设置无效。');
    extras = E.visibility({ ...extras, [msg.key]: msg.enabled });
    for (const thread of threads.values()) {
      if (!thread.models) continue;
      thread.effort = E.restore(
        thread.models.find((x) => x.id === thread.model),
        extras,
        thread.effort,
      );
      if (!extras.persistent) thread.persistent = false;
    }
    render();
    await remember('extras', extras);
    return;
  }
  if (msg.type === 'permission') {
    if (!view?.visible || !['ask', 'full'].includes(msg.mode)) return false;
    if (offlinePhase(s) && msg.mode === 'ask') {
      s.requireApproval = true;
      render();
      await remembered(s);
      return;
    }
    if ((!s || offlinePhase(s)) && msg.mode === 'full') s = await connect();
    if (s && s === session) await changePermission(s, msg.mode);
    return;
  }
  if (msg.type === 'ask' && selected && (!s || ['draft', 'history', 'error'].includes(s.phase))) {
    let prior = s;
    validateDraft(msg, s?.refs || initialRefs);
    s = await connect();
    if (!s || !bound(s)) return false;
    if (prior && prior !== s && stale(prior)) {
      s.refs = prior.refs;
      prior.refs = [];
      add(s, 'info', '规则已更新，已按新版规则开启独立对话。');
    }
  }
  if (!s) return false;
  if (['older', 'newer', 'latest'].includes(msg.type)) {
    Timeline.move(s, msg.type);
    render();
    return;
  }
  if (msg.type === 'detail' && view?.visible) {
    const row = s.items.find(
      (r) =>
        r.id === msg.id && (r.kind === 'tool' || r.kind === 'summary' || r.phase === 'commentary'),
    );
    if (row)
      await view.webview.postMessage({
        type: 'detail',
        id: row.id,
        session: s.id,
        body: row.body || [row.command, row.output].filter(Boolean).join('\n') || row.text,
        command: row.command,
        output: row.output,
        revision: row.revision ?? msg.revision,
      });
    return;
  }
  if (msg.type === 'compact') return compact(s);
  if (msg.type === 'window') {
    requireThat(!s.resizeTask && !s.delivery && !s.steering && !checking, '请先结束当前操作。');
    requireThat(
      view?.visible &&
        s.model &&
        msg.model === s.model &&
        windows(s.model).length &&
        validWindow(s.model, msg.value) &&
        (msg.keep == null || typeof msg.keep === 'boolean') &&
        (msg.now == null || typeof msg.now === 'boolean') &&
        !(msg.keep && msg.now),
      '上下文窗口参数不正确。',
    );
    if (msg.keep === true) {
      const task = resizeCurrent(s, msg.value);
      s.resizeTask = task;
      try {
        return await task;
      } finally {
        if (s.resizeTask === task) s.resizeTask = null;
      }
    }
    requireThat(
      ['ready', 'draft'].includes(s.phase) &&
        !s.applying &&
        !s.steering &&
        !s.queue.length &&
        s.model === msg.model &&
        validWindow(s.model, msg.value),
      '请核对模型与会话状态。',
    );
    await ctx.globalState.update('context:' + s.model, msg.value);
    check(s, s.life.signal);
    render();
    if (s.phase === 'draft') {
      s.window = msg.value;
      remembered(s);
      return render();
    }
    if (
      msg.now === true &&
      session === s &&
      !C.busy(s) &&
      !s.delivery &&
      !s.parking &&
      s.model === msg.model
    )
      await remembered(
        createDraft({
          model: s.model,
          effort: s.effort,
          ...(s.requireApproval ? { requireApproval: true } : {}),
        }),
      );
    return;
  }
  if (msg.type === 'openLink' || msg.type === 'previewImage') {
    if (!view?.visible) return false;
    const owner = view;
    const row = s.items.find((x) => x.kind === 'assistant' && x.id === msg.id);
    const guard = () => {
      check(s, s.life.signal);
      requireThat(
        owner === view && session === s && view?.visible && row && s.items.includes(row),
        '请在原会话中打开链接。',
      );
    };
    const preview = msg.type === 'previewImage';
    if (!preview) {
      await follow(v, files, s.root, row, msg.index, guard);
      return;
    }
    let data;
    if (loadingImages < 3) {
      loadingImages++;
      try {
        data = await follow(v, files, s.root, row, msg.index, guard, true);
      } catch {
      } finally {
        loadingImages--;
      }
    }
    if (owner === view && session === s)
      await owner.webview.postMessage({
        type: 'inlineImage',
        session: s.id,
        id: msg.id,
        index: msg.index,
        data,
      });
    return;
  }
  if (msg.type === 'reveal') {
    const item = s.items.find((i) => i.kind === 'tool' && i.id === msg.id);
    const loc = Number.isSafeInteger(msg.index) && item?.locations?.[msg.index];
    requireThat(loc, '找不到对应的工具记录。');
    const guard = () => {
      check(s, s.life.signal);
      requireThat(session === s && view?.visible, '请在原会话中打开文件。');
    };
    const { uri } = await files.resolve(s.root, loc.path, false, guard);
    guard();
    const doc = await ws.openTextDocument(uri);
    guard();
    const line = Math.max(0, Math.min((loc.line || 1) - 1, doc.lineCount - 1));
    const selection = loc.line ? new v.Range(line, 0, line, 0) : undefined;
    await w.showTextDocument(doc, { preview: true, preserveFocus: true, selection });
    return;
  }
  if (msg.type === 'approval' && msg.id === s.approval?.display.id && s.approval && view?.visible) {
    s.approval.resolve(msg.accept === true);
    s.approval = null;
    render();
    return;
  }
  if (msg.type === 'interrupt' && s.waiting && s.phase === 'connecting') {
    s.life.abort(Error('已取消等待。'));
    return;
  }
  if (
    s.delivery &&
    (msg.type === 'interrupt' ||
      (msg.type === 'cancelQueued' && s.dispatching && msg.id === s.dispatching.id))
  ) {
    s.delivery.cancelled = true;
    if (msg.type === 'cancelQueued') s.dispatching.removed = true;
    holdQueue(s);
    render();
    return;
  }
  if (msg.type === 'interrupt' && s.preparing && !s.agent?.active) {
    s.preparing.abort(Object.assign(Error('已取消发送，未提交本轮。'), { cancelled: true }));
    s.activity = '正在取消发送';
    render();
    return;
  }
  if (msg.type === 'interrupt' && s.agent?.active && !s.applying) {
    s.resumeQueue = false;
    s.activity = '正在停止';
    render();
    return s.agent.interrupt();
  }
  if (msg.type === 'stop' && !s.applying) return park(s);
  if (msg.type === 'cancelQueued' || msg.type === 'runQueued') {
    const list = s.held?.some((q) => q.id === msg.id) ? s.held : s.queue;
    const i = list.findIndex((q) => q.id === msg.id);
    if (i < 0) return;
    if (msg.type === 'runQueued' && s.phase !== 'ready') return;
    if (msg.type === 'runQueued') {
      currentRules();
      requireThat(
        !s.nativeStale && !s.saveFailed,
        '最近一轮未能保存，排队消息已暂停。请先核对当前对话和远端状态。',
      );
      requireThat(!stale(s), '规则已更新，请在新会话中重新核对消息。');
    }
    const [q] = list.splice(i, 1);
    render();
    if (msg.type === 'runQueued') return sendQueued(s, q);
    await remembered(s);
    return;
  }
  if (msg.type === 'ask') {
    requireThat(!checking && ['ready', 'running'].includes(s.phase), '当前暂时无法发送。');
    currentRules();
    requireThat(
      !s.compacting && !(s.phase === 'running' && stale(s)),
      '正在压缩或规则已更新，请等本轮结束。',
    );
    const draft = validateDraft(msg, s.refs);
    requireThat(
      !draft.images.length || s.models.find((x) => x.id === s.model)?.images !== false,
      '当前模型不支持图片，请选择其他模型。',
    );
    const command = /^\/(?:persistent|goal)(?:\s+([\s\S]*))?$/i.exec(draft.text);
    if (command) {
      requireThat(s.phase === 'ready' && !s.steering, '请在当前轮次结束后切换持续模式。');
      const target = (command[1] || '').trim();
      const toggle = /^(on|off)?$/i.test(target);
      requireThat(
        !toggle || (!draft.images.length && !draft.refs.length),
        '请将附件与具体任务一同发送。',
      );
      E.setPersistent(s, extras, target ? target.toLowerCase() !== 'off' : !s.persistent);
      if (toggle) {
        render();
        return;
      }
      draft.text = target;
    }
    if (s.phase === 'running') {
      const mode = msg.mode || preferences().follow;
      if (mode === 'steer') {
        requireThat(
          s.agent.active && !s.applying && !s.approval && !s.steering,
          '当前无法即时追加，请使用排队。',
        );
        s.steering = true;
        const turn = s.agent.active;
        try {
          const guard = () => check(s, turn.signal);
          const prompt = await withReferences(s, draft, files, guard);
          guard();
          requireThat(s.agent.active === turn, '轮次已结束。');
          await s.agent.steer(prompt, draft.images);
          if (!bound(s)) return;
          showUser(s, draft);
        } finally {
          s.steering = false;
        }
      } else {
        requireThat(s.queue.length + (s.held?.length || 0) < 20, '待发消息已满。');
        if (mode === 'interrupt') {
          requireThat(s.agent.active && !s.applying, '请等当前操作结束。');
          s.queue.unshift(draft);
          s.resumeQueue = true;
          void s.agent.interrupt();
        } else s.queue.push(draft);
      }
      s.refs = s.refs.filter((r) => !draft.refs.includes(r));
      render();
      return;
    }
    s.refs = [];
    return submit(s, draft, false, receivedAt);
  }
  if (!['draft', 'ready'].includes(s.phase) || s.applying || s.steering) return;
  if (msg.type === 'persistent') {
    E.setPersistent(s, extras, msg.enabled);
    render();
    return;
  }
  if (msg.type === 'model') {
    if (s.phase !== 'draft' && msg.model !== s.model && s.window) {
      requireThat(
        s.models.some((m) => m.id === msg.model),
        '模型不可用。',
      );
      const choice = { model: msg.model, effort: msg.effort };
      const sourceModel = s.model,
        sourceWindow = s.window,
        signal = s.life.signal;
      const go = await w.showInformationMessage(
        '当前对话使用了自选上下文。切换模型需新建对话，原记录会保留。',
        { modal: true },
        '新建对话',
      );
      if (
        go === '新建对话' &&
        s === session &&
        view?.visible &&
        bound(s) &&
        !signal.aborted &&
        !C.busy(s) &&
        !s.delivery &&
        !s.parking &&
        s.model === sourceModel &&
        s.window === sourceWindow
      ) {
        check(s, signal);
        const fork = createDraft({
          ...choice,
          ...(s.requireApproval ? { requireApproval: true } : {}),
        });
        await Promise.all([remember('selection', choice), remembered(fork)]);
      }
      return;
    }
    if (s.model !== msg.model) s.usage = null;
    E.setChoice(s, extras, msg.model, msg.effort, recall('effort:' + msg.model));
    if (s.phase === 'draft') s.window = contextValue(s.model);
    remembered(s);
    const chosen = { model: s.model, effort: s.effort };
    if (s.effort) void remember('effort:' + s.model, s.effort);
    render();
    await remember('selection', chosen);
    return;
  }
}

const protect =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      w.showErrorMessage('TunnelCodex · ' + note(e));
    }
  };
function refresh() {
  signing?.abort();
  testing?.close();
  selected = undefined;
  enabled = false;
  setup.reset(undefined);
  stop();
  vault = undefined;
  initVault = undefined;
  ruleInfo = { version: 0 };
  validation = 'idle';
  proof = undefined;
  validationEvents = [];
  try {
    selected = projectRoot(v);
  } catch {}
  const pin = setup.reset(selected);
  enabled = !!pin;
  void cmd.executeCommand('setContext', namespace + '.available', !!selected);
  void cmd.executeCommand('setContext', namespace + '.configured', enabled);
  if (enabled) {
    const next = (vault = new Vault(ctx, bindingScope(pin)));
    initVault = next
      .init({ defaults: true })
      .then(() => {
        if (vault !== next) return;
        ruleInfo = next.info();
        render();
      })
      .catch(() => {
        if (vault !== next) return;
        ruleInfo = { version: 0, error: '规则存储初始化失败。请核对本机权限和密钥。' };
        render();
      });
    initAccount = account.sync().catch(() => {
      w.showErrorMessage('无法访问本机加密存储。');
    });
  }
  render();
}
exports.activate = (context) => {
  ctx = context;
  setup = new Setup(v, ctx, { busy: () => !!signing || checking || allBusy(), render, refresh });
  const watch = setInterval(() => {
    if (!enabled) return;
    const current = setup.servers.current(selected);
    if (!current || bindingScope(current) !== bindingScope(setup.pin)) {
      refresh();
      return;
    }
    if (!vault?.key) return;
    const latest = vault.info();
    if (latest.version !== ruleInfo.version || latest.hash !== ruleInfo.hash) {
      ruleInfo = latest;
      render();
    }
  }, 4000);
  watch.unref?.();
  ctx.subscriptions.push({ dispose: () => clearInterval(watch) });
  extras = E.visibility(recall('extras'));
  account = new Account(v, ctx, (dropped) => {
    if (dropped) {
      stop();
      testing?.close();
      proof = undefined;
      validation = 'idle';
    }
    if (enabled) void beginHistory();
    render();
  });
  ctx.subscriptions.push(
    w.registerWebviewViewProvider(
      namespace + '.chat',
      {
        resolveWebviewView(target) {
          view = target;
          compactState = false;
          feed.reset();
          bindingVersion++;
          const web = target.webview;
          web.options = { enableScripts: true, localResourceRoots: [] };
          const msgs = web.onDidReceiveMessage(
            protect(async (msg) => {
              if (view !== target) return;
              if (msg?.type === 'saveRules') {
                try {
                  return await receive(msg);
                } catch (e) {
                  return web.postMessage({
                    type: 'saveError',
                    contextId: msg.contextId,
                    message: note(e),
                  });
                }
              }
              if (msg?.type !== 'ask' || typeof msg.clientId !== 'string') return receive(msg);
              let ok = false;
              try {
                ok = (await receive(msg)) !== false;
              } finally {
                const t = threads.get(msg.session);
                if (ok && t?.draft && t.draft.trim() === String(msg.text || '').trim()) {
                  t.draft = '';
                  remembered(t);
                }
                await web.postMessage({
                  type: 'ack',
                  clientId: msg.clientId,
                  session: msg.session,
                  ok,
                });
              }
            }),
          );
          const visible = target.onDidChangeVisibility(() => {
            if (view !== target) return;
            bindingVersion++;
            feed.reset();
            Live.stopWatching(session);
            render();
          });
          target.onDidDispose(() => {
            msgs.dispose();
            visible.dispose();
            if (view === target) {
              Live.stopWatching(session);
              view = null;
              feed.reset();
              renderedView = null;
            }
          });
          web.html = html();
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    ws.onDidChangeWorkspaceFolders(() => {
      try {
        const sensitive = [...threads.values()].some(
          (t) => t.approval || t.applying || t.agent?.active,
        );
        if (enabled && selected && !sensitive && projectRoot(v).toString() === selected.toString())
          return;
      } catch {}
      refresh();
    }),
    ...['setup', 'servers', 'check', 'installExecutor'].map((name) =>
      cmd.registerCommand(
        namespace + '.' + name,
        protect(() => setup.run(name)),
      ),
    ),
    cmd.registerCommand(
      namespace + '.newChat',
      protect(async () => {
        setup.requirePin();
        await cmd.executeCommand(namespace + '.chat.focus');
        if (view?.visible && renderedView === view)
          await view.webview.postMessage({ type: 'newChat' });
        else createDraft();
      }),
    ),
    cmd.registerCommand(
      namespace + '.history',
      protect(async () => {
        projectRoot(v);
        await cmd.executeCommand(namespace + '.chat.focus');
        if (view) await view.webview.postMessage({ type: 'history' });
      }),
    ),
    cmd.registerCommand(
      namespace + '.start',
      protect(() => cmd.executeCommand(namespace + '.chat.focus')),
    ),
    cmd.registerCommand(
      namespace + '.attachFile',
      protect((uri) => attach('file', uri)),
    ),
    cmd.registerCommand(
      namespace + '.attachSelection',
      protect(() => attach('editor')),
    ),
    cmd.registerCommand(
      namespace + '.connect',
      protect(async () => {
        if (!session || ['draft', 'history', 'error'].includes(session.phase)) await connect();
      }),
    ),
    cmd.registerCommand(
      namespace + '.login',
      protect(() => login()),
    ),
    cmd.registerCommand(namespace + '.logout', protect(logout)),
    cmd.registerCommand(
      namespace + '.usage',
      protect(() => account.usage()),
    ),
    cmd.registerCommand(
      namespace + '.checkPlan',
      protect(() => account.confirm()),
    ),
    cmd.registerCommand(namespace + '.diagnostics', protect(diagnostics)),
    cmd.registerCommand(namespace + '.stop', () => {
      if (session && !C.busy(session)) return park(session);
    }),
  );
  if (ws.onDidChangeConfiguration)
    ctx.subscriptions.push(
      ws.onDidChangeConfiguration((e) => {
        if (
          enabled &&
          (e.affectsConfiguration('chat.fontSize') ||
            e.affectsConfiguration('chat.editor.fontSize'))
        )
          render();
      }),
    );
  refresh();
  return Object.freeze({
    status: () => ({
      version,
      plan: account.state,
      signing: !!signing,
      validation,
      ruleVersion: ruleInfo.version,
      threadVersion: session?.ruleVersion,
      window: session?.window,
      enabled,
      connected: session?.phase === 'ready',
      resizing: !!session?.resizing,
      historyCount: [...threads.values()].filter(C.hasContent).length,
      activeCount: [...threads.values()].filter(C.busy).length,
      historyReady: !!library && !historyLoad && !historyError,
      historyLoading: !!historyLoad,
      restoreState: Recovery.status(session)?.kind,
      historySaved:
        !!session?.store &&
        !!session.durable &&
        !!session.native &&
        !session.missingNative &&
        !session.nativeStale &&
        !session.saveFailed &&
        !session.saving,
      hasDraft: [...threads.values()].some(
        (t) => !!(t.draft || t.lazy?.hasDraft || t.held?.length || t.queue.length),
      ),
      loadedHistories: [...threads.values()].filter((t) => !t.lazy && t.written).length,
      phase: session?.phase || 'offline',
      environment: session?.agent?.target?.environmentId,
      model: session?.model,
      effort: session?.persistent ? 'persistent' : session?.effort,
      sliderSteps: E.levels(
        session?.models?.find((m) => m.id === session.model),
        extras,
      ),
      extras: { ...extras },
      permission: session?.permission || 'ask',
      nextPermission: preferredPermission(session),
      models: session?.models?.length,
      visible: !!view?.visible,
      rendered: !!view && renderedView === view,
    }),
  });
};
exports.deactivate = () => {
  setup?.job?.abort();
  signing?.abort();
  testing?.close();
  clearTimeout(timer);
  cancelDelta();
  enabled = false;
  return stop();
};
