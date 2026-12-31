'use strict';
const { chromium } = require('playwright');
const { html } = require('../source/view');
const assert = require('node:assert/strict');
const path = require('node:path');
const version = require('../source/package.json').version;

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const p = await browser.newPage({
      viewport: { width: 396, height: 700 },
      deviceScaleFactor: 1.5,
      reducedMotion: 'reduce',
    });
    const errors = [];
    p.setDefaultTimeout(3500);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (r) => {
      errors.push('network');
      return r.abort();
    });
    await p.evaluate(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage: (msg) => sent.push(msg) });
    });
    await p.setContent(html());
    const shot = async (name) => {
      if (process.argv[2]) await p.screenshot({ path: path.join(process.argv[2], name + '.png') });
    };
    const model = {
      id: 'example',
      label: 'Demo',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      extras: ['persistent'],
    };
    const base = {
      type: 'state',
      enabled: true,
      plan: 'confirmed',
      phase: 'draft',
      setup: { host: 'test.example.invalid', user: 'tester', arch: 'x64' },
      contextId: 'test',
      id: 'work',
      project: '/srv/projects/atlas',
      version,
      items: [],
      queue: [],
      refs: [],
      models: [model],
      model: model.id,
      effort: 'high',
      rules: { version: 2 },
      sizes: [128000, 256000, 512000, 872000],
    };
    let seq = 0;
    const render = async (extra = {}) =>
      p.evaluate(
        (s) => {
          window.dispatchEvent(new MessageEvent('message', { data: s }));
          return new Promise((r) => requestAnimationFrame(() => r(true)));
        },
        { ...base, ...extra, seq: ++seq },
      );
    const button = (key) => p.locator(key);
    const click = (key) => button(key).click();
    const key = (name) => p.keyboard.press(name);
    const last = () => p.evaluate(() => window.sent.at(-1));
    const fits = async () => {
      const result = await p.evaluate(() => {
        const out = [];
        for (const id of ['setupScreen', 'main', 'footer', 'controls', 'bar', 'menu', 'header']) {
          const el = id === 'header' ? document.querySelector(id) : document.getElementById(id);
          const rect = el.getBoundingClientRect();
          if (
            rect.width &&
            (el.scrollWidth > el.clientWidth + 1 ||
              rect.right > window.innerWidth + 1 ||
              rect.left < -1 ||
              rect.bottom > window.innerHeight + 1)
          )
            out.push({ id, delta: el.scrollWidth - el.clientWidth, rect: rect.toJSON() });
        }
        return out;
      });
      assert.deepEqual(result, [], JSON.stringify([p.viewportSize(), result]));
    };
    await render({ plan: 'offline', phase: 'offline', id: undefined, models: [] });
    await fits();
    assert(await button('#connect').isVisible());
    assert(!(await button('#quick').isVisible()));
    assert(!(await button('#help').isVisible()));
    assert.equal(await button('#effort').textContent(), '');
    assert.equal(await p.getByText('atlas', { exact: true }).filter({ visible: true }).count(), 1);
    assert(
      await p
        .locator('#connect')
        .evaluate(
          (el) =>
            Math.abs(el.getBoundingClientRect().x + el.offsetWidth / 2 - window.innerWidth / 2) < 2,
        ),
    );
    await shot('sign-in');
    await render();
    await fits();
    assert(await button('#quick').isVisible());
    assert(!(await button('#help').isVisible()));
    assert.equal(await button('#bar #manageUsage').count(), 1);
    await shot('empty');
    await click('#settings');
    await fits();
    await shot('settings');
    for (const type of ['advanced', 'enter', 'follow']) {
      const b = button('#menu [data-submenu="' + type + '"]');
      await b.focus();
      await key('ArrowRight');
      assert.equal(await button('#menu').getAttribute('data-control'), type);
      await fits();
      await key('Escape');
      assert(await b.evaluate((x) => document.activeElement === x));
    }
    await click('#menu [data-submenu="enter"]');
    await p.getByRole('menuitemradio', { name: '始终 ⌘Enter 发送' }).click();
    assert.deepEqual(await last(), {
      type: 'pref',
      session: 'work',
      contextId: 'test',
      key: 'enter',
      value: 'cmdAlways',
    });
    await click('#settings');
    await click('#menu [data-submenu="follow"]');
    await p.getByRole('menuitemradio', { name: '即时补充' }).click();
    assert.equal((await last()).value, 'steer');
    await click('#permission');
    await fits();
    await shot('approval-menu');
    assert.equal(
      await button('#menu [aria-checked="true"]').first().getAttribute('data-mode'),
      'ask',
    );
    await click('#menu .learn');
    assert.match(await button('#menu').innerText(), /项目外/);
    await key('Escape');
    await key('Escape');
    const failure = { kind: 'error', id: 'e', text: '远端暂时不可用。' };
    await render({ phase: 'error', items: [failure] });
    assert.equal(
      await p.getByText(failure.text, { exact: true }).filter({ visible: true }).count(),
      1,
    );
    await shot('disconnected');
    await render({ phase: 'error', items: [{ kind: 'user', id: 'q', text: '检查目录' }, failure] });
    assert.equal(
      await p.getByText(failure.text, { exact: true }).filter({ visible: true }).count(),
      1,
    );
    await click('#retryConnection');
    assert.equal((await last()).type, 'connect');
    for (const [width, height, chat, theme] of [
      [228, 420, 13, 'vscode-light'],
      [268, 460, 16, 'vscode-dark'],
      [300, 600, 18, 'vscode-dark'],
      [375, 740, 13, 'vscode-high-contrast'],
      [394, 704, 13, 'vscode-light'],
      [750, 680, 16, 'vscode-dark'],
      [1050, 840, 15, 'vscode-light'],
    ]) {
      await p.setViewportSize({ width, height });
      await p.evaluate((cls) => (document.body.className = cls), theme);
      const long = {
        fonts: { chat },
        project: '/srv/projects/' + '测试文件夹'.repeat(8) + '-sample',
      };
      await render(long);
      await fits();
      await click('#settings');
      await fits();
      await click('#menu [data-submenu="enter"]');
      await fits();
      await key('Escape');
      await key('Escape');
      await click('#usage');
      await fits();
      await key('Escape');
      await render({ ...long, enabled: false, setup: { tunnel: 'demo-' + 'a'.repeat(74) } });
      await fits();
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS settings navigation, keyboard focus, reconnect, long labels, 7 sizes, font scaling and three themes',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
