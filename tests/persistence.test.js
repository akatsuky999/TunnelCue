'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const C = require('../source/conversations');

const root = { path: '/synthetic/project' };
function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function fixture() {
  const writes = [],
    notices = [],
    hold = gate();
  const store = new C.Library({}, 'synthetic', (msg) => notices.push(msg), os.tmpdir());
  store.storage = {
    save(data) {
      writes.push(JSON.parse(JSON.stringify(data)));
      return hold.promise;
    },
    async remove(id, options) {
      writes.push({ id, options });
    },
    async flush() {},
  };
  const fresh = () => Object.assign(C.fresh(root), { store, draft: 'first', thread: 'fixture' });
  return { store, writes, notices, hold, fresh, s: fresh() };
}

test('a burst keeps one in-flight and one latest revision per conversation', async () => {
  const { store, s, fresh, hold, writes } = fixture();
  s.native = { rollout: 'x'.repeat(128 * 1024), turn: 'old' };
  s.items.push({ kind: 'user', text: 'before', attachments: ['a.txt'] });
  const first = store.remember(s);
  const edits = [];
  for (let i = 0; i < 20; i++) {
    s.draft = 'draft-' + i;
    s.items[0].text = 'row-' + i;
    edits.push(store.remember(s));
  }
  assert.equal(new Set(edits).size, 1);
  assert.equal(writes.length, 1);
  const other = fresh();
  const independent = store.remember(other);
  assert.equal(writes[1].id, other.id);
  s.items[0].text = 'not submitted';
  s.items[0].attachments.push('late.txt');
  s.native.turn = 'not submitted';
  s.draft = 'not submitted';
  const flush = store.flush();
  hold.release();
  await flush;
  assert.ok((await Promise.all([first, ...edits, independent])).every(Boolean));
  assert.deepEqual(
    writes.map((x) => x.draft),
    ['first', 'first', 'draft-19'],
  );
  assert.equal(writes[2].items[0].text, 'row-19');
  assert.deepEqual(writes[2].items[0].attachments, ['a.txt']);
  assert.equal(writes[2].native.turn, 'old');
  assert.equal(store.pending.size, 0);
});

test('an explicit checkpoint supersedes pending edits without replaying an older snapshot', async () => {
  const { store, s, hold, writes } = fixture();
  const first = store.remember(s);
  s.draft = 'earlier';
  const superseded = store.remember(s);
  s.agent = { snapshot: async () => ({ thread: s.thread, turn: 'new' }) };
  s.draft = 'checkpoint';
  const checkpoint = store.checkpoint(s);
  await tick();
  assert.equal(writes[1].native.turn, 'new');
  s.draft = 'after';
  const after = store.remember(s);
  hold.release();
  assert.deepEqual(await Promise.all([first, superseded, checkpoint, after]), [
    true,
    true,
    true,
    true,
  ]);
  await store.flush();
  assert.deepEqual(
    writes.map((x) => x.draft),
    ['first', 'checkpoint', 'after'],
  );
  assert.equal(writes.at(-1).native.turn, 'new');
});

test('remove cancels the pending edit, awaits the in-flight save and participates in flush', async () => {
  const { store, s, hold, writes } = fixture();
  const deletion = gate();
  const remove = store.storage.remove;
  store.storage.remove = async (...args) => {
    await remove(...args);
    await deletion.promise;
  };
  const first = store.remember(s);
  s.draft = 'drop this';
  const pending = store.remember(s);
  const removed = store.remove(s);
  let flushed = false;
  const flush = store.flush().then(() => {
    flushed = true;
  });
  assert.equal(await store.remember(s), false);
  hold.release();
  await tick();
  assert.equal(await first, true);
  assert.equal(await pending, false);
  assert.equal(flushed, false);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], { id: s.id, options: undefined });
  deletion.release();
  await Promise.all([removed, flush]);
  assert.equal(s.removed, true);
  assert.equal(await store.write(s), false);
  assert.equal(await store.remember(s), false);
});

test('a deferred revision cannot cross a library change', async () => {
  const { store, s, writes, hold } = fixture();
  const first = store.remember(s);
  s.draft = 'old account';
  const pending = store.remember(s);
  s.store = fixture().store;
  hold.release();
  assert.equal(await first, true);
  assert.equal(await pending, false);
  assert.equal(writes.length, 1);
  await assert.rejects(store.remove(s), /归属/);
});

test('a failed trailing write reports failure and does not block a later explicit retry', async () => {
  const { store, s, notices, hold, writes } = fixture();
  const original = store.storage.save;
  const first = store.remember(s);
  store.storage.save = async () => {
    throw Error('synthetic disk error');
  };
  s.draft = 'retry';
  const pending = store.remember(s);
  hold.release();
  assert.equal(await first, true);
  assert.equal(await pending, false);
  assert.equal(s.saveFailed, true);
  assert.match(notices[0], /synthetic disk error/);
  store.storage.save = original;
  assert.equal(await store.write(s), true);
  assert.equal(s.saveFailed, false);
  assert.equal(writes.at(-1).draft, 'retry');
});

test('failed captures mark the older snapshot stale, then a valid capture clears the marker', async () => {
  const { store, s, hold, writes } = fixture();
  hold.release();
  s.native = { thread: s.thread, turn: 'prior' };
  s.agent = { snapshot: async () => null };
  assert.equal(await store.checkpoint(s), false);
  assert.equal(s.nativeStale, true);
  assert.equal(s.missingNative, false);
  const restored = C.restore(root, writes.at(-1));
  assert.equal(restored.native.turn, 'prior');
  assert.equal(restored.nativeStale, true);
  assert.equal(restored.interrupted, true);
  s.agent.snapshot = async () => ({ thread: s.thread, turn: 'current' });
  assert.equal(await store.checkpoint(s), true);
  assert.equal(s.nativeStale, false);
  assert.equal(writes.at(-1).nativeStale, false);
  assert.equal(writes.at(-1).native.turn, 'current');
});

test('encrypted restart preserves only a handoff warning and the approval opt-out, never queued actions', async (t) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-test-synthetic-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const keys = new Map();
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const open = () => new C.Library(ctx, 'fixture', assert.fail, temp);
  const store = open();
  await store.load(root);
  const s = Object.assign(C.fresh(root), { store, draft: 'first' });
  store.remember(s);
  s.draft = '';
  store.remember(s);
  await store.flush();
  assert.deepEqual(await open().load(root), []);
  s.draft = 'new';
  store.remember(s);
  s.permission = 'full';
  s.requireApproval = true;
  s.dispatching = { text: 'never replay' };
  s.refs = [{ snippet: 'never copy' }];
  store.remember(s);
  await store.flush();
  const [disk] = await store.storage.list();
  assert.equal(disk.interrupted, true);
  assert.equal(disk.requireApproval, true);
  for (const key of ['dispatching', 'refs', 'permission', 'queue', 'held']) {
    assert.equal(Object.hasOwn(disk, key), false);
  }
  const [restored] = await open().load(root);
  assert.equal(restored.draft, 'new');
  assert.equal(restored.permission, 'ask');
  assert.deepEqual(restored.queue, []);
  assert.match(restored.items.at(-1).text, /没有自动重试/);
});
