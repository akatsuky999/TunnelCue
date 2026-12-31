'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { html } = require('../source/view');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const p = await browser.newPage({
      viewport: { width: 400, height: 670 },
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
    });
    const shot = async (name, clip) => {
      if (process.argv[2])
        await p.screenshot({ path: path.join(process.argv[2], name + '.png'), clip });
    };
    const errors = [];
    p.setDefaultTimeout(3600);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (route) => {
      errors.push('Unexpected external request');
      return route.abort();
    });
    await p.evaluate(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage: (msg) => window.sent.push(msg) });
    });
    await p.setContent(html());
    const model = {
      id: 'gpt-6.3-astra',
      label: 'GPT-6.3-Astra',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      extras: ['persistent'],
    };
    const sizes = [128000, 256000, 512000, 872000];
    const usage = {
      modelContextWindow: 486400,
      last: { totalTokens: 124000 },
      total: { totalTokens: 421000 },
    };
    const state = {
      type: 'state',
      id: 'demo',
      seq: 0,
      project: '/demo',
      phase: 'ready',
      plan: 'confirmed',
      models: [model],
      model: model.id,
      effort: 'high',
      extras: { persistent: true },
      host: 'synthetic',
      title: '检查训练进度',
      items: [{ kind: 'user', id: 'test', text: '检查训练进度。' }],
      refs: [],
      queue: [],
      sizes,
      usage,
      canResize: true,
      resizing: false,
      window: 512000,
      nextWindow: 256000,
    };
    const update = async (changes = {}) => {
      Object.assign(state, changes);
      state.seq++;
      await p.evaluate(
        (data) => window.dispatchEvent(new MessageEvent('message', { data })),
        state,
      );
    };
    const last = () => p.evaluate(() => window.sent.at(-1));
    const click = (selector) => p.locator(selector).click();
    const option = (name) => p.locator('#menu').getByText(name, { exact: true });
    const escape = () => p.keyboard.press('Escape');
    async function fits() {
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const { width, height } = p.viewportSize();
      const box = await p.locator('#menu').boundingBox();
      assert.ok(
        box &&
          box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= width + 1 &&
          box.y + box.height <= height + 1,
        JSON.stringify({ width, height, box }),
      );
      const overflow = await p.evaluate(() =>
        ['menu', 'bar', 'controls'].filter((id) => {
          const el = document.getElementById(id);
          return el.scrollWidth > el.clientWidth + 1;
        }),
      );
      assert.deepEqual(overflow, [], JSON.stringify({ width, height, overflow }));
    }
    await update();
    await click('#model');
    await fits();
    assert.equal(await p.locator('#reasoning').inputValue(), '2');
    await escape();
    await click('#usage');
    await shot('context', { x: 0, y: 0, width: 400, height: 526 });
    const summary = p.locator('#menu .contextSummary');
    assert.equal(await p.locator('#menu button.selected .clip').innerText(), '512K');
    assert.match(await summary.innerText(), /124,000 \/ 486,400/);
    assert.match(await summary.innerText(), /421,000 tokens/);
    assert.equal(await p.locator('#menu .contextMeter').evaluate((el) => el.max), 486400);
    assert.equal(await p.locator('#menu .contextMeter').evaluate((el) => el.value), 124000);
    assert.equal(await p.locator('#menu .contextTitle span').last().innerText(), '25%');
    assert.equal(
      await p
        .locator('#menu .tag')
        .filter({ hasText: '新对话默认' })
        .locator('..')
        .locator('.clip')
        .innerText(),
      '256K',
    );
    for (const size of ['跟随模型', '128K', '256K', '512K', '872K', '自定义…'])
      assert.equal(await option(size).count(), 1);
    await option('128K').click();
    await shot('shrink', { x: 0, y: 0, width: 400, height: 408 });
    assert.ok(await p.locator('#keepWindow').isDisabled());
    assert.match(await p.locator('#keepWindow').innerText(), /先手动压缩/);
    await option('先压缩上下文').click();
    await option('取消').click();
    await option('256K').click();
    await shot('retain', { x: 0, y: 0, width: 400, height: 365 });
    await click('#keepWindow');
    assert.deepEqual(await last(), {
      type: 'window',
      session: 'demo',
      model: model.id,
      value: 256000,
      keep: true,
    });
    await update({ resizing: true });
    assert.ok(await p.locator('#model').isDisabled());
    await p.locator('#input').fill('待发草稿');
    assert.ok(await p.locator('#send').isDisabled());
    await update({ resizing: false, window: 256000 });
    assert.equal(await p.locator('#input').inputValue(), '待发草稿');
    await click('#usage');
    await option('跟随模型').click();
    await click('#keepWindow');
    assert.deepEqual(await last(), {
      type: 'window',
      session: 'demo',
      model: model.id,
      value: 0,
      keep: true,
    });
    await click('#usage');
    await option('自定义…').click();
    const custom = p.locator('#customWindow');
    for (const bad of ['50000', '1e5', '65000.5', '872001', '100000 trailing']) {
      await custom.fill(bad);
      assert.ok(await option('继续').isDisabled());
    }
    for (const ok of ['50001', '872000', '340001']) {
      await custom.fill(ok);
      assert.ok(await option('继续').isEnabled());
    }
    await shot('custom', { x: 0, y: 0, width: 400, height: 280 });
    await custom.press('Enter');
    assert.equal(await p.locator('#keepWindow').isEnabled(), true);
    await click('#keepWindow');
    assert.deepEqual(await last(), {
      type: 'window',
      session: 'demo',
      model: model.id,
      value: 340001,
      keep: true,
    });
    for (const [title, now] of [
      ['从下一次新对话开始', false],
      ['立即新建对话', true],
    ]) {
      await click('#usage');
      await option('872K').click();
      await option(title).click();
      assert.deepEqual(await last(), {
        type: 'window',
        session: 'demo',
        model: model.id,
        value: 872000,
        now,
      });
    }
    await update({ phase: 'history', canResize: true });
    await click('#usage');
    await option('512K').click();
    assert.equal(await p.locator('#keepWindow').isEnabled(), true);
    assert.equal(await p.getByRole('button', { name: '立即新建对话' }).isDisabled(), true);
    await escape();
    await escape();
    await update({ phase: 'ready', canResize: false, resizeReason: '正在保存' });
    await click('#usage');
    await option('512K').click();
    assert.match(await p.locator('#keepWindow').innerText(), /正在保存/);
    assert.ok(await p.locator('#keepWindow').isDisabled());
    await escape();
    await escape();
    await update({ canResize: true, persistent: true });
    for (const [width, height] of [
      [228, 440],
      [280, 690],
      [370, 708],
      [650, 860],
    ]) {
      await p.setViewportSize({ width, height });
      await p.evaluate(
        (dark) => {
          document.body.classList.toggle('vscode-dark', dark);
          for (const [key, value] of Object.entries({
            '--fg': '#eee',
            '--bg': '#191919',
            '--panel': '#242424',
            '--dim': '#aaa',
          }))
            document.body.style.setProperty(key, dark ? value : '');
        },
        width === 280 || width === 650,
      );
      await click('#model');
      await fits();
      assert.ok(await p.locator('#reasoning').isDisabled());
      await escape();
      await click('#usage');
      await fits();
      await option('自定义…').click();
      await fits();
      await custom.press('Escape');
      await option('512K').click();
      await fits();
      await escape();
      await escape();
    }
    await update({ sizes: [], persistent: false });
    await click('#usage');
    assert.equal(await option('自定义…').count(), 0);
    await escape();
    await update({ phase: 'draft', models: [], model: null, items: [] });
    await click('#model');
    assert.deepEqual(await last(), { type: 'connect', session: 'demo' });
    assert.equal(
      await p.evaluate(() => window.sent.some((m) => m.type === 'ask' || m.type === 'compact')),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      'PASS window confirmation, custom limits, history, drafts, keyboard, four widths and two themes',
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
