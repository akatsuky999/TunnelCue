'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { History } = require('../source/history');
const C = require('../source/conversations');

const scope = 'test-authority/test-account/project/example A';
const id = () => crypto.randomUUID();
const row = (fields = {}) => ({
  id: id(),
  updated: Date.now(),
  title: 'Synthetic project 101',
  items: [{ kind: 'assistant', text: 'private sample 123' }],
  ...fields,
});
async function setup(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-test-history-'));
  t.after(async () => fs.rm(temp, { recursive: true, force: true }));
  const keys = new Map();
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const open = (s = scope, base = temp) => new History(ctx, s, base).init();
  return { ctx, open, keys, temp };
}
const records = async (h) =>
  (await fs.readdir(h.dir)).filter((n) => n.endsWith('.chat')).map((n) => path.join(h.dir, n));
test('history survives restart including native context and Unicode, no plaintext metadata, scoped accounts', async (t) => {
  const { open, keys } = await setup(t);
  const h = await open(),
    a = row({
      updated: 100,
      draft: '待续草稿',
      rollout: crypto.randomBytes(64000).toString('base64'),
    }),
    b = row({ updated: 200 });
  await Promise.all([h.save(a), h.save(b)]);
  const disk = await records(h);
  assert.equal(disk.length, 2);
  assert.equal((await fs.stat(h.dir)).mode & 0o777, 0o700);
  for (const file of disk) {
    const data = await fs.readFile(file);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.ok(!file.includes(a.id) && !file.includes(b.id));
    for (const text of [
      a.title,
      a.id,
      b.id,
      a.draft,
      a.rollout.slice(0, 96),
      a.items[0].text,
      ...keys.values(),
    ])
      assert.ok(!data.includes(text));
  }
  const restored = await open();
  assert.deepEqual(await restored.list(), [b, a]);
  assert.deepEqual(restored.warnings, []);
  for (const different of ['another user', 'another project', 'another authority']) {
    const foreign = await open(different);
    assert.deepEqual(await foreign.list(), []);
    await foreign.save({ ...a, draft: 'independent' });
  }
  assert.deepEqual(await restored.list(), [b, a]);
});
test('first initialization and saves across concurrent windows serialize; no lost updates or resurrection', async (t) => {
  const { open, keys } = await setup(t);
  const [a, b, c] = await Promise.all([open(), open(), open()]);
  assert.equal(keys.size, 1);
  const x = row({ updated: 5 }),
    y = row({ updated: 9 });
  await Promise.all([a.save(x), b.save(y)]);
  const before = await c.list();
  assert.deepEqual(before, [y, x]);
  await assert.rejects(b.save(x), /其他窗口/);
  await a.save({ ...x, updated: 6, title: 'winning edit' });
  await assert.rejects(c.save({ ...x, updated: 8, title: 'stale edit' }), /其他窗口/);
  await assert.rejects(c.remove(x.id), /其他窗口/);
  await assert.rejects(a.save(x), /其他窗口/);
  await b.remove(y.id);
  await assert.rejects(c.save({ ...y, updated: 10 }), /其他窗口/);
  await assert.rejects(b.save(y), /其他窗口/);
  assert.deepEqual(await (await open()).list(), [{ ...x, updated: 6, title: 'winning edit' }]);
});
test('same millisecond writes snapshot at submission, flush is a barrier, remove leaves no payload', async (t) => {
  const { open } = await setup(t),
    h = await open(),
    snap = row({ updated: 1, draft: 'one' });
  const first = h.save(snap);
  snap.draft = 'two';
  const second = h.save(snap);
  snap.draft = 'mutated';
  await h.flush();
  assert.deepEqual(await (await open()).list(), [{ ...snap, draft: 'two' }]);
  await Promise.all([first, second]);
  const last = h.save(snap),
    removed = h.remove(snap.id);
  await Promise.all([last, removed]);
  assert.deepEqual(await (await open()).list(), []);
  assert.equal((await records(h)).length, 0);
});
test('tampered files stay on disk without hiding healthy records; swapped ciphertext cannot be replayed under another name', async (t) => {
  const { open } = await setup(t),
    h = await open(),
    a = row(),
    b = row(),
    c = row();
  await h.save(a);
  const [afile] = await records(h);
  await h.save(b);
  const bfile = (await records(h)).find((n) => n !== afile);
  await h.save(c);
  const bytes = await fs.readFile(afile);
  await fs.writeFile(bfile, bytes);
  bytes[32] ^= 0xa5;
  await fs.writeFile(afile, bytes);
  const reopened = await open();
  assert.deepEqual(await reopened.list(), [c]);
  assert.equal(reopened.warnings.length, 2);
  await assert.rejects(reopened.save(a));
  await assert.rejects(h.save(a));
  assert.equal((await records(h)).length, 3);
  assert.deepEqual(await fs.readFile(afile), bytes);
});
test('dropped or replaced SecretStorage key cannot corrupt existing history', async (t) => {
  const { open, keys } = await setup(t),
    h = await open(),
    a = row();
  await h.save(a);
  const saved = keys.get(h.name);
  keys.clear();
  await assert.rejects(open(), /密钥/);
  assert.equal(keys.size, 0);
  await assert.rejects(h.remove(a.id), /密钥/);
  keys.set(h.name, crypto.randomBytes(32).toString('base64'));
  await assert.rejects(open(), /校验/);
  await assert.rejects(h.save(row()), /密钥/);
  keys.set(h.name, saved);
  assert.deepEqual(await (await open()).list(), [a]);
});
test('unsafe files, directories and non-UUID requests fail closed', async (t) => {
  const { open, temp } = await setup(t),
    h = await open(),
    a = row();
  await h.save(a);
  for (const x of ['../other', '', 1, 'file:///unsafe', null]) {
    await assert.rejects(h.save({ ...a, id: x }));
    await assert.rejects(h.remove(x));
  }
  const [file] = await records(h);
  await fs.chmod(file, 0o644);
  assert.deepEqual(await h.list(), []);
  assert.equal(h.warnings.length, 1);
  await fs.chmod(file, 0o600);
  const outside = path.join(temp, 'original');
  await fs.rename(file, outside);
  await fs.symlink(outside, file);
  await assert.rejects(h.save(a));
  assert.deepEqual(await h.list(), []);
  await assert.rejects(h.remove(a.id));
  await fs.unlink(file);
  await fs.link(outside, file);
  assert.deepEqual(await h.list(), []);
  const link = path.join(temp, 'symlink-home');
  await fs.symlink(temp, link);
  await assert.rejects(open('bad', link), /符号链接/);
  const replaced = h.dir + '.bak';
  await fs.rename(h.dir, replaced);
  await fs.symlink(replaced, h.dir);
  await assert.rejects(h.save(a));
  await assert.rejects(h.list());
});
test('abandoned writer gate and orphaned encrypted temp file are recovered on startup', async (t) => {
  const { open } = await setup(t),
    h = await open(),
    a = row();
  await h.save(a);
  const old = path.join(h.dir, '.writer'),
    tmp = path.join(h.dir, '.pending-' + 'f'.repeat(32));
  await fs.mkdir(old, { mode: 0o700 });
  await fs.writeFile(path.join(old, '2147483646-' + 'a'.repeat(32)), '', { mode: 0o600 });
  await fs.writeFile(tmp, crypto.randomBytes(48), { mode: 0o600 });
  const fresh = await open();
  assert.deepEqual(await fresh.list(), [a]);
  await assert.rejects(fs.stat(tmp), { code: 'ENOENT' });
  await assert.rejects(fs.stat(old), { code: 'ENOENT' });
});
test('clearing and resuming the same unsent draft is safe even when a stale window has it open', async (t) => {
  const { open } = await setup(t),
    h = await open(),
    stale = await open(),
    a = row({ items: [], draft: 'draft A' });
  await h.save(a);
  await stale.list();
  await h.remove(a.id, { reusable: true });
  assert.deepEqual(await (await open()).list(), []);
  await assert.rejects(stale.save(a), /其他窗口/);
  const b = { ...a, draft: 'draft B' };
  await h.save(b);
  await assert.rejects(stale.remove(a.id), /其他窗口/);
  assert.deepEqual(await (await open()).list(), [b]);
});

async function conversation(t) {
  const { ctx, temp, open } = await setup(t);
  const notices = [];
  const root = { path: '/synthetic/project' };
  const library = () => new C.Library(ctx, scope, (text) => notices.push(text), temp);
  const store = library();
  await store.load(root);
  const s = Object.assign(C.fresh(root), {
    phase: 'ready',
    store,
    thread: id(),
    items: [{ kind: 'user', text: 'Synthetic action' }],
  });
  const snapshot = (turn) => ({ thread: s.thread, turn, rollout: 'fixture-' + turn });
  return { s, store, notices, snapshot, open, restart: () => library().load(root) };
}

test('older records with failed last snapshots recover only the earlier native thread', async (t) => {
  const { open, restart, snapshot } = await conversation(t);
  const disk = await open();
  const saved = snapshot('completed');
  const legacy = row({
    schema: 1,
    updated: 2,
    native: saved,
    items: [{ kind: 'user', text: 'incomplete work' }],
    draft: 'unsent',
    requireApproval: true,
    missingNative: true,
    interrupted: false,
    permission: 'full',
    approval: { id: 'expired' },
    queue: [{ text: 'never replay' }],
  });
  await disk.save(legacy);
  await disk.save({ ...legacy, id: id(), updated: 1, native: null });
  const [restored, incomplete] = await restart();
  assert.equal(restored.id, legacy.id);
  assert.deepEqual(restored.native, saved);
  assert.equal(restored.missingNative, false);
  assert.equal(restored.interrupted, true);
  assert.equal(restored.draft, 'unsent');
  assert.equal(restored.requireApproval, true);
  assert.equal(restored.permission, 'ask');
  assert.deepEqual(restored.queue, []);
  assert.equal(restored.approval, undefined);
  assert.equal(restored.agent, undefined);
  assert.match(restored.items.at(-1).text, /没有自动重试.*最近保存的完整轮次/);
  assert.equal(incomplete.missingNative, true);
  assert.equal(incomplete.native, undefined);
  assert.match(incomplete.items.at(-1).text, /暂无可恢复/);
  assert.deepEqual((await (await open()).list())[0], legacy);
});

test('null, mismatched and failed captures never overwrite a completed snapshot or report success', async (t) => {
  const { s, store, notices, snapshot, restart } = await conversation(t);
  const saved = snapshot('first');
  s.agent = { snapshot: async () => saved };
  assert.equal(await store.checkpoint(s), true);
  for (const capture of [
    async () => null,
    async () => ({ ...saved, thread: id() }),
    () => {
      throw Error('fixture unavailable');
    },
  ]) {
    s.agent.snapshot = capture;
    assert.equal(await C.checkpoint(s), false);
    assert.equal(s.missingNative, false);
    assert.equal(s.interrupted, true);
    assert.equal(s.native, saved);
  }
  const [copy] = await restart();
  assert.deepEqual(copy.native, saved);
  assert.equal(copy.interrupted, true);
  assert.equal(copy.items.filter((x) => x.kind === 'info').length, 1);
  assert.equal(notices.length, 3);
});

test('out-of-order snapshots commit in request order and preserve interruption raised while saving', async (t) => {
  const { s, store, snapshot, restart } = await conversation(t);
  const captures = [];
  s.agent = { snapshot: () => new Promise((resolve) => captures.push(resolve)) };
  const first = store.checkpoint(s);
  const last = store.checkpoint(s);
  assert.equal(captures.length, 2);
  assert.equal(s.saving, last);
  const flushed = store.flush();
  captures[1](snapshot('second'));
  s.draft = 'saved during capture';
  assert.equal(await store.write(s), true);
  const [partial] = await restart();
  assert.equal(partial.interrupted, true);
  assert.equal(partial.native, undefined);
  s.interrupted = true;
  captures[0](snapshot('first'));
  await flushed;
  assert.deepEqual(await Promise.all([first, last]), [true, true]);
  assert.equal(s.saving, null);
  assert.equal(s.interrupted, true);
  const [copy] = await restart();
  assert.equal(copy.draft, s.draft);
  assert.deepEqual(copy.native, snapshot('second'));
  assert.equal(copy.interrupted, true);
});

test('disk failure preserves the last durable thread, exposes failure and permits a safe retry', async (t) => {
  const { s, store, snapshot, restart, notices } = await conversation(t);
  s.agent = { snapshot: async () => snapshot('first') };
  assert.equal(await C.checkpoint(s), true);
  s.agent.snapshot = async () => snapshot('second');
  const save = store.storage.save;
  store.storage.save = async () => {
    throw Error('synthetic disk full');
  };
  assert.equal(await C.checkpoint(s), false);
  assert.equal(s.saveFailed, true);
  assert.equal(s.native.turn, 'second');
  assert.match(notices.at(-1), /synthetic disk full/);
  assert.equal((await restart())[0].native.turn, 'first');
  store.storage.save = save;
  assert.equal(await store.write(s), true);
  assert.equal(s.saveFailed, false);
  assert.equal((await restart())[0].native.turn, 'second');
});

test('when local history is unavailable a complete checkpoint still survives in memory', async (t) => {
  const { s, store, snapshot, restart } = await conversation(t);
  s.store = null;
  s.agent = { snapshot: async () => snapshot('memory') };
  assert.equal(await C.checkpoint(s), false);
  assert.equal(s.native.turn, 'memory');
  assert.equal(s.missingNative, false);
  assert.deepEqual(await restart(), []);
  s.store = store;
  assert.equal(await store.write(s), true);
  assert.equal((await restart())[0].native.turn, 'memory');
});

test('deleting a session with an outstanding capture cannot resurrect it', async (t) => {
  const { s, store, snapshot, restart } = await conversation(t);
  await store.write(s);
  let settle;
  s.agent = {
    snapshot: () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  };
  const pending = C.checkpoint(s);
  const removed = store.remove(s);
  settle(snapshot('late'));
  await removed;
  assert.equal(await pending, false);
  assert.equal(s.removed, true);
  assert.deepEqual(await restart(), []);
});
