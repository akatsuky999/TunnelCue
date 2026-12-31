'use strict';
const { randomUUID } = require('node:crypto');
const { History } = require('./history');
const Recovery = require('./recovery');
const { requireThat: ok } = require('./policy');
const fields = [
  'id',
  'title',
  'updated',
  'lastOpened',
  'host',
  'model',
  'effort',
  'ruleVersion',
  'rulesHash',
  'window',
  'usage',
  'items',
  'native',
  'point',
  'unread',
  'pinned',
  'archived',
  'draft',
  'interrupted',
  'missingNative',
  'nativeStale',
  'requireApproval',
];
function plain(s) {
  const out = { schema: 1 };
  for (const key of fields) if (s[key] != null) out[key] = s[key];
  const incomplete = !!(s.interrupted || s.nativeStale || s.capturing || s.phase === 'running');
  const queued = !!(s.held?.length || s.dispatching || s.queue?.length);
  out.interrupted = incomplete || queued;
  if (queued && !incomplete) out.queueOnly = true;
  return out;
}
const { staged } = require('./record-codec');
function fresh(root, previous) {
  const now = Date.now();
  return {
    id: randomUUID(),
    root,
    life: new AbortController(),
    phase: 'draft',
    permission: 'ask',
    items: [],
    phases: new Map(),
    reads: new Map(),
    refs: [],
    queue: [],
    updated: now,
    lastOpened: now,
    title: '',
    draft: '',
    models: previous?.models || [],
    model: previous?.model,
    effort: previous?.effort,
  };
}
function warnInterrupted(s) {
  const warning =
    (s.nativeStale
      ? '最新快照未保存。没有自动重试，请核对恢复点。'
      : '上次连接中断或有未发送的排队消息。没有自动重试，请核对文件与作业。') +
    (s.native ? '续聊从最近保存的完整轮次开始。' : '暂无可恢复的完整轮次。');
  const last = s.items.at(-1);
  if (last?.kind !== 'info' || (last.text !== warning && !last.restoreNotice))
    s.items.push({
      id: randomUUID(),
      kind: 'info',
      restoreNotice: true,
      text: warning,
      time: Date.now(),
    });
}
function restore(root, record) {
  ok(
    record?.schema === 1 &&
      Array.isArray(record.items) &&
      record.items.every((x) => typeof x?.text === 'string' && typeof x.kind === 'string'),
    '会话记录无法识别。',
  );
  const s = Object.assign(fresh(root), plain(record), { items: [...record.items] });
  s.phase = s.native || s.items.length ? 'history' : 'draft';
  if (s.missingNative) {
    s.interrupted = true;
    s.nativeStale = true;
    if (s.native) s.missingNative = false;
  }
  if (record.queueOnly && !s.missingNative && !s.nativeStale) {
    s.interrupted = false;
    const text = '上次关闭窗口时有未发送的消息，已清除待发队列，没有自动重试。';
    if (s.items.at(-1)?.text !== text)
      s.items.push({ id: randomUUID(), kind: 'info', text, time: Date.now() });
  } else if (s.interrupted) warnInterrupted(s);
  Recovery.durable(s, record);
  return s;
}
function describe(s) {
  if (s.lazy) return s.lazy;
  const row = s.items.findLast(
    (x) => x.kind === 'user' || (x.kind === 'assistant' && x.phase !== 'commentary'),
  );
  return {
    id: s.id,
    title: s.title || s.draft?.trim().slice(0, 44) || '新对话',
    project: s.root.path,
    updated: s.updated,
    phase: s.phase,
    pinned: !!s.pinned,
    hasDraft: !!s.draft?.trim(),
    waiting: !!s.waiting,
    archived: !!s.archived,
    unread: !!s.unread,
    approval: !!s.approval,
    saveIssue: !!(s.saveFailed || s.nativeStale || s.missingNative),
    preview: (s.draft || row?.text || '').slice(0, 190).replace(/\s+/g, ' '),
  };
}
function hasContent(s) {
  if (s.lazy) return true;
  return !!(
    s.items?.length ||
    s.draft ||
    s.requireApproval ||
    s.native ||
    s.title ||
    s.pinned ||
    s.archived
  );
}
function busy(s) {
  return (
    !!s &&
    (s.phase === 'running' ||
      s.phase === 'connecting' ||
      s.applying ||
      s.recovering ||
      s.steering ||
      s.approval ||
      s.agent?.active ||
      s.deleting)
  );
}
function checkpoint(s, notify = () => {}, retry = false) {
  const { agent, thread, store } = s;
  if (!agent || !thread || s.deleting || s.removed) return Promise.resolve(false);
  const previous = s.saving?.catch(() => {});
  const mark = retry && Recovery.recapturable(s) ? s.captureRetry.mark : Recovery.marker(s);
  const expected = agent.lastCompleted?.turn;
  const localTurn = s.turnId;
  s.capturing = (s.capturing || 0) + 1;
  const capture = (async () => {
    try {
      const native = await agent.snapshot();
      ok(
        native && native.thread === thread && (!expected || expected === native.turn),
        '未获得当前线程的完整快照。',
      );
      return { native };
    } catch (error) {
      return { error };
    }
  })();
  const task = Promise.all([previous, capture]).then(async ([, result]) => {
    s.capturing--;
    if (s.removed || s.deleting || s.thread !== thread || (store && s.store !== store))
      return false;
    if (result.native) {
      if (
        retry &&
        Recovery.recapturable(s) &&
        s.captureRetry.turn === result.native.turn &&
        s.agent === agent &&
        !s.life.signal.aborted
      ) {
        s.interrupted = false;
        const info = s.items.at(-1);
        if (info?.restoreNotice) {
          info.text = '已重新取得本轮恢复点。';
          delete info.restoreNotice;
        }
      }
      s.native = result.native;
      s.point = { ...mark, turn: result.native.turn };
      s.observedBytes = Recovery.nativeBytes(result.native);
      s.verifiedPoint = false;
      s.verifyError = '';
      s.captureRetry = null;
      s.captureError = '';
      s.missingNative = false;
      s.nativeStale = false;
    } else {
      s.interrupted = true;
      s.missingNative = !s.native;
      s.nativeStale = true;
      s.captureRetry = expected
        ? { agent: new WeakRef(agent), thread, turn: expected, localTurn, mark }
        : null;
      if (Number.isSafeInteger(result.error?.nativeBytes))
        s.observedBytes = result.error.nativeBytes;
      s.captureError = String(result.error?.message || '无法读取本轮快照。').slice(0, 260);
      warnInterrupted(s);
      const message = '最新上下文保存失败，未自动重试。' + (result.error?.message || '');
      if (s.store) s.store.notify(message, s);
      else notify(message);
    }
    const written = s.store && (await s.store.write(s));
    return !!(result.native && written);
  });
  s.saving = task;
  store?.track(task);
  const finished = () => {
    if (s.saving === task) s.saving = null;
  };
  task.then(finished, finished);
  return task;
}
class Library {
  #deferred = new WeakMap();
  constructor(ctx, scope, notify, base) {
    this.storage = new History(ctx, scope, base);
    this.notify = notify;
    this.pending = new Set();
  }
  async shelf(root, preserve) {
    if (!preserve) await this.storage.init();
    const cards = await this.storage.list((data) => {
      const preview = describe(restore(root, data));
      return { ...preview, lastOpened: data.lastOpened || data.updated };
    }, preserve);
    if (this.storage.warnings.length) this.notify(this.storage.warnings[0]);
    return cards.map((card) => this.stub(root, card));
  }
  stub(root, card) {
    const { id, updated, lastOpened, archived, pinned } = card;
    return Object.assign(fresh(root), {
      id,
      updated,
      lastOpened,
      archived,
      pinned,
      phase: 'history',
      store: this,
      written: true,
      lazy: { ...card, project: root.path },
    });
  }
  async open(stub) {
    ok(stub.lazy && stub.store === this, '会话归属已更改。');
    const record = await this.storage.read(stub.id);
    const s = restore(stub.root, record);
    s.store = this;
    s.written = true;
    s.recordBytes = this.storage.recordBytes(s.id);
    return s;
  }
  async load(root) {
    await this.storage.init();
    const records = await this.storage.list(),
      result = [];
    for (const record of records) {
      try {
        const s = restore(root, record);
        s.recordBytes = this.storage.recordBytes?.(s.id);
        result.push(s);
      } catch {
        this.notify('有无法识别的会话，已保留原文件。');
      }
    }
    if (this.storage.warnings?.length) this.notify(this.storage.warnings[0]);
    return result;
  }
  track(work) {
    this.pending.add(work);
    work.then(
      () => this.pending.delete(work),
      () => this.pending.delete(work),
    );
    return work;
  }
  async flush() {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
    await this.storage.flush();
  }
  remember(s) {
    if (s.lazy || s.deleting || s.removed || s.store !== this) return Promise.resolve(false);
    const waiting = this.#deferred.get(s);
    if (!waiting && !s.writing) return this.write(s);
    const data = staged(plain(s));
    if (waiting) {
      waiting.data = data;
      return waiting.job;
    }
    const entry = { data };
    this.#deferred.set(s, entry);
    entry.job = this.track(
      s.writing.then(() => {
        if (entry.covered) return entry.covered;
        this.#deferred.delete(s);
        if (s.lazy || s.deleting || s.removed || s.store !== this) return false;
        return this.#commit(s, entry.data);
      }),
    );
    return entry.job;
  }
  write(s) {
    if (s.lazy || s.deleting || s.removed || s.store !== this) return Promise.resolve(false);
    const waiting = this.#deferred.get(s);
    const job = this.#commit(s, plain(s));
    if (waiting) {
      this.#deferred.delete(s);
      waiting.data = null;
      waiting.covered = job;
    }
    return job;
  }
  #commit(s, data) {
    const empty = !hasContent(data);
    if (empty && !s.written && !s.writing && !s.saveFailed) return Promise.resolve(true);
    const revision = (s.saveSerial = (s.saveSerial || 0) + 1);
    const job = (async () => {
      try {
        if (empty) await this.storage.remove(s.id, { reusable: true });
        else await this.storage.save(data);
        if (revision > (s.committedSerial || 0)) {
          s.committedSerial = revision;
          s.written = !empty;
          Recovery.durable(s, data, this.storage.recordBytes?.(s.id));
        }
        if (revision === s.saveSerial) {
          s.saveError = '';
          s.attemptBytes = undefined;
        }
        return true;
      } catch (e) {
        if (revision === s.saveSerial) {
          if (Number.isSafeInteger(e.recordBytes)) s.attemptBytes = e.recordBytes;
          s.saveError = String(e.message || '本地写入失败。').slice(0, 260);
          this.notify('对话未能保存。' + s.saveError, s);
        }
        return false;
      }
    })();
    s.writing = job;
    job.then((saved) => {
      if (s.writing !== job) return;
      s.writing = null;
      s.saveFailed = !saved;
    });
    return this.track(job);
  }
  checkpoint(s) {
    return s.store === this ? checkpoint(s) : Promise.resolve(false);
  }
  remove(s) {
    return this.track(this.#remove(s));
  }
  async #remove(s) {
    ok(!s.deleting && !s.removed && s.store === this, '对话已删除或归属已更改。');
    s.deleting = true;
    try {
      if (s.saving) await s.saving;
      if (s.writing) await s.writing;
      if (s.written) await this.storage.remove(s.id);
      s.removed = true;
    } finally {
      s.deleting = false;
    }
  }
}
module.exports = { fresh, restore, describe, hasContent, busy, checkpoint, Library };
