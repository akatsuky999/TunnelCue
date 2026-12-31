'use strict';
const { chromium } = require('playwright');
const { html } = require('../source/view');
const path = require('node:path');
const assert = require('node:assert/strict');
const version = require('../source/package.json').version;

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 392, height: 705 },
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(4200);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (r) => {
      errors.push(r.request().url());
      return r.abort();
    });
    await page.evaluate(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage: (m) => sent.push(m) });
    });
    await page.setContent(html());
    const checkContrast = async () => {
      const ratio = await page.locator('#bindServer').evaluate((button) => {
        const style = getComputedStyle(button);
        const luminance = (color) =>
          color
            .match(/\d+/g)
            .slice(0, 3)
            .reduce((sum, v, i) => {
              const c = Number(v) / 255;
              return (
                sum +
                [0.2126, 0.7152, 0.0722][i] *
                  (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
              );
            }, 0);
        const [a, b] = [luminance(style.color), luminance(style.backgroundColor)].sort(
          (a, b) => b - a,
        );
        return (a + 0.05) / (b + 0.05);
      });
      assert(ratio >= 4.5);
    };
    const shot = async (name) => {
      await checkContrast();
      if (process.argv[2])
        await page.screenshot({ path: path.join(process.argv[2], name + '.png') });
    };
    let seq = 0;
    const send = async (setup, other = {}) => {
      const next = {
        type: 'state',
        version,
        seq: ++seq,
        enabled: false,
        contextId: 'first',
        plan: 'offline',
        setup: { tunnel: 'demo-linux', ...setup },
        project: '/srv/projects/atlas',
        phase: 'offline',
        rules: { version: 0 },
        models: [],
        items: [],
        queue: [],
        refs: [],
        ...other,
      };
      await page.evaluate(
        (msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })),
        next,
      );
    };
    const click = async (selector, type) => {
      await page.locator(selector).click();
      const last = await page.evaluate(() => window.sent.at(-1));
      assert.equal(last.type, type);
      assert.equal(last.contextId, 'first');
    };
    await send({});
    await page.locator('#setupScreen').waitFor();
    await shot('setup');
    assert(!(await page.locator('#composer').isVisible()));
    for (const [width, height] of [
      [268, 452],
      [330, 640],
      [420, 710],
      [600, 750],
    ]) {
      await page.setViewportSize({ width, height });
      await send(
        { tunnel: 'long-name-'.repeat(12) },
        { project: '/data/客户项目/测试 空格/' + 'parent/'.repeat(16) + 'folder' },
      );
      assert(await page.locator('#setupScreen').evaluate((e) => e.scrollWidth <= e.clientWidth));
      assert((await page.locator('#tunnelPath').innerText()).includes('测试 空格'));
      await click('#bindServer', 'setup');
      await click('#installExecutor', 'installExecutor');
      await click('#manageServers', 'servers');
    }
    await page.setViewportSize({ width: 392, height: 705 });
    await page.evaluate(() => document.body.classList.add('vscode-dark'));
    await page.evaluate(() => {
      for (const [key, value] of Object.entries({
        '--vscode-sideBar-background': '#1d1e21',
        '--vscode-foreground': '#ededed',
        '--vscode-descriptionForeground': '#b3b5b9',
        '--vscode-textLink-foreground': '#7fbdff',
      }))
        document.documentElement.style.setProperty(key, value);
    });
    await send({ pending: true });
    assert(await page.locator('#bindServer').isDisabled());
    await send({
      missing: true,
      issue: '未发现 TunnelCodex Executor。请安装到当前 Tunnel；若刚安装，请重载窗口再试。',
    });
    await page.locator('#setupScreen').evaluate((e) => (e.scrollTop = 0));
    await shot('executor');
    await click('#bindServer', 'installExecutor');
    await click('#installExecutor', 'setup');
    await send({
      missingCLI: true,
      issue: '<img src="https://example.invalid/" onerror="alert(1)">',
    });
    assert.equal(await page.locator('#setupError img').count(), 0);
    await click('#showOfficial', 'officialExtension');
    await send(
      { host: 'worker.example.invalid', user: 'tester', arch: 'x64' },
      { enabled: true, rules: { version: 1 } },
    );
    assert(await page.locator('#connect').isVisible());
    assert.equal(await page.locator('#connect').innerText(), 'Continue with ChatGPT');
    assert(!(await page.locator('#planUsage').isVisible()));
    await send(
      { host: 'worker.example.invalid' },
      { enabled: true, plan: 'confirmed', rules: { version: 1 } },
    );
    await click('#manageUsage', 'usage');
    await page.locator('#input').fill('Unsent text for server A');
    await send(
      { host: 'other.example.invalid' },
      { contextId: 'second', enabled: true, rules: { version: 1 } },
    );
    assert.equal(await page.locator('#input').inputValue(), '');
    await send({ tunnel: undefined }, { project: undefined });
    assert(!(await page.locator('#bindServer').isVisible()));
    assert(!(await page.locator('#input').isVisible()));
    assert.deepEqual(errors, []);
    console.log(
      'PASS first run, offline install, missing CLI, safe text, switched host, 4 widths, light/dark and no network',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
