'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const R = require('../source/recovery');
const C = require('../source/conversations');
const { History } = require('../source/history');
const { NAME, PROVIDER } = require('../source/oauth');
const { digest } = require('../source/policy');
const { until } = require('./fixture');
const { profile, complete } = require('./profile-fixture');
const model = 'gpt-6.3-astra';

function snap(a, turn) {
  const pin = '0.180.0-alpha.5.1',
    thread = a.thread;
  const marker = a.profiles.get(thread);
  const raw = Buffer.from(
    JSON.stringify({
      type: 'session_meta',
      payload: {
        id: thread,
        session_id: thread,
        cli_version: pin,
        originator: NAME,
        model_provider: PROVIDER,
      },
    }) +
      '\n' +
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: turn } }) +
      '\n',
  );
  return {
    format: 'codex-native-1',
    model,
    thread,
    turn,
    pin,
    bytes: raw.length,
    name: 'sessions/2026/12/30/rollout-2026-12-30T11-11-11-' + thread + '.jsonl',
    host: a.channel.info.host,
    cwd: a.root.path,
    root: a.root.toString(),
    user: 'fixture',
    rulesHash: marker.hash,
    window: marker.window,
    rollout: gzipSync(raw).toString('base64'),
    checksum: digest(raw),
  };
}
function options() {
  const result = {
    async open(a, m) {
      a.thread = a.saved?.thread || randomUUID();
      a.permissions.set(a.thread, 'ask');
      const models = [{ id: model, efforts: ['medium'], effort: 'medium' }];
      a.profiles.set(a.thread, a.prepareProfile(models));
      if (a.saved) a.lastCompleted = { thread: a.thread, turn: a.saved.turn };
      return { model, models, host: a.channel.info.host };
    },
    async capture(a) {
      return snap(a, a.lastCompleted.turn);
    },
  };
  return result;
}
function finish(m) {
  m.agent.lastCompleted = { thread: m.agent.thread, turn: randomUUID() };
  complete(m);
}
test('real authenticated check reopens the same encrypted entry without issuing a model call or disclosing native data', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  const m = await boot(opts);
  await m.ask();
  finish(m);
  await until(() => m.state.recovery?.canVerify);
  assert.equal(m.state.recovery.number, 1);
  assert.equal(m.state.recovery.saved, true);
  assert.ok(m.state.recovery.source > 150 && m.state.recovery.record > 150);
  await m.close();
  const b = await boot(opts);
  assert.equal(b.state.recovery.kind, 'saved');
  assert.equal(b.state.recovery.canVerify, true);
  await b.send('recovery', { action: 'verify' });
  assert.equal(b.state.recovery.verified, true);
  assert.equal(b.agents.length, 0);
  assert.doesNotMatch(JSON.stringify(b.eventsSent), /rollout-|codex-native-1|\.jsonl|rulesHash/);
  const before = b.state.id;
  await b.send('recovery', { action: 'resume' });
  assert.equal(b.state.id, before);
  assert.equal(b.agent.prompt, undefined);
  assert.equal(b.state.phase, 'ready');
});
test('recapture is restricted to exactly the failed completed turn, and does not use or invoke the model', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  let issue = false,
    n = 0;
  opts.capture = async (a) => {
    n++;
    if (issue) throw Error('synthetic writer delay');
    return snap(a, a.lastCompleted.turn);
  };
  const m = await boot(opts);
  await m.ask();
  finish(m);
  await until(() => m.state.recovery?.kind === 'saved');
  issue = true;
  await m.send('ask', { text: 'second' });
  finish(m);
  await until(() => m.state.recovery?.canRetry);
  assert.equal(m.state.recovery.number, 1);
  assert.equal(m.state.recovery.kind, 'stale');
  assert.equal(m.api.status().historySaved, false);
  assert.ok(m.state.recovery.warning);
  const target = m.agent.lastCompleted.turn;
  m.agent.ask = () => assert.fail('no new request');
  issue = false;
  await m.send('recovery', { action: 'retry' });
  await until(() => m.state.recovery.kind === 'saved');
  assert.equal(n, 3);
  assert.equal(m.state.recovery.number, 2);
  assert.equal(m.state.canResize, true);
  await m.close();
  const b = await boot(opts);
  await b.send('connect');
  assert.equal(b.agent.saved.turn, target);
  assert.equal(b.agent.prompt, undefined);
});
test('expired checkpoints do not recapture an unrelated or changed remote turn', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  let n = 0;
  opts.capture = async (a) => {
    n++;
    throw Error('synthetic writer delay');
  };
  const m = await boot(opts);
  await m.ask();
  finish(m);
  await until(() => m.state.recovery?.canRetry);
  m.agent.lastCompleted.turn = randomUUID();
  await m.send('recovery', { action: 'retry' });
  assert.equal(n, 1);
  assert.equal(m.api.status().historySaved, false);
  assert.ok(m.errors.length);
});
test('disk full preserves the old restore point and a retry commits the new native snapshot without recapture', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  const save = History.prototype.save;
  let blocked = false,
    captures = 0;
  opts.capture = async (a) => {
    captures++;
    return snap(a, a.lastCompleted.turn);
  };
  t.mock.method(History.prototype, 'save', async function (row) {
    if (blocked && row.point?.number === 2) throw Error('fixture disk full');
    return save.call(this, row);
  });
  const m = await boot(opts);
  await m.ask();
  finish(m);
  await until(() => m.state.recovery?.kind === 'saved');
  await m.send('ask', { text: 'new' });
  blocked = true;
  finish(m);
  await until(() => m.state.recovery?.kind === 'saveFailed' && m.state.recovery.canRetry);
  assert.equal(m.state.recovery.number, 1);
  assert.match(m.state.recovery.reason, /disk full/);
  assert.equal(m.api.status().historySaved, false);
  const b = await boot(opts);
  assert.equal(b.state.recovery.number, 1);
  await b.close();
  blocked = false;
  await m.send('recovery', { action: 'retry' });
  await until(() => m.state.recovery.kind === 'saved');
  assert.equal(m.state.recovery.number, 2);
  assert.equal(captures, 2);
  assert.equal(m.agents.length, 1);
});
test('explicit interruption review requires an intact recovered turn and native confirmation', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  const m = await boot(opts);
  await m.ask();
  finish(m);
  await until(() => m.state.recovery?.kind === 'saved');
  await m.send('ask', { text: 'lost' });
  m.agent.event('failed', '执行器通道断开，未切换本机。');
  await m.close();
  const b = await boot(opts);
  assert.equal(b.state.recovery.kind, 'review');
  assert.equal(b.state.recovery.canReview, false);
  await b.send('recovery', { action: 'resume' });
  await until(() => b.state.recovery.canReview);
  b.allow = false;
  await b.send('recovery', { action: 'review' });
  assert.equal(b.state.recovery.kind, 'review');
  b.allow = true;
  await b.send('recovery', { action: 'review' });
  assert.equal(b.state.recovery.kind, 'saved');
  assert.ok(b.state.canResize);
  assert.equal(b.agent.prompt, undefined);
  assert.equal(b.state.items.filter((x) => x.text === 'lost').length, 1);
  await b.close();
  const c = await boot(opts);
  assert.equal(c.state.recovery.kind, 'saved');
});
test('handoff creates an unsent approval-preserving draft containing only vetted paths and job identifiers', async (t) => {
  const { boot } = await profile(t),
    opts = options(),
    m = await boot(opts);
  await m.send('permission', { mode: 'ask' });
  await m.send('ask', { text: 'private text' });
  const id = m.state.id;
  m.agent.event('tool', {
    id: 'job',
    type: 'commandExecution',
    command: 'sbatch private.sh',
    aggregatedOutput: 'Submitted batch job 10001\nprivate output',
    exitCode: 0,
  });
  m.agent.event('tool', {
    id: 'diff',
    type: 'fileChange',
    status: 'completed',
    changes: [
      { path: m.root.path + '/src/model.py', diff: 'sensitive code' },
      { path: m.root.path + '/.env', diff: 'redacted' },
      { path: m.root.path + '/../outside', diff: 'redacted' },
    ],
  });
  finish(m);
  await until(() => m.state.recovery?.canHandoff);
  await m.send('draft', { text: 'original draft' });
  await m.send('recovery', { action: 'handoff' });
  assert.notEqual(id, m.state.id);
  assert.equal(m.state.permission, 'ask');
  assert.equal(m.agents.length, 1);
  assert.match(m.state.draft, /10001/);
  assert.match(m.state.draft, /src\/model.py/);
  assert.doesNotMatch(
    m.state.draft,
    /sbatch|private|redacted|sensitive|outside|\.env|original draft/,
  );
  await m.send('switch', { id });
  assert.equal(m.state.draft, 'original draft');
});
test('size warning thresholds distinguish raw rollout, encrypted record inputs and model tokens', async () => {
  const M = 1024 * 1024;
  const s = {
    items: [{ kind: 'user', text: 'request' }],
    queue: [],
    usage: { modelContextWindow: 828400 },
    store: {},
  };
  for (const [raw, expected] of [
    [100, 0],
    [103, 1],
    [121, 1],
    [122, 2],
    [127, 2],
    [128, 3],
    [129, 3],
  ]) {
    s.observedBytes = raw * M;
    const state = R.status(s);
    assert.equal(state.severity, expected);
    assert.equal(!!R.warning(state), expected !== 0);
  }
  s.observedBytes = 1024;
  s.recordBytes = 250 * M;
  assert.equal(R.status(s).severity, 2);
  assert.equal(
    R.nativeBytes({ format: 'codex-native-1', rollout: gzipSync('legacy').toString('base64') }),
    6,
  );
});
test('a live, large rollout shows a capacity warning before the next turn boundary', async (t) => {
  const { boot } = await profile(t),
    m = await boot(options());
  await m.ask();
  m.agent.measureRollout = async () => 125 * 1024 * 1024;
  m.agent.event('working', { type: 'commandExecution', id: 'log', command: 'pwd' });
  await until(() => m.state.recovery?.severity === 2);
  assert.equal(m.state.phase, 'running');
  assert.ok(m.state.recovery.warning);
});
test('a 129 MiB sparse file is rejected before reading, and cannot supersede the old rollout', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-large-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const id = randomUUID(),
    dir = base + '/sessions/2026/12/30',
    file = dir + '/rollout-2026-12-30T11-11-11-' + id + '.jsonl';
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, 'small');
  await fs.truncate(file, 129 * 1024 * 1024);
  const rollout = require('../source/rollout');
  assert.equal(await rollout.measure(base, file, id), 129 * 1024 * 1024);
  await assert.rejects(
    rollout.capture({
      home: base,
      file,
      thread: id,
      turn: randomUUID(),
      hasCredential: () => false,
    }),
    (e) => e.nativeBytes === 129 * 1024 * 1024,
  );
});
test('background capture failure marks the correct thread without transferring its contents to the foreground', async (t) => {
  const { boot } = await profile(t),
    opts = options();
  opts.capture = async () => {
    throw Error('fixture cannot capture');
  };
  const m = await boot(opts);
  await m.ask();
  const original = m.state.id,
    agent = m.agent;
  await m.send('new');
  const foreground = m.state.id;
  agent.lastCompleted = { thread: agent.thread, turn: randomUUID() };
  agent.done();
  await until(() => m.state.threads.some((x) => x.id === original && x.saveIssue));
  assert.equal(m.state.id, foreground);
  assert.equal(m.state.items.length, 0);
  assert.ok(m.state.threads.find((x) => x.id === original).unread);
  assert.ok(m.infos.some((x) => x.includes('保存待处理')));
});
