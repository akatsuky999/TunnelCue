'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os'),
  { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const { capture, restore } = require('../source/rollout');
const { NAME, PROVIDER } = require('../source/oauth');
const pin = '0.179.0-alpha.5.1';
const line = (type, payload) => JSON.stringify({ type, payload }) + '\n';
const end = (turn) => line('event_msg', { type: 'task_complete', turn_id: turn });
async function sample(t) {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'native-history-case-')));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const thread = randomUUID(),
    turn = randomUUID(),
    token = randomUUID();
  const home = temp + '/before',
    next = temp + '/after',
    file = home + '/sessions/2026/10/10/rollout-2026-10-10T11-11-11-' + thread + '.jsonl';
  const rec =
    line('session_meta', {
      id: thread,
      session_id: thread,
      originator: NAME,
      model_provider: PROVIDER,
      cli_version: pin,
    }) + line('response_item', { type: 'message', content: randomUUID() });
  await fs.mkdir(path.dirname(file), { mode: 0o700, recursive: true });
  await fs.mkdir(next, { mode: 0o700 });
  return {
    thread,
    turn,
    file,
    home,
    next,
    token,
    rec,
    params: { thread, turn, file, home, hasCredential: (bytes) => bytes.includes(token) },
  };
}
test('native exporter waits for the exact terminal event and never imports a partially-written following turn', async (t) => {
  const { rec, turn, file, params, next } = await sample(t);
  const earlier = end(randomUUID()),
    target = end(turn),
    later = end(randomUUID());
  const first = rec + earlier + target.slice(0, 9);
  await fs.writeFile(file, first);
  const deferred = capture(params);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await fs.appendFile(file, target.slice(9) + later + '{"partial');
  const saved = await deferred;
  assert.equal(gunzipSync(Buffer.from(saved.rollout, 'base64')).toString(), rec + earlier + target);
  const restored = await restore(next, saved, params.hasCredential);
  assert.equal((await fs.stat(restored)).mode & 0o777, 0o600);
  assert.equal(await fs.readFile(restored, 'utf8'), rec + earlier + target);
  await assert.rejects(restore(next, saved, params.hasCredential));
});
test('wrong host credentials, malformed content, cross-thread names, tampering and path escapes are rejected', async (t) => {
  const { rec, turn, file, params, next, token } = await sample(t);
  await fs.writeFile(file, rec + line('response_item', { text: token }) + end(turn));
  await assert.rejects(capture(params), /授权/);
  await fs.writeFile(file, rec.replace(NAME, 'someone_else') + end(turn));
  await assert.rejects(capture(params), /校验/);
  await fs.writeFile(file, rec + end(turn));
  const saved = await capture(params);
  for (const change of [
    { thread: randomUUID() },
    { turn: randomUUID() },
    { pin: 'changed' },
    { pin: '0.179.0' },
    { name: '../outside' },
    { checksum: '00' },
    { rollout: 'not a native rollout' },
  ]) {
    await assert.rejects(restore(next, { ...saved, ...change }, params.hasCredential), /校验/);
  }
  assert.deepEqual(await fs.readdir(next), []);
  await assert.rejects(
    restore(next, saved, () => true),
    /校验/,
  );
});
test('the recorded writer follows the original thread across updates and must match its header', async (t) => {
  for (const v of [pin, '0.179.0', '0.180.4', '0.181.0-alpha.2', '1.0.0']) {
    const { rec, turn, file, params, next } = await sample(t);
    const body = rec.replace(pin, v) + end(turn);
    await fs.writeFile(file, body);
    const saved = await capture(params);
    assert.equal(saved.pin, v);
    const restored = await restore(next, saved, params.hasCredential);
    assert.equal(await fs.readFile(restored, 'utf8'), body);
  }
  const { rec, turn, file, params } = await sample(t);
  for (const v of ['0.178.0', 'bogus', '1.2.3/abc']) {
    await fs.writeFile(file, rec.replace(pin, v) + end(turn));
    await assert.rejects(capture(params), /校验/);
  }
});
test('native export and restore refuse symlinks', async (t) => {
  const { rec, turn, file, params, next } = await sample(t);
  await fs.writeFile(file, rec + end(turn));
  const saved = await capture(params);
  await fs.rename(file, file + '.other');
  await fs.symlink(file + '.other', file);
  await assert.rejects(capture(params));
  await fs.symlink(params.home, next + '/sessions');
  await assert.rejects(restore(next, saved, params.hasCredential));
});

test('pre-rename checkpoints retain the original bytes and the same thread', async (t) => {
  assert.equal(NAME, 'TunnelCue');
  const { rec, turn, file, params, next } = await sample(t);
  const data = rec.replace(NAME, 'TunnelCodex') + end(turn);
  await fs.writeFile(file, data);
  const saved = await capture(params);
  const restored = await restore(next, saved, params.hasCredential);
  assert.equal(await fs.readFile(restored, 'utf8'), data);
  assert.equal(saved.thread, params.thread);
});
test('the name transition rejects lookalikes and an unrelated provider', async (t) => {
  const { rec, turn, file, params } = await sample(t);
  for (const bad of [
    rec.replace(NAME, 'tunnelcue'),
    rec.replace(NAME, 'TunnelCodex-staging'),
    rec.replace(NAME, 'TunnelCue Executor'),
    rec.replace(NAME, 'TunnelCodex').replace(PROVIDER, 'other'),
  ]) {
    await fs.writeFile(file, bad + end(turn));
    await assert.rejects(capture(params), /校验/);
  }
});
