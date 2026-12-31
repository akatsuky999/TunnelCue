'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { html } = require('../source/view');
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 710 } });
    page.setDefaultTimeout(2800);
    const errors = [],
      requests = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (e) => {
      if (e.type() === 'error') errors.push(e.text());
    });
    await page.route('**/*', (r) => {
      requests.push(r.request().url());
      return r.abort();
    });
    await page.evaluate(() => {
      window.posted = [];
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.posted.push(m) });
    });
    await page.setContent(html());
    const send = async (msg) =>
      page.evaluate((o) => window.dispatchEvent(new MessageEvent('message', { data: o })), msg);
    const sent = async (type) =>
      page.evaluate((t) => window.posted.filter((m) => !t || m.type === t), type);
    const last = async (type) => (await sent(type)).at(-1);
    const click = (sel) => page.locator(sel).click();
    const menu = (label) => page.locator('#menu').getByText(label, { exact: true }).click();
    const input = page.locator('#input'),
      now = Date.now();
    const project = '/demo/project';
    const threads = [
      {
        id: 'a',
        title: '检查训练曲线',
        phase: 'running',
        updated: now,
        project,
        preview: '新的 loss 数据',
      },
      {
        id: 'b',
        title: '修改日志格式',
        phase: 'history',
        updated: now - 86400000,
        project,
        preview: '读取最近一轮训练日志',
        pinned: true,
      },
      {
        id: 'c',
        title: '归档记录',
        phase: 'history',
        updated: now - 86400000 * 5,
        project,
        archived: true,
      },
      { id: 'd', title: '新对话', phase: 'draft', updated: now, project },
    ];
    const approval = {
      label: '运行命令',
      body: 'sample',
      root: project,
      id: 'confirm-a',
      confirm: '允许一次',
    };
    const render = (id, other = {}) =>
      send({
        type: 'state',
        id,
        threads,
        project,
        phase: threads.find((t) => t.id === id).phase,
        title: threads.find((t) => t.id === id).title,
        plan: 'confirmed',
        rules: { version: 1 },
        permission: 'ask',
        items: id === 'd' ? [] : [{ kind: 'user', id: 'q', text: '样例任务' }],
        models: [],
        ...other,
      });
    await render('a', { approval });
    assert.ok(await page.isVisible('#pending'));
    await click('#new');
    assert.equal((await last()).type, 'new');
    threads[0].approval = true;
    await render('d', { draft: '先前的草稿' });
    assert.equal(await input.inputValue(), '先前的草稿');
    assert.ok(await page.isVisible('#handoff'));
    assert.match(await page.textContent('#handoff'), /等待批准/);
    await input.fill('独立草稿 D');
    await click('#handoff');
    assert.deepEqual(await last('draft'), { session: 'd', type: 'draft', text: '独立草稿 D' });
    assert.equal((await last()).id, 'a');
    await render('a', { approval });
    assert.ok(await page.isVisible('#pending'));
    await click('#back');
    assert.ok(await page.isVisible('#history'));
    assert.equal(await page.locator('.threadRow').count(), 3);
    await click('#activeTab');
    assert.equal(await page.locator('.threadRow').count(), 1);
    await click('#archivedTab');
    assert.equal(await page.locator('.threadRow').count(), 1);
    await click('#recentTab');
    await page.fill('#filter', '归档记录');
    assert.equal(await page.locator('.threadRow').count(), 1);
    await page.fill('#filter', '最近一轮');
    await page.keyboard.press('Enter');
    assert.equal((await last('switch')).id, 'b');
    await render('b', { draft: '继续用新格式' });
    assert.equal(await input.inputValue(), '继续用新格式');
    assert.ok(await page.isEnabled('#send'));
    await click('#send');
    const ask = await last('ask');
    assert.equal(ask.session, 'b');
    await click('#back');
    await click('.selectThread[data-id=d]');
    await render('d');
    assert.equal(await input.inputValue(), '独立草稿 D');
    assert.ok(await page.isEnabled('#send'));
    await send({ type: 'ack', ok: true, clientId: ask.clientId, session: 'b' });
    assert.equal(await input.inputValue(), '独立草稿 D');
    await click('#thread');
    await click('.selectThread[data-id=b]');
    await render('b');
    assert.equal(await input.inputValue(), '');
    await input.fill('这段不能丢');
    await click('#send');
    const ask2 = await last('ask');
    await input.fill('保留尚未发送的文本');
    await send({ type: 'ack', ok: true, clientId: ask2.clientId, session: 'b' });
    assert.equal(await input.inputValue(), '保留尚未发送的文本');
    await send({ type: 'history' });
    await click('.threadActions[data-id=b]');
    await menu('取消置顶');
    assert.deepEqual(await last('pin'), { id: 'b', type: 'pin', session: 'b', value: false });
    await click('.threadActions[data-id=d]');
    await menu('归档');
    assert.deepEqual(await last('archive'), {
      id: 'd',
      type: 'archive',
      session: 'b',
      value: true,
    });
    await click('.threadActions[data-id=a]');
    assert.ok(await page.locator('#menu').getByText('删除对话…').locator('..').isDisabled());
    await page.keyboard.press('Escape');
    await click('.threadActions[data-id=d]');
    await menu('重命名');
    await page.fill('#name', '另一个标题');
    await page.press('#name', 'Enter');
    assert.equal((await last('rename')).id, 'd');
    await click('.threadActions[data-id=d]');
    await menu('删除对话…');
    assert.equal((await sent('forget')).length, 0);
    await menu('确认删除');
    assert.equal((await last('forget')).id, 'd');
    for (const width of [245, 300, 410, 530]) {
      await page.setViewportSize({ width, height: 560 });
      await page.evaluate((w) => document.body.classList.toggle('vscode-dark', w < 400), width);
      assert.equal(
        await page.evaluate(
          () =>
            document.getElementById('threads').scrollWidth <=
            document.getElementById('threads').clientWidth,
        ),
        true,
      );
    }
    await page.keyboard.press('Escape');
    await page.press('#input', 'Meta+n');
    assert.equal((await last()).type, 'new');
    await send({ type: 'newChat' });
    assert.equal((await sent('new')).length, 3);
    await render('b', { historyError: '存储暂停' });
    assert.ok(await page.isVisible('#historyError'));
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log(
      'PASS · session navigation, background approval return, draft restore, late acknowledgements, search, pin/archive/rename/delete, shortcuts, four widths, no network',
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
