'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Library, restore } = require('../source/conversations');
const { History } = require('../source/history');
const { profile, complete } = require('./profile-fixture');
const { until, deferred } = require('./fixture');

const root = { path: '/fixture' };
function row(i) {
  return {
    id: randomUUID(),
    schema: 1,
    title: 'private label ' + i,
    updated: i,
    lastOpened: i,
    archived: false,
    draft: 'draft ' + i,
    items: [
      { id: randomUUID(), kind: 'user', text: 'user ' + i },
      { id: randomUUID(), kind: 'assistant', text: 'private answer ' + i },
    ],
    native: { thread: randomUUID(), turn: randomUUID(), rollout: 'encrypted content ' + i },
  };
}
async function store(t, count = 5) {
  const { base, keys } = await profile(t);
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const open = () => new Library(ctx, 'synthetic', assert.fail, base);
  const writer = open();
  await writer.load(root);
  const rows = Array.from({ length: count }, (_, i) => row(i + 1));
  for (const record of rows) await writer.storage.save(record);
  return { open, rows, writer, dir: writer.storage.dir };
}
test('first scan creates only encrypted cards, keeps the original encrypted records byte-for-byte, and subsequent loads use the index', async (t) => {
  const { open, rows, dir } = await store(t);
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.chat'));
  const originals = await Promise.all(names.map(async (n) => fs.readFile(path.join(dir, n))));
  const first = open();
  const cold = await first.shelf(root);
  assert.equal(cold.length, rows.length);
  for (let i = 0; i < names.length; i++) {
    const name = path.join(dir, names[i]);
    const card = await fs.readFile(name + '.card');
    assert.equal((await fs.stat(name + '.card')).mode & 511, 384);
    assert.ok(!card.includes('private') && !card.includes('draft') && !card.includes(rows[i].id));
    assert.deepEqual(await fs.readFile(name), originals[i]);
  }
  const warm = open();
  await warm.storage.init();
  let calls = 0;
  const index = await warm.storage.list(() => {
    calls++;
    throw Error('unexpected reparse');
  });
  assert.equal(calls, 0);
  assert.equal(index.length, rows.length);
  const records = await warm.shelf(root);
  assert.deepEqual(
    records.map((x) => x.id),
    rows.map((x) => x.id).reverse(),
  );
  for (const stub of records) {
    assert.ok(stub.lazy);
    assert.equal(stub.native, undefined);
    assert.deepEqual(stub.items, []);
    assert.equal(stub.draft, '');
    assert.ok(!JSON.stringify(stub.lazy).includes('encrypted content'));
    assert.equal(await warm.write(stub), false);
  }
  const target = await warm.open(records[0]);
  assert.deepEqual(target.items, rows.at(-1).items);
  assert.equal(target.native.rollout, rows.at(-1).native.rollout);
  assert.equal(target.draft, rows.at(-1).draft);
});
test('corrupt or swapped cards rebuild from their owners and are removed on deletion', async (t) => {
  const { open, rows, dir } = await store(t, 2);
  await open().shelf(root);
  const names = (await fs.readdir(dir))
    .filter((n) => n.endsWith('.card'))
    .map((n) => path.join(dir, n));
  const copy = await fs.readFile(names[0]);
  await fs.writeFile(names[1], copy);
  await fs.writeFile(names[0], Buffer.alloc(40));
  const lib = open();
  const stubs = await lib.shelf(root);
  assert.deepEqual(
    stubs.map((x) => x.lazy.title),
    rows.map((x) => x.title).reverse(),
  );
  const s = await lib.open(stubs[1]);
  await lib.remove(s);
  assert.equal((await fs.readdir(dir)).filter((n) => n.endsWith('.card')).length, 1);
  assert.equal((await open().shelf(root)).length, 1);
});
test('lazy previews cannot overwrite newer revisions or resurrect deleted entries', async (t) => {
  const { open, writer, rows } = await store(t, 2);
  const cold = open(),
    stubs = await cold.shelf(root);
  await writer.storage.save({ ...rows[0], title: 'new title', updated: 5 });
  await writer.storage.remove(rows[1].id);
  await assert.rejects(cold.open(stubs[1]), /其他窗口/);
  await assert.rejects(cold.open(stubs[0]), /其他窗口/);
  const reloaded = await open().shelf(root);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].lazy.title, 'new title');
});
test('a cold list never grants permission to a stale card after a changed key or tampered record', async (t) => {
  const { open, writer, dir } = await store(t, 1);
  const card = await open().shelf(root);
  const file = path.join(
    dir,
    (await fs.readdir(dir)).find((x) => x.endsWith('.chat')),
  );
  const bytes = await fs.readFile(file);
  bytes[33] ^= 32;
  await fs.writeFile(file, bytes);
  await assert.rejects(writer.storage.read(card[0].id), /其他窗口/);
  const h = open().storage;
  await h.init();
  assert.equal((await h.list(() => assert.fail('must authenticate first'))).length, 0);
  assert.equal(h.warnings.length, 1);
});
test('only selected histories are resident; late loads cannot steal focus or corrupt a draft', async (t) => {
  const { boot } = await profile(t);
  const m = await boot(),
    ids = [];
  for (let n = 0; n < 7; n++) {
    if (n) await m.send('new');
    ids.push(m.state.id);
    await m.send('draft', { text: 'draft ' + n });
  }
  await m.close();
  const b = await boot();
  assert.equal(b.api.status().historyCount, 7);
  assert.equal(b.api.status().loadedHistories, 1);
  assert.equal(b.state.draft, 'draft 6');
  const read = History.prototype.read,
    gate = deferred();
  let loading = false;
  t.mock.method(History.prototype, 'read', async function (id) {
    if (id === ids[0]) {
      loading = true;
      await gate.promise;
    }
    return read.call(this, id);
  });
  const first = b.send('switch', { id: ids[0] });
  await until(() => loading);
  await b.send('switch', { id: ids[1] });
  gate.resolve();
  await first;
  assert.equal(b.state.draft, 'draft 1');
  await b.send('draft', { text: 'new draft 1' });
  for (let i = 2; i < 7; i++) await b.send('switch', { id: ids[i] });
  await until(() => b.api.status().loadedHistories <= 3);
  await b.send('switch', { id: ids[1] });
  assert.equal(b.state.draft, 'new draft 1');
  assert.equal(b.agents.length, 0);
  await b.close();
  const c = await boot();
  await c.send('switch', { id: ids[1] });
  assert.equal(c.state.draft, 'new draft 1');
});
test('renaming and archiving a cold entry preserves its complete transcript, original approval policy and native thread', async (t) => {
  const { boot } = await profile(t);
  const m = await boot();
  await m.send('permission', { mode: 'ask' });
  await m.ask();
  complete(m, 'archived reply');
  const id = m.state.id;
  await m.send('new');
  await m.send('draft', { text: 'another' });
  await m.close();
  const b = await boot();
  await b.send('rename', { id, title: 'renamed' });
  await b.send('archive', { id, value: true });
  await b.close();
  const c = await boot();
  assert.equal(c.state.threads.find((x) => x.id === id).archived, true);
  await c.send('switch', { id });
  assert.equal(c.state.title, 'renamed');
  assert.equal(c.state.permission, 'ask');
  assert.equal(c.state.items.at(-1).text, 'archived reply');
  await c.send('connect');
  assert.equal(c.agent.thread, c.agent.saved.thread);
  assert.equal(c.agent.lastMode, undefined);
});
