'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
const { until } = require('./fixture');

test('first text is dispatched directly, adjacent deltas coalesce and usage never loses text', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.ask();
  const delta = (delta) => m.agent.event('delta', { itemId: 'response', delta });
  delta('开');
  assert.equal(m.state.items.at(-1).text, '开');
  const seq = m.state.seq;
  m.agent.event('usage', { last: { totalTokens: 12 }, modelContextWindow: 16384 });
  for (const token of '始\n\n**说明**') delta(token);
  const updates = () => m.eventsSent.filter((e) => e.type === 'delta' && e.seq > seq);
  await until(() => updates().length || m.state.seq > seq);
  assert.equal(updates().length, 1);
  assert.equal(updates()[0].delta, '始\n\n**说明**');
  assert.equal(updates()[0].seq, seq + 1);
  delta('，完毕');
  m.agent.event('message', {
    id: 'response',
    phase: 'final_answer',
    text: '开始\n\n**说明**，完毕',
  });
  m.agent.done();
  await until(() => m.state.phase === 'ready');
  assert.equal(m.state.items.at(-1).text, '开始\n\n**说明**，完毕');
  assert.equal(m.state.usage.last.totalTokens, 12);
});
test('tool text is not sent in previews and command and output are available separately on demand', async (t) => {
  const m = setup(t);
  await m.send('connect');
  await m.ask();
  const item = { id: 'item3', type: 'commandExecution', command: 'cat path_example' };
  m.agent.event('working', item);
  m.agent.event('tool', {
    ...item,
    aggregatedOutput: 'output_example',
    status: 'completed',
    exitCode: 0,
  });
  await until(() => m.state.items.some((x) => x.kind === 'work'));
  assert.doesNotMatch(JSON.stringify(m.state.items), /path_example|output_example/);
  await m.send('detail', { id: item.id });
  const part = m.eventsSent.findLast((x) => x.type === 'detail');
  assert.equal(part.command, item.command);
  assert.equal(part.output, 'output_example');
  m.agent.done();
});
