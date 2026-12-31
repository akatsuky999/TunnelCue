'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setup } = require('./sidebar-fixture');
const { until, deferred } = require('./fixture');

async function profile(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-test-sessions-'));
  const keys = new Map(),
    windows = new Set();
  t.after(async () => {
    for (const m of windows) await m.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  return async (options = {}) => {
    const cleanups = [];
    const m = setup({ after: (fn) => cleanups.push(fn) }, false, { ...options, base, keys });
    windows.add(m);
    m.close = async () => {
      if (!windows.delete(m)) return;
      await m.ext.deactivate();
      for (const fn of cleanups) await fn();
    };
    await until(
      () =>
        m.state.historyError ||
        (m.api.status().historyReady && m.state.rules?.version > 0 && m.state.id),
    );
    assert.equal(m.state.historyError, '');
    assert.equal(m.errors.length, 0);
    return m;
  };
}
function complete(agent, text) {
  agent.event('message', { id: randomUUID(), text, phase: 'final_answer' });
  agent.done();
}
function thread(m, id) {
  return m.state.threads.find((t) => t.id === id);
}
test('restart restores the exact saved thread, pending draft and safe permissions, never credentials or prior requests', async (t) => {
  const open = await profile(t);
  const a = await open();
  assert.equal(a.state.phase, 'draft');
  await a.send('connect');
  await a.send('permission', { mode: 'full' });
  const id = a.state.id;
  await a.send('ask', { text: 'Remember synthetic token X', clientId: 'first' });
  assert.equal(a.agent.lastMode, 'full');
  const threadId = a.agent.thread;
  complete(a.agent, 'Mock answer X');
  await a.send('draft', { text: 'unsent: check X' });
  await a.close();
  const b = await open();
  assert.equal(b.state.id, id);
  assert.equal(b.state.phase, 'history');
  assert.equal(b.state.permission, 'ask');
  assert.equal(b.state.draft, 'unsent: check X');
  assert.equal(b.state.items.at(-1).text, 'Mock answer X');
  assert.equal(b.agents.length, 0);
  assert.equal(b.api.status().historySaved, true);
  await b.send('ask', { text: 'unsent: check X', clientId: 'second' });
  assert.equal(b.ack?.ok, true);
  assert.equal(b.agent.saved.thread, threadId);
  assert.equal(b.agent.thread, threadId);
  assert.equal(b.agent.saved.rollout, 'Remember synthetic token X');
  assert.equal(b.agent.lastMode, 'ask');
  assert.equal(b.agent.prompt[0], 'unsent: check X');
  assert.equal(b.state.id, id);
  assert.equal(b.state.draft, '');
  assert.deepEqual(b.errors, []);
  complete(b.agent, 'second answer');
  await b.close();
  const c = await open();
  assert.equal(c.state.id, id);
  assert.equal(c.state.draft, '');
  assert.equal(c.state.items.at(-1).text, 'second answer');
  assert.equal(c.state.items.filter((x) => x.kind === 'user').length, 2);
});
test('background approvals stay with their agent and are never answered by the visible conversation', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('ask', { text: 'A' });
  const idA = m.state.id,
    a = m.agent;
  const reviewA = a.authorize('command', 'simulated request A', a.root.path);
  await until(() => m.state.approval?.body.includes('request A'));
  const tokenA = m.state.approval.id;
  await m.send('new');
  const idB = m.state.id;
  assert.notEqual(idA, idB);
  assert.equal(thread(m, idA).approval, true);
  assert.ok(!m.state.approval);
  assert.equal(m.agents.length, 1);
  await m.send('ask', { text: 'B' });
  const b = m.agent;
  assert.notEqual(a, b);
  assert.equal(m.api.status().activeCount, 2);
  const reviewB = b.authorize('command', 'simulated request B', b.root.path);
  await until(() => m.state.approval?.body.includes('request B'));
  const tokenB = m.state.approval.id;
  assert.notEqual(tokenA, tokenB);
  await m.send('approval', { id: tokenA, accept: true });
  await m.recv({
    contextId: m.state.contextId,
    type: 'approval',
    session: idA,
    id: tokenA,
    accept: true,
  });
  assert.equal(m.state.approval.id, tokenB);
  assert.equal(thread(m, idA).approval, true);
  await m.send('approval', { id: tokenB, accept: false });
  assert.equal(await reviewB, false);
  await m.send('switch', { id: idA });
  assert.equal(m.state.approval.id, tokenA);
  await m.send('approval', { id: tokenA, accept: true });
  assert.equal(await reviewA, true);
  complete(b, 'B finished in background');
  assert.equal(m.state.id, idA);
  assert.equal(thread(m, idB).unread, true);
  assert.ok(!m.state.items.some((x) => x.text.includes('B finished')));
  complete(a, 'A finished');
  await m.send('switch', { id: idB });
  assert.equal(thread(m, idB).unread, false);
  assert.equal(m.state.items.at(-1).text, 'B finished in background');
  assert.equal(m.api.status().activeCount, 0);
  assert.deepEqual(m.errors, []);
});
test('a fifth conversation waits, never preempts a busy agent and yields only a safely checkpointed slot', async (t) => {
  const open = await profile(t),
    checkpoint = deferred();
  const m = await open({
    capture: async (agent) => {
      if (agent.thread === 'thread-2') await checkpoint.promise;
      return { thread: agent.thread, host: agent.channel.info.host, rollout: agent.prompt[0] };
    },
  });
  const ids = [];
  for (let i = 1; i <= 4; i++) {
    if (i > 1) await m.send('new');
    await m.send('ask', { text: 'job ' + i });
    ids.push(m.state.id);
  }
  assert.equal(m.agents.length, 4);
  assert.ok(m.agents.every((agent) => agent.active && !agent.closed));
  await m.send('new');
  const fifthId = m.state.id;
  const startFifth = m.send('ask', { text: 'job 5', clientId: 'fifth' });
  try {
    await until(() => m.state.activity === '等待空闲执行器');
    assert.equal(m.agents.length, 4);
    assert.ok(m.agents.every((agent) => agent.active && !agent.closed));
    complete(m.agents[1], 'Saved job 2');
    assert.equal(m.agents.length, 4);
    assert.ok(!m.agents[1].closed);
  } finally {
    checkpoint.resolve();
  }
  await until(() => m.agents.length === 5);
  await startFifth;
  assert.equal(m.ack.ok, true);
  assert.equal(m.state.id, fifthId);
  assert.equal(m.agents[4].prompt[0], 'job 5');
  assert.equal(m.agents.filter((agent) => !agent.closed).length, 4);
  assert.equal(m.agents[1].closed, true);
  assert.equal(thread(m, ids[1]).phase, 'history');
  for (const i of [0, 2, 3]) assert.equal(thread(m, ids[i]).phase, 'running');
  complete(m.agents[4], 'Saved job 5');
  await m.send('switch', { id: ids[1] });
  await m.send('ask', { text: 'continue job 2' });
  assert.equal(m.agent.saved.thread, 'thread-2');
  assert.equal(m.agent.saved.rollout, 'job 2');
  assert.equal(m.agents.filter((agent) => !agent.closed).length, 4);
  for (const agent of m.agents) if (!agent.closed) complete(agent, 'finished');
  assert.deepEqual(m.errors, []);
});
test('history is partitioned by both account identity and OAuth workspace', async (t) => {
  const open = await profile(t);
  const first = await open();
  await first.send('ask', { text: 'Account A data' });
  complete(first.agent, 'Only in A');
  const id = first.state.id;
  await first.close();
  for (const identity of [
    ['different-user', 'demo'],
    ['synthetic-user', 'another-workspace'],
  ]) {
    const other = await open({ identity });
    assert.notEqual(other.state.id, id);
    assert.equal(other.api.status().historyCount, 0);
    assert.deepEqual(other.state.items, []);
    assert.equal(thread(other, id), undefined);
    await other.send('draft', { text: 'other draft' });
    await other.close();
  }
  const again = await open();
  assert.equal(again.state.id, id);
  assert.equal(again.state.items.at(-1).text, 'Only in A');
  assert.equal(again.state.draft, '');
});
test('restart while busy does not replay a pending approval or follow-up queue', async (t) => {
  const open = await profile(t);
  const m = await open();
  await m.send('permission', { mode: 'ask' });
  await m.send('ask', { text: 'last complete turn' });
  complete(m.agent, 'complete');
  await m.send('ask', { text: 'interrupted request' });
  await m.send('ask', { text: 'queued only', mode: 'queue' });
  assert.equal(m.state.queue.length, 1);
  const review = m.agent.authorize('command', 'simulated, must never run', m.root.path);
  await until(() => !!m.state.approval);
  const approvalId = m.state.approval.id;
  const id = m.state.id;
  await m.close();
  assert.equal(await review, false);
  const b = await open();
  assert.equal(b.state.id, id);
  assert.equal(b.agents.length, 0);
  assert.ok(!b.state.approval);
  assert.equal(b.state.permission, 'ask');
  assert.deepEqual(b.state.queue, []);
  assert.ok(b.state.items.some((x) => x.kind === 'info' && x.text.includes('没有自动重试')));
  await b.send('approval', { id: approvalId, accept: true });
  assert.equal(b.agents.length, 0);
  await b.send('ask', { text: 'explicit new request' });
  assert.equal(b.agent.saved.rollout, 'last complete turn');
  assert.equal(b.agent.prompt[0], 'explicit new request');
  assert.equal(b.agents.length, 1);
  assert.deepEqual(b.errors, []);
  complete(b.agent, 'finished');
});
test('a waiting fifth conversation may be cancelled without aborting any of the four active conversations', async (t) => {
  const open = await profile(t),
    m = await open();
  for (let i = 0; i < 4; i++) {
    if (i) await m.send('new');
    await m.send('ask', { text: 'work ' + i });
  }
  await m.send('new');
  await m.send('draft', { text: 'never run me' });
  const wait = m.send('ask', { text: 'never run me', clientId: '5' });
  await until(() => m.state.waiting);
  await m.send('interrupt');
  await wait;
  assert.equal(m.state.phase, 'draft');
  assert.equal(m.state.draft, 'never run me');
  assert.equal(m.ack.ok, false);
  assert.equal(m.agents.length, 4);
  assert.equal(m.api.status().activeCount, 4);
  for (const a of m.agents) {
    assert.ok(a.active && !a.active.signal.aborted);
    complete(a, 'pass');
  }
  assert.deepEqual(m.errors, []);
});
test('history retains the first turns beyond the previous 600 item display limit, without copying tools to the webview', async (t) => {
  const open = await profile(t),
    m = await open();
  const id = m.state.id;
  await m.send('new', { reuseBlank: true });
  assert.equal(m.state.id, id);
  await m.ask();
  for (let i = 0; i < 605; i++)
    m.agent.event('tool', {
      id: 'tool-' + i,
      type: 'commandExecution',
      command: 'synthetic output',
      exitCode: 0,
    });
  complete(m.agent, 'first result');
  await m.send('ask', { text: 'last question' });
  complete(m.agent, 'last result');
  await m.close();
  const b = await open();
  assert.equal(b.state.id, id);
  assert.equal(b.state.items[0].text, 'Hello');
  assert.equal(b.state.items.find((i) => i.kind === 'work').children.length, 605);
  assert.equal(JSON.stringify(b.state.items).includes('synthetic output'), false);
  assert.equal(b.state.items.at(-1).text, 'last result');
});
test('competing write targets block in the same window and release cleanly', () => {
  const { Channel } = require('../source/channel');
  const make = () =>
    Object.assign(Object.create(Channel.prototype), { root: { authority: 'local-fixture' } });
  const a = make(),
    b = make(),
    write = (c, name) => c.claimWrites('fs/writeFile', { path: 'file:///test/' + name });
  try {
    assert.equal(write(a, 'project/logs/data.txt'), true);
    assert.equal(write(b, 'project/logs/data.txt'), false);
    assert.equal(b.claimWrites('fs/remove', { path: 'file:///test/project/logs' }), false);
    assert.equal(write(b, 'project/other.txt'), true);
    assert.equal(b.claimWrites('process/start', { argv: ['/bin/bash', '-lc', 'pwd'] }), true);
    assert.equal(
      b.claimWrites('process/start', { argv: ['/bin/bash', '-lc', 'run analysis'] }),
      false,
    );
    a.releaseWrites();
    assert.equal(write(b, 'project/logs/data.txt'), true);
    assert.equal(
      b.claimWrites('process/start', { argv: ['/bin/bash', '-lc', 'run analysis'] }),
      true,
    );
    assert.equal(write(a, 'different.txt'), false);
    b.releaseWrites();
    assert.equal(write(a, 'different.txt'), true);
  } finally {
    a.releaseWrites();
    b.releaseWrites();
  }
});

test('idle drop during capture joins the snapshot and restores the same thread, draft, and opt-out', async (t) => {
  const open = await profile(t);
  const gate = deferred();
  const m = await open({
    capture: async (a) => {
      await gate.promise;
      return { thread: a.thread, rollout: a.prompt[0] };
    },
  });
  await m.send('permission', { mode: 'ask' });
  await m.send('ask', { text: 'remember this' });
  const old = m.agent,
    id = m.state.id;
  complete(old, 'saved');
  await m.send('draft', { text: 'continue' });
  old.event('failed', '远端执行器响应超时。');
  assert.equal(m.state.phase, 'history');
  assert.equal(m.state.sleeping, true);
  assert.equal(m.state.draft, 'continue');
  const next = m.send('ask', { text: 'continue', clientId: 'recovery' });
  assert.equal(m.agents.length, 1);
  gate.resolve();
  await next;
  assert.equal(m.ack?.ok, true);
  assert.equal(m.state.id, id);
  assert.equal(m.agents.length, 2);
  assert.equal(m.agent.lastMode, 'ask');
  assert.equal(m.agent.thread, old.thread);
  assert.equal(m.agent.saved.rollout, 'remember this');
  old.event('failed', '远端会话已结束。');
  assert.equal(m.state.phase, 'running');
  assert.deepEqual(
    m.state.items.filter((i) => i.kind === 'user').map((i) => i.text),
    ['remember this', 'continue'],
  );
  complete(m.agent, 'ok');
});

test('only a stale preflight may transparently reopen and submit an unsent draft once', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('ask', { text: 'first' });
  const old = m.agent;
  complete(old, 'first answer');
  let n = 0;
  old.channel.ensureLive = async () => {
    n++;
    old.event('failed', '远端会话已结束。');
    throw Error('aborted');
  };
  await m.send('ask', { text: 'only once', clientId: 'single' });
  assert.equal(n, 1);
  assert.equal(m.ack?.ok, true);
  assert.equal(m.agents.length, 2);
  assert.equal(m.agent.saved.thread, old.thread);
  assert.equal(old.prompt[0], 'first');
  assert.equal(m.agent.prompt[0], 'only once');
  assert.equal(m.state.items.filter((x) => x.kind === 'user' && x.text === 'only once').length, 1);
  complete(m.agent, 'ok');
});

test('failed turn preserves previous native boundary through restart', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('ask', { text: 'complete context' });
  complete(m.agent, 'answer');
  await m.send('ask', { text: 'failed message' });
  m.agent.active = null;
  m.agent.event('done', { status: 'failed', error: { message: 'synthetic failure' } });
  await m.close();
  const b = await open();
  await b.send('ask', { text: 'new question' });
  assert.equal(b.agent.saved.rollout, 'complete context');
  assert.equal(b.agent.prompt[0], 'new question');
  assert.equal(b.agents.length, 1);
});

test('bad ping authentication stops before ask, and never reconnects silently', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('ask', { text: 'valid' });
  complete(m.agent, 'answer');
  m.agent.channel.ensureLive = async () => {
    throw Error('身份认证失败。');
  };
  await m.send('ask', { text: 'must not send', clientId: 'bad' });
  assert.equal(m.agents.length, 1);
  assert.equal(m.ack?.ok, false);
  assert.equal(m.agent.prompt[0], 'valid');
  assert.equal(m.state.phase, 'error');
});
test('connection loss with outstanding tool approval cannot reissue an action or drain a queue', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('permission', { mode: 'ask' });
  await m.send('ask', { text: 'safe anchor' });
  complete(m.agent, 'answer');
  await m.send('ask', { text: 'interrupted action' });
  const old = m.agent;
  await m.send('ask', { text: 'do not repeat', mode: 'queue' });
  const pending = old.authorize('command', 'example', m.root.path);
  await until(() => !!m.state.approval);
  old.event('failed', '执行器通道断开，未切换本机。');
  assert.equal(await pending, false);
  assert.equal(m.state.phase, 'error');
  assert.deepEqual(m.state.queue, []);
  assert.equal(m.agents.length, 1);
  await m.send('ask', { text: 'check state' });
  assert.equal(m.agent.saved.rollout, 'safe anchor');
  assert.equal(m.agent.lastMode, 'ask');
  assert.equal(m.agent.prompt[0], 'check state');
});

test('loss while a queued draft waits for a snapshot pauses it for explicit review only', async (t) => {
  const open = await profile(t),
    gate = deferred();
  const m = await open({
    capture: async (a) => {
      await gate.promise;
      return { thread: a.thread, rollout: a.prompt[0] };
    },
  });
  await m.send('ask', { text: 'anchor' });
  await m.send('ask', { text: 'hold this', mode: 'queue' });
  const old = m.agent;
  complete(old, 'done');
  old.event('failed', '远端会话已结束。');
  gate.resolve();
  await until(() => m.state.held?.length === 1);
  assert.equal(m.state.held[0].text, 'hold this');
  assert.equal(m.state.queue.length, 0);
  await m.send('ask', { text: 'check first' });
  assert.equal(m.agent.saved.rollout, 'anchor');
  complete(m.agent, 'yes');
  await until(() => m.api.status().historySaved);
  assert.equal(m.agent.prompt[0], 'check first');
  await m.send('runQueued', { id: m.state.held[0].id });
  assert.equal(m.agent.prompt[0], 'hold this');
  assert.equal(m.state.held.length, 0);
});
test('idle recovery never opts a conversation into full access after a rules revision', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('permission', { mode: 'ask' });
  await m.send('ask', { text: 'old rules' });
  complete(m.agent, 'answer');
  await until(() => m.api.status().historySaved);
  const old = m.state.id;
  m.agent.event('failed', '远端会话已结束。');
  await m.send('saveRules', { text: '# New synthetic rules', version: m.state.rules.version });
  await m.send('ask', { text: 'new rules' });
  assert.notEqual(m.state.id, old);
  assert.equal(m.agent.lastMode, 'ask');
  assert.equal(m.agent.saved, undefined);
  assert.ok(thread(m, old));
});
test('approval preference on an otherwise empty draft survives a restart', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('permission', { mode: 'ask' });
  const id = m.state.id;
  await m.close();
  const b = await open();
  assert.equal(b.state.id, id);
  await b.send('ask', { text: 'first' });
  assert.equal(b.agent.lastMode, 'ask');
});
test('re-announcing the same trusted root during a ping does not destroy the thread', async (t) => {
  const open = await profile(t),
    m = await open();
  await m.send('ask', { text: 'anchor' });
  const old = m.agent;
  complete(old, 'ok');
  old.channel.ensureLive = async () => {
    m.events.emit('change');
  };
  await m.send('ask', { text: 'after event' });
  assert.equal(m.agent, old);
  assert.equal(old.prompt[0], 'after event');
  assert.equal(m.state.phase, 'running');
});
