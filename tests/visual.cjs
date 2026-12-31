'use strict';
const { chromium } = require('playwright'),
  assert = require('node:assert/strict');
const { setup } = require('./sidebar-fixture');
let dispose;
const m = setup({ after: (fn) => (dispose = fn) });
const model = 'gpt-6.3-astra';
m.modelInfo = {
  models: [
    {
      id: model,
      label: 'GPT-6.3-Astra',
      effort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh'],
    },
  ],
  model,
};
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  try {
    const p = await b.newPage({ viewport: { width: 428, height: 750 }, deviceScaleFactor: 1.5 });
    p.setDefaultTimeout(4200);
    p.on('pageerror', (e) => {
      console.error(e.message);
      errors.push(e.message);
    });
    p.on('console', (e) => {
      if (e.type() === 'error') console.log(e.text().slice(0, 150));
    });
    await p.exposeFunction('toHost', async (msg) => {
      await m.recv(msg);
    });
    const prev = m.view.webview.postMessage;
    m.view.webview.postMessage = async (msg) => {
      await prev(msg);
      await p.evaluate((d) => window.postMessage(d, '*'), msg);
    };
    await p.evaluate(
      () => (window.acquireVsCodeApi = () => ({ postMessage: (m) => window.toHost(m) })),
    );
    await p.setContent(m.view.webview.html);
    await m.send('connect');
    await m.send('ask', { text: '检查示例任务的状态' });
    const event = m.agent.event;
    event('phase', { id: 'p', phase: 'commentary' });
    event('delta', { itemId: 'p', delta: '我先检查当前环境及调度器。' });
    await p
      .locator('#messages .commentary')
      .getByText('我先检查当前环境及调度器。')
      .or(p.locator('#messages .commentary:text-is("我先检查当前环境及调度器。")'))
      .first()
      .waitFor();
    assert.equal(await p.locator('details .commentary').count(), 0);
    event('message', { id: 'p', text: '我先检查当前环境及调度器。', phase: 'commentary' });
    event('summary', { itemId: 'summary', summaryIndex: 0, delta: '检查队列' });
    event('tool', {
      type: 'commandExecution',
      id: 'cmd',
      command: "/bin/bash -lc 'squeue --me'",
      aggregatedOutput: 'job sample',
      exitCode: 0,
      status: 'completed',
    });
    event('message', {
      id: 'a',
      text: '你的 Slurm 队列中有 **2 个任务正在运行，0 个排队等待**。\n\n|作业 ID|任务名称|状态|\n|---|---|---|\n|10002|smoke-test|运行中|\n|10003|sample-task|运行中|\n\n以上为界面测试样例。',
      phase: 'final_answer',
    });
    event('usage', {
      modelContextWindow: 258400,
      last: { totalTokens: 48213 },
      total: { totalTokens: 64950 },
    });
    m.agent.done();
    const click = (s) => p.locator(s).click(),
      shot = async (name) => {
        await p.waitForTimeout(120);
        if (process.argv[2])
          await p.screenshot({ path: require('node:path').join(process.argv[2], name + '.png') });
      };
    await p.locator('.workTitle').waitFor();
    await p.locator('.assistant table').waitFor();
    assert.equal(await p.locator('.receipt').count(), 0);
    assert.ok(!(await p.locator('#messages').innerText()).includes('/bin/bash'));
    await shot('sidebar');
    await click('.workTitle');
    await p.locator('.receipt summary').last().click();
    await p.locator('.toolBody pre').waitFor();
    assert.match(await p.locator('.toolBody pre').innerText(), /squeue/);
    await shot('tools');
    await click('.workTitle');
    await click('#usage');
    await shot('context');
    await p.getByText('本轮耗时', { exact: true }).click();
    for (const label of ['发送准备', '首段文字', '工具执行', '总耗时']) {
      assert.ok((await p.locator('#menu').innerText()).includes(label));
    }
    await shot('timing');
    await p.getByText('返回', { exact: true }).first().click();
    await p.getByText('512K', { exact: true }).click();
    await p.getByText('从下一次新对话开始').click();
    await p.waitForTimeout(120);
    assert.equal(m.state.nextWindow, 512000);
    await click('#settings');
    await p.getByText('推理设置', { exact: true }).filter({ visible: true }).first().click();
    const idle = p.locator('#show-idleTimeout');
    assert.equal(await idle.getAttribute('aria-checked'), 'false');
    await idle.click();
    await p.locator('#show-idleTimeout[aria-checked=true]').waitFor();
    assert.equal(m.state.idleTimeout, true);
    await shot('idle');
    await click('#menu .list-head');
    await p.getByText('项目规则', { exact: true }).filter({ visible: true }).first().click();
    await p
      .locator('#rulesText')
      .fill(
        '# 示例工作规范\n\n## 运行环境\n\n- 使用项目已配置的测试环境。\n- 执行前先检查资源和磁盘空间。\n- 不要打断正在运行的作业。\n\n## 汇报\n\n注明日志路径和作业编号。',
      );
    await click('#previewTab');
    await shot('rules');
    await click('#compareTab');
    assert.ok((await p.locator('#rulesPreview').innerText()).includes('运行环境'));
    await click('#saveRules');
    await p.locator('#ruleAlert').waitFor();
    assert.equal(m.state.rules.version, 2);
    for (const width of [280, 320, 375, 440, 630]) {
      await p.setViewportSize({ width, height: 690 });
      await click('#usage');
      const dims = await p.evaluate(() =>
        ['menu', 'main', 'controls', 'bar'].map((id) => {
          let x = document.getElementById(id);
          return [id, x.scrollWidth, x.clientWidth];
        }),
      );
      for (const [id, sw, cw] of dims) assert.ok(sw <= cw + 1, JSON.stringify([width, id, sw, cw]));
      await p.keyboard.press('Escape');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(m.errors, []);
    console.log(
      'PASS browser · nested activities, Markdown, context switch, rule edit, save, 5 widths',
    );
  } finally {
    dispose();
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
