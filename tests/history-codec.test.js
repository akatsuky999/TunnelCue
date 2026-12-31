'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const { large, staged, checkBytes, encode } = require('../source/record-codec');
const { History } = require('../source/history');
const { profile } = require('./profile-fixture');
const { until } = require('./fixture');

function sample(fields) {
  return { id: randomUUID(), updated: 22, schema: 1, title: 'synthetic heading', ...fields };
}
async function roundtrip(data, max = 64 * 1024 * 1024) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const writer = createCipheriv('aes-256-gcm', key, iv);
  const { body, bytes } = await encode(staged(data), writer, max);
  const reader = createDecipheriv('aes-256-gcm', key, iv);
  reader.setAuthTag(writer.getAuthTag());
  const raw = inflateRawSync(Buffer.concat([reader.update(Buffer.concat(body)), reader.final()]));
  assert.equal(raw.length, bytes);
  const restored = JSON.parse(raw);
  assert.deepEqual(restored, JSON.parse(JSON.stringify(data)));
}
test('streamed v1 codec round-trips escaped fields, Unicode split across boundaries and legacy native shapes', async () => {
  const cap = 128 * 1024;
  for (const record of [
    sample({ items: [], native: { rollout: 'abc' } }),
    sample({ items: null, native: null }),
    sample({
      items: [
        { kind: 'assistant', text: '\0中文☁️'.repeat(12000) },
        { kind: 'info', text: '🧠' },
      ],
    }),
    sample({
      items: [{ kind: 'user', text: 'quote " sample \\' }],
      native: {
        rollout: 'a'.repeat(cap - 1) + '😃汉字\n"\\\u0000\ud800'.repeat(4096),
        other: 23,
        hidden: undefined,
      },
    }),
    sample({
      items: [{ kind: 'plan', text: 'test', steps: [{ step: '第一步', status: 'pending' }] }],
      native: { rollout: randomBytes(cap * 4).toString('base64') },
    }),
  ])
    await roundtrip(record);
});
test('oversize stream aborts before publication; size is checked in UTF8 bytes', async () => {
  const m = sample({ items: [{ text: '中'.repeat(1500) }] });
  await assert.rejects(roundtrip(m, 3000), (e) => e.recordBytes > 3000);
  assert.throws(() => checkBytes(256 * 1024 * 1024 + 1, 256 * 1024 * 1024), /256 MiB/);
});
test('staged stream captures immutable data at enqueue time, never a later draft or mutation', async (t) => {
  const { base, keys } = await profile(t);
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const h = await new History(ctx, 'large', base).init();
  const s = sample({
    items: Array.from({ length: 720 }, (_, i) => ({
      kind: 'assistant',
      text: 'x'.repeat(1000) + i,
    })),
    draft: 'original',
    native: { rollout: randomBytes(480 * 1024).toString('base64') },
  });
  assert.equal(large(s), true);
  const before = structuredClone(s);
  const saving = h.save(s);
  s.items[49].text = 'changed';
  s.draft = 'new';
  s.native.rollout = 'late';
  await saving;
  assert.deepEqual(await h.read(s.id), before);
  assert.ok(h.recordBytes(s.id) > 1000000);
});
test('a retry of partially unavailable history merges previously inaccessible records but never rebases live edits', async (t) => {
  const { boot } = await profile(t);
  const a = await boot();
  await a.send('draft', { text: 'first draft' });
  const first = a.state.id;
  await a.send('new');
  await a.send('draft', { text: 'second draft' });
  const second = a.state.id;
  await a.close();
  const list = History.prototype.list;
  let skip = true;
  t.mock.method(History.prototype, 'list', async function (project, keep) {
    const result = await list.call(this, project, keep);
    if (skip) {
      this.warnings.push('模拟部分历史不可用');
      return result.filter((x) => x.id !== first);
    }
    return result;
  });
  const b = await boot();
  await until(() => b.state.id === second);
  const c = await boot();
  await until(() => c.state.id === second);
  await c.send('draft', { text: 'another window won' });
  await c.close();
  skip = false;
  await b.send('retryHistory');
  assert.equal(b.state.threads.length, 2);
  assert.equal(b.state.id, second);
  assert.equal(b.state.draft, 'second draft');
  await b.send('draft', { text: 'stale edit' });
  await until(() => b.state.recovery?.kind === 'saveFailed');
  assert.match(b.state.recovery.reason, /其他窗口/);
  await b.send('switch', { id: first });
  assert.equal(b.state.draft, 'first draft');
  await b.close();
  const d = await boot();
  await d.send('switch', { id: second });
  assert.equal(d.state.draft, 'another window won');
});
