'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { project, page, finish, label } = require('../source/timeline');
const command = (id, custom = {}) => ({
  id,
  kind: 'tool',
  tool: 'terminal',
  text: '执行命令',
  time: 1000,
  end: 61000,
  tag: '退出码 0',
  ...custom,
});
const user = { id: 'u', kind: 'user', text: 'demo', time: 1000 };

test('Legacy history renders one duration around a failed command and keeps both groups', () => {
  const data = [
    user,
    command('first', { body: 'one\nuntrusted-output' }),
    command('error', { warning: true, tag: '退出码 2', body: 'other-body' }),
    command('next'),
    command('last'),
  ];
  const snap = structuredClone(data);
  const rows = project(data);
  assert.deepEqual(
    rows.map((x) => x.kind),
    ['user', 'work', 'tool', 'work'],
  );
  assert.equal(rows.filter((x) => x.elapsed).length, 1);
  assert.equal(rows[1].count, 1);
  assert.equal(rows[2].warning, true);
  assert.equal(rows[2].tag, '退出码 2');
  assert.match(rows[3].text, /用时 1 分/);
  assert.equal(rows[3].count, 2);
  assert.doesNotMatch(JSON.stringify(rows), /untrusted-output|other-body/);
  assert.deepEqual(data, snap);
});
test('tool metadata uses allowlisted labels and never carries the raw command or body', () => {
  const all = [
    ['tail -40 private-run.log', '查看日志'],
    ['rg loss private.py', '搜索文件'],
    ['ls private', '查看目录'],
    ['cat private.py', '读取文件'],
    ["/bin/bash -lc 'squeue --me'", '查询作业队列'],
    ['pwd', '执行命令'],
    ['squeue --me; private-command', '执行命令'],
    ['cat $(private)', '执行命令'],
  ];
  for (const [command, text] of all) assert.equal(label(command), '正在' + text);
  const rows = project(
    all.map(([cmd], i) =>
      command('cmd' + i, {
        command: cmd,
        output: 'private text',
        body: 'private-body',
        startedAt: 8000,
        endedAt: 8350,
      }),
    ),
  );
  const [w] = rows;
  assert.equal(w.count, all.length);
  assert.equal(w.children.length, all.length);
  assert.deepEqual(
    w.children.map((x) => x.text),
    all.map((d) => d[1]),
  );
  assert.equal(w.children[0].duration, 350);
  assert.doesNotMatch(JSON.stringify(rows), /private|\/bin\/bash|squeue|pwd/);
});
test('job receipts, edit links, plans, declines and stopped commands are visible and retain their order', () => {
  const data = [
    command('job', {
      job: '77',
      text: '提交回执 · 作业 77',
      command: 'sbatch task',
      output: 'hidden',
    }),
    command('edit', {
      tool: 'edit',
      locations: [{ path: 'demo.txt' }],
      text: '修改 1 个文件',
      body: 'hidden',
    }),
    command('plan', { tool: 'list', text: '执行计划' }),
    command('reject', { warning: true, status: 'declined' }),
    command('stop', { warning: true, status: 'interrupted' }),
  ];
  const rows = project(data);
  assert.deepEqual(
    rows.map((x) => x.id),
    data.map((x) => x.id),
  );
  assert.equal(rows[0].job, '77');
  assert.equal(rows[1].locations[0].path, 'demo.txt');
  assert.equal(rows[2].text, '执行计划');
  assert.match(rows[3].text, /拒绝/);
  assert.match(rows[4].text, /停止/);
  assert.doesNotMatch(JSON.stringify(rows), /sbatch|hidden/);
});
test('only the current activity owns a live status, and changes to collapsed summaries are transport metadata only', () => {
  const run = {
    items: [
      user,
      { id: 'c', kind: 'assistant', phase: 'commentary', time: 1000, text: 'public-progress' },
      { id: 's', kind: 'summary', time: 1000, text: 'private-summary', revision: 2 },
    ],
    phase: 'running',
    started: 1000,
    activity: '正在读取文件',
  };
  const snapshot = page(run);
  assert.equal(snapshot.items.at(-1).live, true);
  assert.equal(snapshot.items.at(-1).label, run.activity);
  assert.equal(snapshot.items.at(-1).children[0].revision, 2);
  assert.equal(snapshot.items[1].text, 'public-progress');
  assert.equal(snapshot.items.at(-1).children.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-summary/);
  assert.ok(!page({ ...run, approval: {} }).items.at(-1).live);
  assert.ok(!page({ ...run, started: 5100 }).items.at(-1).live);
  finish(run);
  assert.ok(!page(run).items.at(-1).live);
});
test('turn boundaries and page boundaries do not accumulate time from unrelated turns', () => {
  const items = Array.from({ length: 16 }, (_, i) => [
    { ...user, id: 'u' + i, turnId: i },
    command('c' + i, { turnId: i }),
  ]).flat();
  const result = page({ items });
  assert.equal(result.older, true);
  assert.equal(result.items.filter((x) => x.elapsed).length, 12);
  assert.equal(project(items).filter((x) => x.elapsed).length, 16);
  assert.equal(project([command('a', { turnId: 1 }), command('b', { turnId: 2 })]).length, 2);
});
test('GPU and scheduling hints never imply that a job submission or cancellation succeeded', () => {
  assert.equal(label('/usr/bin/nvidia-smi'), '正在查看 GPU 状态');
  assert.equal(label('nvidia-smi --gpu-reset'), '正在执行命令');
  assert.equal(label('sinfo -s'), '正在查询分区状态');
  const rows = project(
    ['sbatch --test-only script', 'sbatch script --test-only', 'scancel 123'].map((cmd, i) =>
      command('job' + i, { command: cmd }),
    ),
  );
  assert.equal(rows[0].children[0].action, 'preflight');
  assert.deepEqual(
    rows.slice(1).map((t) => [t.kind, t.action]),
    [
      ['tool', 'batch'],
      ['tool', 'cancel'],
    ],
  );
  assert.ok(!rows.some((t) => t.job));
});
test('steering shares elapsed time with the active turn, even across an old-to-new version boundary', () => {
  const items = [
    user,
    command('legacy'),
    { ...user, id: 'u2', turnId: 'test' },
    command('start', { turnId: 'test', end: null }),
    { ...user, id: 'steer', turnId: 'test' },
    command('more', { turnId: 'test', end: null }),
  ];
  finish({ items, turnId: 'test' });
  assert.equal(items[3].end, items[5].end);
  assert.equal(items[1].end, 61000);
  const groups = project(items).filter((x) => x.kind === 'work');
  assert.equal(groups.filter((x) => x.elapsed).length, 2);
  assert.ok(!groups[1].elapsed);
});
