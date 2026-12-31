'use strict';
const { requireThat: ok } = require('./policy');
const MiB = 1024 * 1024;
const nativeLimit = 128 * MiB,
  recordLimit = 256 * MiB;

const validBytes = (n) => Number.isSafeInteger(n) && n >= 0;
function nativeBytes(snapshot) {
  if (!snapshot) return;
  if (validBytes(snapshot.bytes)) return snapshot.bytes;
  const b64 = snapshot.rollout;
  if (
    snapshot.format !== 'codex-native-1' ||
    typeof b64 !== 'string' ||
    b64.length < 24 ||
    b64.length % 4
  )
    return;
  const tail = Buffer.from(b64.slice(-12), 'base64');
  if (tail.length < 4) return;
  const n = tail.readUInt32LE(tail.length - 4);
  if (n > 0 && n <= nativeLimit) return n;
}
function rounds(items) {
  let n = 0,
    last;
  for (const item of items)
    if (item.kind === 'user') {
      if (!item.turnId || last !== item.turnId) n++;
      last = item.turnId;
    }
  return n;
}
function marker(s) {
  return { number: rounds(s.items), at: Date.now(), row: s.items.at(-1)?.id };
}
function durable(s, data, bytes) {
  const native = data.native;
  s.durable = native
    ? {
        point: data.point?.turn === native.turn ? data.point : undefined,
        thread: native.thread,
        turn: native.turn,
        sourceBytes: nativeBytes(native),
      }
    : null;
  s.recordBytes = bytes;
}
function level(bytes, max) {
  if (!validBytes(bytes)) return 0;
  return bytes >= max ? 3 : bytes >= max * 0.95 ? 2 : bytes >= max * 0.8 ? 1 : 0;
}
function recapturable(s) {
  const retry = s.captureRetry;
  const a = s.agent;
  return !!(
    s.nativeStale &&
    retry &&
    a &&
    a === retry.agent.deref() &&
    !a.closed &&
    s.thread === retry.thread &&
    s.turnId === retry.localTurn &&
    a.lastCompleted?.turn === retry.turn &&
    a.lastCompleted?.thread === retry.thread
  );
}
function status(s, busy = false) {
  if (!s || s.lazy) return;
  const saved = s.durable;
  const m = saved?.point;
  const source = s.observedBytes ?? nativeBytes(s.native) ?? saved?.sourceBytes;
  const record = s.attemptBytes ?? s.recordBytes;
  const severity = Math.max(level(source, nativeLimit), level(record, recordLimit));
  const hasWork = !!(s.native || s.items.length || s.draft || s.queue.length || s.held?.length);
  if (!hasWork && !s.saveFailed && !s.missingNative && !s.nativeStale) return;
  const risk = !!(s.interrupted || s.missingNative || s.nativeStale);
  const isSaving = !!(s.saving || s.capturing || s.writing);
  const paused = (s.held?.length || 0) + (s.queue?.length || 0) + (s.dispatching ? 1 : 0);
  const failed = !!s.saveFailed;
  const retryCapture = recapturable(s);
  const kind = failed
    ? 'saveFailed'
    : s.nativeStale || s.missingNative
      ? 'stale'
      : !s.store
        ? 'memory'
        : s.interrupted
          ? 'review'
          : s.recovering
            ? 'checking'
            : isSaving
              ? 'saving'
              : saved
                ? 'saved'
                : 'none';
  const same = !!(
    saved &&
    s.native &&
    saved.thread === s.native.thread &&
    saved.turn === s.native.turn
  );
  const safe = !(
    busy ||
    s.deleting ||
    s.parking ||
    s.delivery ||
    s.steering ||
    s.resizing ||
    s.recovering ||
    s.saving ||
    s.capturing
  );
  const restored = !!(
    s.agent &&
    !s.agent.closed &&
    s.phase === 'ready' &&
    s.thread === saved?.thread &&
    s.agent.lastCompleted?.turn &&
    s.agent.lastCompleted.turn === saved?.turn
  );
  return {
    kind,
    source,
    record,
    nativeLimit,
    recordLimit,
    severity,
    paused,
    number: m?.number,
    at: m?.at,
    saved: !!saved,
    running: s.phase === 'running',
    pending: !!s.recovering,
    verified: !!s.verifiedPoint && same && !failed,
    canVerify: safe && !s.writing && !!s.store && same && !failed,
    canRetry: safe && !!s.store && (failed || retryCapture),
    canResume: safe && !!s.native && !failed && ['error', 'history'].includes(s.phase),
    canReview: safe && same && risk && restored && !failed && !paused,
    canHandoff: safe && hasWork && !paused,
    reason: s.verifyError || s.saveError || s.captureError || '',
    memory: !s.store,
  };
}
function warning(c) {
  if (!c) return '';
  if (c.kind === 'saveFailed')
    return c.saved ? '本次保存失败，旧恢复点仍保留。' : '本次保存失败，当前对话尚无可用恢复点。';
  if (c.kind === 'stale')
    return c.saved ? '最近一轮未保存，只能恢复到上次保存的位置。' : '还没有可用的完整恢复点。';
  if (c.kind === 'memory') return '历史暂不可用，当前内容只在内存中。';
  if (c.kind === 'review') return '上次执行结果待核对，没有重发任务。';
  if (c.reason) return '恢复点核对异常，请检查本机记录。';
  if (c.severity >= 3) return '已达到本机会话容量上限，请交接到新对话。';
  if (c.severity === 2) return '本机会话容量即将用尽，建议尽快交接。';
  if (c.severity === 1) return '本机会话已使用 80% 以上，建议准备交接。';
  return '';
}
async function verify(s) {
  const stored = await s.store.storage.read(s.id);
  const { native: n } = stored;
  ok(
    n &&
      s.native &&
      n.thread === s.native.thread &&
      n.turn === s.native.turn &&
      n.checksum === s.native.checksum &&
      n.root === s.root.toString() &&
      n.host === s.native.host &&
      n.cwd === s.root.path &&
      n.rulesHash === stored.rulesHash &&
      n.window === s.native.window &&
      n.model === s.native.model,
    '磁盘记录与当前恢复点不一致，未改动历史。',
  );
  const bytes = await require('./rollout').verify(n);
  return { bytes, turn: n.turn, thread: n.thread };
}
function handoff(s) {
  const jobs = new Set(),
    files = new Set();
  for (let i = s.items.length - 1; i >= 0 && (jobs.size < 8 || files.size < 12); i--) {
    const row = s.items[i];
    if (row.kind !== 'tool') continue;
    if (jobs.size < 8 && /^[0-9]{1,24}$/.test(row.job || '')) jobs.add(row.job);
    if (row.tool === 'edit' && !row.warning)
      for (const loc of row.locations || []) {
        if (files.size >= 12) break;
        try {
          const path = loc?.path;
          if (
            typeof path === 'string' &&
            path.length <= 220 &&
            require('./policy').parts(path).length
          )
            files.add(path);
        } catch {}
      }
  }
  return [
    '请在当前项目继续工作。先核对状态，未确认前不要重复执行命令、提交或取消作业。',
    '目标（请补充）',
    '已完成的工作（请补充）',
    jobs.size ? '待核对的 Slurm 作业号：' + [...jobs].join('、') : '',
    files.size
      ? '上次修改过的文件（只作路径参考）\n' +
        [...files].map((x) => '  ' + JSON.stringify(x)).join('\n')
      : '',
    '下一步（请补充）',
  ]
    .filter(Boolean)
    .join('\n\n');
}
module.exports = {
  marker,
  nativeBytes,
  durable,
  status,
  warning,
  level,
  verify,
  handoff,
  nativeLimit,
  recordLimit,
  recapturable,
};
