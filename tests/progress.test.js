'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { page } = require('../source/timeline');
const { setup } = require('./sidebar-fixture');
const { until } = require('./fixture');

test('legacy commentary separates tool groups without exposing lazy details or changing history', () => {
  const items = [
    { id: 'u', kind: 'user', text: '检查' },
    { id: 's', kind: 'summary', text: 'lazy summary', time: 10, end: 2010 },
    { id: 'p', kind: 'assistant', phase: 'commentary', text: '已定位，正在核对。', complete: true },
    {
      id: 't',
      kind: 'tool',
      tool: 'terminal',
      command: 'cat lazy',
      output: 'lazy output',
      time: 10,
      end: 2010,
    },
    { id: 'a', kind: 'assistant', phase: 'final_answer', text: '完成', complete: true },
  ];
  const original = structuredClone(items);
  const history = { phase: 'history', items };
  const rows = page(history).items;
  assert.deepEqual(
    rows.map((r) => r.id),
    ['u', 'work-s', 'p', 'work-t', 'a'],
  );
  assert.equal(rows[2].text, items[2].text);
  assert.equal(rows[2].phase, 'commentary');
  assert.ok(!rows[1].elapsed);
  assert.equal(rows[3].elapsed, '2 秒');
  assert.doesNotMatch(JSON.stringify(rows), /lazy/);
  assert.deepEqual(items, original);
});

test('progress streams immediately, coalesces deltas, then accepts one authoritative correction', async (t) => {
  const m = setup(t);
  await m.ask();
  const event = m.agent.event;
  event('phase', { id: 'p', phase: 'commentary' });
  event('delta', { itemId: 'p', delta: '检查' });
  const first = m.state.items.at(-1);
  assert.equal(first.kind, 'assistant');
  assert.equal(first.phase, 'commentary');
  assert.equal(first.text, '检查');
  const seq = m.state.seq;
  for (const delta of '完成。') event('delta', { itemId: 'p', delta });
  const update = () => m.eventsSent.find((x) => x.type === 'delta' && x.seq > seq);
  await until(update);
  assert.equal(update().delta, '完成。');
  assert.equal(update().id, 'p');
  event('message', { id: 'p', text: '核对完成。' });
  event('delta', { itemId: 'p', delta: '过期' });
  event('message', { id: 'reply', text: '结论', phase: 'final_answer' });
  m.agent.done();
  const notes = m.state.items.filter((x) => x.phase === 'commentary');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].text, '核对完成。');
  assert.equal(notes[0].complete, true);
  assert.equal(m.state.items.at(-1).text, '结论');
});

test('late phase and background progress stay in the original conversation', async (t) => {
  const m = setup(t);
  await m.ask();
  const id = m.state.id;
  const agent = m.agent;
  agent.event('delta', { itemId: 'p', delta: '先看日志' });
  agent.event('phase', { id: 'p', phase: 'commentary' });
  await until(() => m.state.items.at(-1).phase === 'commentary');
  await m.send('new');
  agent.event('message', { id: 'p', text: '先看日志，再核对结果。' });
  agent.done();
  assert.notEqual(m.state.id, id);
  assert.ok(!m.state.items.some((x) => x.id === 'p'));
  await m.send('switch', { id });
  assert.equal(m.state.items.at(-1).phase, 'commentary');
  assert.equal(m.state.items.at(-1).text, '先看日志，再核对结果。');
});
