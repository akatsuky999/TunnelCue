'use strict';
const { requireThat: ok } = require('./policy');
const { validWindow } = require('./rules');
const { hasContent } = require('./conversations');

function checkCapacity(s, value, client) {
  const used = s.usage?.last?.totalTokens;
  if (used == null || used === 0) return;
  ok(Number.isSafeInteger(used) && used > 0, '无法核对当前用量，请稍后再试。');
  let limit = Math.floor(value * 0.95);
  if (!value) {
    const model = client.catalog?.find((m) => m.slug === s.model);
    const size = model?.context_window;
    const percent = model?.effective_context_window_percent ?? 95;
    if (
      Number.isSafeInteger(size) &&
      size > 0 &&
      Number.isInteger(percent) &&
      percent > 0 &&
      percent <= 100
    )
      limit = Math.floor((size * Math.min(percent, 95)) / 100);
    else if (s.window === 0 && Number.isSafeInteger(s.usage?.modelContextWindow))
      limit = s.usage.modelContextWindow;
    ok(limit > 0, '无法确认模型默认窗口，请选择明确的上下文大小。');
  }
  ok(used <= limit, '当前用量超过目标窗口的可用容量，请选择更大的窗口或先压缩上下文。');
}

function live(agent) {
  return agent && !agent.closed && !agent.active && !agent.changing && !agent.channel?.closed;
}
async function retire(agent) {
  try {
    agent?.close();
    await agent?.channel?.stopping;
  } catch {}
}

async function resizeThread(s, value, { guard, create, occupied }) {
  ok(
    Number.isInteger(occupied) && occupied >= 1 && occupied < 4,
    '切换窗口需要一个空闲执行器，请先断开一个空闲对话。',
  );
  ok(validWindow(s.model, value), '当前模型不支持此上下文大小。');
  const {
    agent: old,
    store,
    thread,
    life,
    root,
    model,
    permission,
    host,
    ruleVersion,
    rulesHash,
  } = s;
  const { grant } = old || {};
  const user = old?.channel?.info?.user;
  const pinned = [
    'agent',
    'store',
    'thread',
    'life',
    'root',
    'id',
    'model',
    'effort',
    'persistent',
    'permission',
    'requireApproval',
    'host',
    'ruleVersion',
    'rulesHash',
    'window',
  ];
  const original = pinned.map((name) => s[name]);
  const unchanged = () => {
    const result = guard();
    ok(
      result !== false &&
        !result?.then &&
        pinned.every((name, i) => s[name] === original[i]) &&
        s.applying &&
        !life.signal.aborted &&
        s.phase === 'ready' &&
        !s.deleting &&
        !s.removed &&
        !s.parking &&
        !s.steering &&
        !s.approval &&
        !s.preparing &&
        !s.compacting &&
        !s.queue?.length &&
        !s.held?.length &&
        !s.dispatching &&
        !s.delivery,
      '会话状态已变化，请先结束任务并处理待发消息。',
    );
    const info = old?.channel?.info;
    ok(
      live(old) &&
        thread &&
        old.thread === thread &&
        grant &&
        old.grant === grant &&
        host &&
        user &&
        info?.host === host &&
        info.user === user &&
        info.cwd === root.path &&
        ['ask', 'full'].includes(permission) &&
        (!s.requireApproval || permission === 'ask') &&
        old.permissions.get(thread) === permission,
      '原连接、节点或权限已改变，无法切换窗口。',
    );
  };
  unchanged();
  if (s.window === value) return false;
  if (s.saving) await s.saving;
  while (s.writing) await s.writing;
  unchanged();
  const native = s.native;
  const empty =
    !native && !old.lastCompleted && s.items.every((x) => ['info', 'error'].includes(x.kind));
  const source = () => {
    unchanged();
    ok(
      !s.saving &&
        !s.capturing &&
        !s.writing &&
        !s.saveFailed &&
        !s.missingNative &&
        !s.nativeStale &&
        !s.interrupted &&
        native === s.native &&
        (empty
          ? !old.lastCompleted && s.items.every((x) => ['info', 'error'].includes(x.kind))
          : native?.thread === thread &&
            native.turn &&
            native.turn === old.lastCompleted?.turn &&
            old.lastCompleted.thread === thread &&
            native.host === host &&
            native.user === user &&
            native.root === root.toString() &&
            native.cwd === root.path &&
            native.model === model &&
            native.rulesHash === rulesHash &&
            native.window === s.window),
      '缺少当前轮次的完整快照，或会话与备份不一致，未切换窗口。',
    );
    ok(store || !hasContent(s), '历史记录不可写，未切换窗口。');
    checkCapacity(s, value, old);
  };
  source();
  const saved = native && Object.freeze({ ...native, window: value });
  let candidate,
    closing,
    committed = false;
  const discard = () => {
    if (!committed && candidate && candidate !== old) return (closing ??= retire(candidate));
  };
  life.signal.addEventListener('abort', discard, { once: true });
  try {
    candidate = await create(saved);
    source();
    ok(candidate !== old && live(candidate) && candidate.grant === grant, '无法核实新连接的授权。');
    const info = await candidate.open();
    const nextThread = candidate.thread;
    const verified = (mode) => {
      source();
      const peer = candidate.channel?.info;
      const p = candidate.profiles?.get(nextThread);
      const entry = info?.models?.find((m) => m.id === model);
      ok(
        live(candidate) &&
          candidate.grant === grant &&
          nextThread &&
          candidate.thread === nextThread &&
          (empty
            ? !candidate.lastCompleted
            : nextThread === thread &&
              candidate.lastCompleted?.thread === thread &&
              candidate.lastCompleted.turn === native.turn) &&
          peer?.host === host &&
          peer.user === user &&
          peer.cwd === root.path &&
          info.host === host &&
          info.model === model &&
          entry &&
          (!s.effort || entry.efforts.includes(s.effort)) &&
          (!s.persistent || entry.efforts.includes('persistent')) &&
          p?.version === ruleVersion &&
          p.hash === rulesHash &&
          p.model === model &&
          p.window === value &&
          candidate.permissions.get(nextThread) === mode,
        '新连接未通过原线程、节点、模型、规则或权限核验。',
      );
      checkCapacity(s, value, candidate);
    };
    verified('ask');
    await candidate.setPermission(permission);
    verified(permission);

    const change = {
      native: saved,
      window: value,
      usage: s.usage && { ...s.usage, modelContextWindow: null },
    };
    const before = { ...s };
    async function commit() {
      const durable = store && (hasContent(s) || s.written);
      if (durable)
        ok(await store.write({ ...before, ...change }), '未能保存新的上下文设置，未切换窗口。');
      try {
        verified(permission);
      } catch (error) {
        if (durable && !s.deleting && !s.removed) {
          const restored = await store.write(before).catch(() => false);
          if (!restored) {
            s.saveFailed = true;
            throw Error('切换已停止，无法确认旧窗口设置已恢复，请核对历史记录。');
          }
        }
        throw error;
      }
      Object.assign(s, change, { agent: candidate, thread: nextThread, models: info.models });
      if (durable) s.written = hasContent(s);
      committed = true;
      s.reads.clear();
    }
    const job = commit();
    await (store ? store.track(job) : job);
    return true;
  } finally {
    life.signal.removeEventListener('abort', discard);
    if (committed) await retire(old);
    else await discard();
  }
}
module.exports = { resizeThread };
