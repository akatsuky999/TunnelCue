'use strict';
const { chromium } = require('playwright');
const { html } = require('../source/view');
const timeline = require('../source/timeline');
const assert = require('node:assert/strict');

(async () => {
  const thread = {
    items: Array.from({ length: 121 }, (_, i) => [
      { id: 'u' + i, kind: 'user', text: '第 ' + (i + 1) + ' 轮提问' },
      {
        id: 'a' + i,
        kind: 'assistant',
        text: '第 ' + (i + 1) + ' 轮回复。\n\n' + '记录 '.repeat(40),
        complete: true,
      },
    ]).flat(),
  };
  const pages = [timeline.page(thread)];
  while (pages.at(-1).older) {
    timeline.move(thread, 'older');
    pages.push(timeline.page(thread));
    assert(pages.length <= 12);
  }
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 350, height: 680 },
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
    let seq = 0;
    const show = async (index, extra = {}) => {
      const state = {
        type: 'state',
        seq: ++seq,
        id: 'a',
        project: '/demo',
        phase: 'history',
        title: '合成对话',
        plan: 'confirmed',
        models: [],
        refs: [],
        queue: [],
        ...pages.at(index),
        ...extra,
      };
      await page.evaluate((payload) => {
        window.dispatchEvent(new MessageEvent('message', { data: payload }));
        return new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
      }, state);
      assert((await page.locator('#messages .user').count()) <= 36);
    };
    const click = async (selector, expected) => {
      await page.locator(selector).click();
      assert.equal(await page.evaluate(() => sent.at(-1).type), expected);
    };
    await show(0, { historyError: '历史暂时无法读取', canRetryHistory: true });
    await click('#retryHistory', 'retryHistory');
    await show(0);
    assert(!(await page.locator('#historyError').isVisible()));
    const input = page.locator('#input'),
      turns = page.locator('#messages .user');
    await input.fill('尚未发送的草稿');
    for (let i = 1; i < pages.length; i++) {
      await click('#earlier', 'older');
      await show(i);
      assert((await turns.first().innerText()).startsWith(pages[i].items[0].text));
    }
    assert(!(await page.locator('#earlier').isVisible()));
    assert((await turns.first().innerText()).startsWith('第 1 轮提问'));
    await click('#newer', 'newer');
    await show(-2);
    await click('#returnLatest', 'latest');
    await show(0);
    assert.equal(await input.inputValue(), '尚未发送的草稿');
    assert((await turns.last().innerText()).startsWith('第 121 轮提问'));
    assert(!(await page.locator('#returnLatest').isVisible()));
    assert.deepEqual(errors, []);
    console.log(
      'PASS 121 turns, earlier/newer/latest, 36-turn DOM bound, draft preserved, retry entry, no network',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
