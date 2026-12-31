'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup } = require('./sidebar-fixture');
(async () => {
  const teardown = [];
  const m = setup({ after: (f) => teardown.push(f) });
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 570, height: 735 } });
    page.setDefaultTimeout(4200);
    const failures = [],
      opened = [],
      outgoing = [];
    page.on('pageerror', (e) => failures.push(e.message));
    await page.route('**/*', (route) => {
      outgoing.push(route.request().url());
      return route.abort();
    });
    m.disk = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2oSsAAAAASUVORK5CYII=',
      'base64',
    );
    const orig = m.v.commands.executeCommand;
    m.v.commands.executeCommand = (cmd, ...arg) =>
      cmd === 'vscode.open' ? opened.push(arg[0].path) : orig(cmd, ...arg);
    await m.send('connect');
    const text =
      '[查看原始训练日志](./train.log)\n\n![Loss 曲线](sandbox:' +
      m.root.path +
      '/loss.png)\n\n[下载高清曲线图](<' +
      m.root.path +
      '/loss%20plot.png>)\n\n[文档](https://example.org/) · [危险](command:evil) · ![外部](https://example.org/a.png)';
    m.agent.event('message', { id: 'trial', text, phase: 'final_answer' });
    m.agent.done();
    m.allow = false;
    await page.exposeFunction('dispatch', async (msg) => {
      if (msg.type === 'ready') return;
      await m.recv(msg);
      if (msg.type === 'previewImage')
        await page.evaluate((payload) => window.postMessage(payload, '*'), m.eventsSent.at(-1));
    });
    await page.evaluate(() => {
      window.acquireVsCodeApi = () => ({ postMessage: (msg) => window.dispatch(msg) });
    });
    await page.setContent(m.view.webview.html);
    await page.evaluate((s) => window.postMessage(s, '*'), m.state);
    const image = page.locator('.resultImage');
    await image.waitFor();
    assert.equal(await image.evaluate((x) => x.naturalWidth), 1);
    await page.getByRole('link', { name: '查看原始训练日志' }).click();
    await image.click();
    await page.getByRole('link', { name: '下载高清曲线图' }).press('Enter');
    await page.getByRole('link', { name: '文档' }).click();
    await page.waitForTimeout(120);
    assert.equal(await page.getByRole('link', { name: '危险' }).count(), 0);
    assert.equal(m.alerts.at(-1).options.detail, 'https://example.org/');
    assert.deepEqual(
      opened,
      ['train.log', 'loss.png', 'loss plot.png'].map((f) => m.root.path + '/' + f),
    );
    assert.equal(m.reads, 1);
    assert.deepEqual(outgoing, []);
    assert.deepEqual(failures, []);
    assert.deepEqual(m.errors, []);
    console.log(
      'Chrome: remote log, inline PNG, image click, keyboard, external consent, no outgoing requests — PASS',
    );
  } finally {
    await browser.close();
    for (const f of teardown) f();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
