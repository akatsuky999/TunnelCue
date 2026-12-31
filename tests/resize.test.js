'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const C = require('../source/conversations');
const { validWindow, windows, meta, profile, instructions } = require('../source/rules');
const { resizeThread } = require('../source/resize');

const model = 'gpt-6.3-astra';
const rule = { text: '# Fixture', version: 2, ...meta('# Fixture') };
const root = { path: '/mock', toString: () => 'fixture:///mock' };
const peer = { host: 'synthetic', user: 'fixture', cwd: root.path };
const entry = { id: model, efforts: ['low', 'high', 'persistent'] };

function fixture(value = 256000, empty = false) {
  const writes = [];
  const store = new C.Library({}, 'fixture', () => {}, os.tmpdir());
  store.storage = {
    async save(data) {
      writes.push(structuredClone(data));
    },
    async flush() {},
  };
  function client(thread, window, mode) {
    return {
      thread,
      root,
      grant: 'same grant',
      channel: { info: { ...peer } },
      permissions: new Map([[thread, mode]]),
      profiles: new Map([[thread, profile(rule, model, window)]]),
      catalog: [{ slug: model, context_window: 128000, effective_context_window_percent: 93 }],
      lastCompleted: empty ? undefined : { thread, turn: 'last', model },
      async open() {
        return { host: peer.host, model, models: [entry] };
      },
      async setPermission(p) {
        this.permissions.set(this.thread, p);
      },
      close() {
        this.closed = true;
      },
    };
  }
  const old = client('thread', 512000, 'ask');
  const candidate = client(empty ? 'empty-rebuilt' : 'thread', value, 'ask');
  const s = Object.assign(C.fresh(root), {
    window: 512000,
    model,
    effort: 'high',
    models: [entry],
    persistent: true,
    host: peer.host,
    store,
    agent: old,
    thread: old.thread,
    applying: true,
    phase: 'ready',
    ruleVersion: rule.version,
    rulesHash: rule.hash,
    draft: 'unsent',
    requireApproval: true,
  });
  if (!empty) {
    s.native = {
      thread: s.thread,
      turn: 'last',
      model,
      root: root.toString(),
      ...peer,
      window: s.window,
      rulesHash: rule.hash,
      rollout: 'unchanged fixture',
      checksum: 'fixture',
    };
    s.usage = { last: { totalTokens: 67000 }, modelContextWindow: 486400 };
    s.items.push(
      { kind: 'user', text: 'prior request' },
      { kind: 'assistant', text: 'prior answer' },
    );
  }
  s.reads.set('a.txt', 'revision');
  const hooks = {
    occupied: 1,
    guard() {},
    async create(saved) {
      assert.equal(s.agent, old);
      assert.ok(!old.closed);
      assert.deepEqual(saved, empty ? undefined : { ...s.native, window: value });
      return candidate;
    },
  };
  const run = () => resizeThread(s, value, hooks);
  return { s, old, candidate, writes, hooks, run };
}

test('custom windows validate at the profile boundary, including default and unsupported models', () => {
  for (const id of [model, 'gpt-6.2-sol']) {
    assert.deepEqual(windows(id), [128000, 256000, 512000, 872000]);
    for (const value of [50001, 147321, 256000, 872000]) {
      assert.equal(validWindow(id, value), true);
      assert.equal(instructions(profile(rule, id, value)).config.model_context_window, value);
    }
    for (const value of [50000, -1, 872001, 50001.5, '512000', NaN, Infinity, null, false]) {
      assert.equal(validWindow(id, value), false);
      assert.throws(() => profile(rule, id, value));
    }
  }
  assert.equal(validWindow('unknown', 0), true);
  assert.equal(validWindow('unknown', 256000), false);
  assert.equal(instructions(profile(rule, model, 0)).config.model_context_window, undefined);
});

test('same-thread swap persists the same native rollout, draft and opt-out through encrypted restart', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-resize-fixture-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const keys = new Map();
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const open = () => new C.Library(ctx, 'mock', assert.fail, tmp);
  const { s, candidate, old, run } = fixture(234567);
  s.store = open();
  await s.store.load(root);
  await s.store.write(s);
  const { native, items, id, life } = s;
  old.revision = 'before';
  candidate.revision = 'renewed';
  assert.equal(await run(), true);
  assert.equal(s.agent, candidate);
  assert.ok(old.closed && !candidate.closed);
  assert.equal(s.life, life);
  assert.equal(s.items, items);
  assert.equal(s.id, id);
  assert.equal(s.thread, old.thread);
  assert.equal(s.effort, 'high');
  assert.equal(s.persistent, true);
  assert.equal(s.reads.size, 0);
  assert.equal(native.window, 512000);
  assert.deepEqual(s.native, { ...native, window: 234567 });
  assert.deepEqual(s.usage, { last: { totalTokens: 67000 }, modelContextWindow: null });
  const [copy] = await open().load(root);
  assert.deepEqual(copy.native, s.native);
  assert.deepEqual(copy.items, items);
  assert.equal(copy.window, 234567);
  assert.equal(copy.id, id);
  assert.equal(copy.requireApproval, true);
  assert.equal(copy.draft, 'unsent');
  assert.equal(copy.agent, undefined);
});

test('only genuinely empty agent sessions can use a replacement thread id', async () => {
  const { s, run, candidate, old } = fixture(256000, true);
  s.permission = 'full';
  s.requireApproval = false;
  old.permissions.set(old.thread, 'full');
  const id = s.id;
  await run();
  assert.equal(s.id, id);
  assert.equal(s.draft, 'unsent');
  assert.equal(s.thread, candidate.thread);
  assert.equal(candidate.permissions.get(s.thread), 'full');
  const bad = fixture(256000, true);
  bad.s.items.push({ kind: 'user', text: 'never replay' });
  await assert.rejects(bad.run(), /快照/);
  assert.ok(!bad.old.closed);
});

test('pending capture is awaited, active work and stale or unsaved sessions cannot be replaced', async () => {
  const ready = fixture();
  ready.s.saving = Promise.resolve().then(() => {
    ready.s.saving = null;
  });
  await ready.run();
  assert.equal(ready.s.agent, ready.candidate);
  for (const condition of [
    { queue: [{}] },
    { held: [{}] },
    { dispatching: {} },
    { delivery: {} },
    { approval: {} },
    { phase: 'running' },
    { preparing: {} },
    { nativeStale: true },
    { saveFailed: true },
    { native: null },
    { store: null },
    { interrupted: true },
    { requireApproval: true, permission: 'full' },
  ]) {
    const { s, hooks, run, old } = fixture();
    Object.assign(s, condition);
    let created = false;
    hooks.create = () => {
      created = true;
    };
    await assert.rejects(run());
    assert.equal(created, false);
    assert.ok(!old.closed);
  }
  const full = fixture();
  full.hooks.occupied = 4;
  await assert.rejects(full.run(), /空闲执行器/);
  assert.equal(full.writes.length, 0);
});

test('fit checks reject oversize usage and unknown defaults without assuming the old manual limit', async () => {
  const exact = fixture(100000);
  exact.s.usage.last.totalTokens = 95000;
  await exact.run();
  const small = fixture(100000);
  small.s.usage.last.totalTokens = 95001;
  await assert.rejects(small.run(), /容量/);
  const auto = fixture(0);
  await auto.run();
  assert.equal(auto.s.window, 0);
  const unknown = fixture(0);
  unknown.old.catalog = [];
  await assert.rejects(unknown.run(), /默认窗口/);
  const smaller = fixture(0);
  smaller.candidate.catalog[0].context_window = 60000;
  await assert.rejects(smaller.run(), /容量/);
  assert.ok(smaller.candidate.closed && !smaller.old.closed);
});

test('candidate mismatches, background disconnect and stale rules fail without replacing the binding', async () => {
  for (const change of [
    (x) => {
      x.candidate.grant = 'different';
    },
    (x) => {
      x.candidate.thread = 'different';
    },
    (x) => {
      x.candidate.lastCompleted.turn = 'different';
    },
    (x) => {
      x.candidate.channel.info.host = 'different';
    },
    (x) => {
      x.candidate.channel.info.cwd = '/foreign';
    },
    (x) => {
      x.candidate.open = async () => ({
        model,
        host: peer.host,
        models: [{ id: model, efforts: ['low'] }],
      });
    },
    (x) => {
      x.candidate.profiles.set('thread', profile(rule, model, 512000));
    },
    (x) => {
      x.candidate.setPermission = async () => {
        x.candidate.permissions.set('thread', 'full');
      };
    },
    (x) => {
      x.candidate.setPermission = async () => {
        x.old.closed = true;
      };
    },
    (x) => {
      x.candidate.setPermission = async () => {
        x.s.life.abort();
      };
    },
    (x) => {
      x.candidate.setPermission = async () => {
        x.hooks.guard = () => false;
        x.s.ruleVersion++;
      };
    },
    (x) => {
      x.candidate.open = async () => {
        throw Error('fixture open failure');
      };
    },
  ]) {
    const x = fixture();
    const native = x.s.native;
    change(x);
    await assert.rejects(x.run());
    assert.ok(x.candidate.closed);
    assert.equal(x.s.agent, x.old);
    assert.equal(x.s.native, native);
    assert.equal(x.writes.length, 0);
    assert.equal(x.s.reads.size, 1);
  }
});

test('failed persistence retains old agent, rollout and draft without issuing any request', async () => {
  const { s, old, candidate, run } = fixture();
  const native = s.native;
  s.store.storage.save = async () => {
    throw Error('fixture disk full');
  };
  await assert.rejects(run(), /保存/);
  assert.ok(candidate.closed && !old.closed);
  assert.equal(s.agent, old);
  assert.equal(s.native, native);
  assert.equal(s.window, 512000);
  assert.equal(s.draft, 'unsent');
});

test('a disconnect during the final write restores the prior durable settings before flush returns', async () => {
  const { s, old, candidate, run, writes } = fixture();
  const save = s.store.storage.save;
  s.store.storage.save = async (data) => {
    assert.equal(s.agent, old);
    assert.equal(s.window, 512000);
    await save(data);
    old.closed = true;
  };
  await assert.rejects(run(), /原连接/);
  await s.store.flush();
  assert.deepEqual(
    writes.map((x) => x.window),
    [256000, 512000],
  );
  assert.deepEqual(writes[1].native, s.native);
  assert.equal(s.agent, old);
  assert.ok(candidate.closed);
});

test('workspace shutdown retires an unbound candidate even while its open call is pending', async () => {
  const { s, old, candidate, run } = fixture();
  let entered;
  const pending = new Promise((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  candidate.open = () =>
    new Promise((_, reject) => {
      candidate.close = () => {
        calls++;
        reject(Error('fixture closed'));
      };
      entered();
    });
  const task = run();
  await pending;
  s.life.abort();
  assert.equal(calls, 1);
  await assert.rejects(task, /fixture closed/);
  assert.equal(calls, 1);
  assert.equal(s.agent, old);
});

test('a failed rollback flags uncertain persistence and cannot publish the candidate', async () => {
  const { s, old, candidate, hooks, run } = fixture();
  let current = true;
  hooks.guard = () => current;
  s.store.storage.save = async () => {
    if (!current) throw Error('fixture disk failure');
    current = false;
  };
  await assert.rejects(run(), /无法确认旧窗口设置已恢复/);
  assert.equal(s.saveFailed, true);
  assert.equal(s.agent, old);
  assert.equal(s.window, 512000);
  assert.ok(!old.closed && candidate.closed);
});
