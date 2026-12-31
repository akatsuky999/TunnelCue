'use strict';
const { chromium } = require('playwright');
const { setup } = require('./sidebar-fixture');
const { until } = require('./fixture');
const { randomUUID } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const { NAME, PROVIDER } = require('../source/oauth');
const { digest } = require('../source/policy');
const fs = require('node:fs/promises'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
const model = 'gpt-6.3-astra';
const plan = [
  { step: '核对训练集与验证集划分', status: 'completed' },
  { step: '检查训练日志和验证指标', status: 'inProgress' },
  { step: '汇总各折结果并标明异常', status: 'pending' },
];
const cmd = {
  id: 'cmd1',
  type: 'commandExecution',
  command: 'python -u train.py --fold 03 --seed 28',
};
const log = Array.from(
  { length: 8 },
  (_, i) =>
    'Epoch ' +
    String(i + 1).padStart(2, '0') +
    '/30   loss ' +
    (0.63 - i * 0.055).toFixed(3) +
    '   auc ' +
    (0.72 + i * 0.022).toFixed(3),
).join('\n');
let large = false,
  saveFails = false;
function snapshot(a) {
  if (saveFails) throw Error('模拟本机快照延迟');
  const { thread } = a,
    turn = a.lastCompleted.turn,
    pin = '0.179.0';
  const raw = Buffer.from(
    JSON.stringify({
      type: 'session_meta',
      payload: {
        id: thread,
        session_id: thread,
        originator: NAME,
        model_provider: PROVIDER,
        cli_version: pin,
      },
    }) +
      '\n' +
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: turn } }) +
      '\n',
  );
  return {
    format: 'codex-native-1',
    thread,
    turn,
    model,
    pin,
    name: 'sessions/2026/12/30/rollout-2026-12-30T09-00-00-' + thread + '.jsonl',
    root: a.root.toString(),
    host: a.channel.info.host,
    cwd: a.root.path,
    window: 0,
    rulesHash: a.profiles.get(thread).hash,
    bytes: large ? 124 * 1024 * 1024 : raw.length,
    checksum: digest(raw),
    rollout: gzipSync(raw).toString('base64'),
  };
}
async function run() {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-browser-'));
  const errors = [],
    cleanup = [],
    requests = [];
  const m = setup({ after: (fn) => cleanup.push(fn) }, false, {
    base,
    capture: snapshot,
    open: async (a, m) => {
      a.thread = randomUUID();
      a.permissions.set(a.thread, 'ask');
      a.profiles.set(a.thread, a.prepareProfile(m.modelInfo.models));
      return m.modelInfo;
    },
  });
  const p = await browser.newPage({
    viewport: { width: 426, height: 804 },
    deviceScaleFactor: 1.5,
    reducedMotion: 'reduce',
  });
  p.setDefaultTimeout(4200);
  let last = Promise.resolve();
  try {
    m.modelInfo = {
      model,
      models: [
        {
          id: model,
          label: 'GPT-6.3-Astra',
          effort: 'high',
          efforts: ['low', 'medium', 'high', 'xhigh'],
        },
      ],
    };
    await until(() => m.state.id && m.api.status().historyReady && m.state.rules?.version);
    await m.send('connect');
    await m.send('permission', { mode: 'ask' });
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/*', (route) => {
      errors.push('external network');
      return route.abort();
    });
    const prev = m.view.webview.postMessage.bind(m.view.webview);
    await p.exposeFunction('host', async (msg) => {
      requests.push(msg);
      if (msg.type === 'ready' && msg.incremental) m.incremental = true;
      await m.recv(msg);
    });
    let dropNext = false;
    m.view.webview.postMessage = (msg) => {
      return (last = last
        .then(async () => {
          await prev(msg);
          if (
            dropNext &&
            ['patch', 'delta'].includes(msg.type) &&
            JSON.stringify(msg).includes('正在检查')
          ) {
            dropNext = false;
            return true;
          }
          await p.evaluate(
            (data) => window.dispatchEvent(new MessageEvent('message', { data })),
            msg,
          );
          return true;
        })
        .catch((e) => {
          errors.push(e.message);
          return false;
        }));
    };
    await p.evaluate(() => {
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.host(m) });
    });
    await p.setContent(m.view.webview.html);
    const l = (selector) => p.locator(selector);
    const click = (selector) => l(selector).click();
    const wait = (selector) => l(selector).first().waitFor();
    const frames = () =>
      p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    const shot = async (name) => {
      await frames();
      if (process.argv[2]) await p.screenshot({ path: path.join(process.argv[2], name + '.png') });
    };
    const fit = async () => {
      await frames();
      const result = await p.evaluate(() =>
        [
          'main',
          'footer',
          'messages',
          'planDock',
          'liveTools',
          'bar',
          'controls',
          'menu',
          'pending',
        ].flatMap((id) => {
          const el = document.getElementById(id);
          if (el.hidden || el.clientWidth === 0) return [];
          return el.scrollWidth > el.clientWidth + 1 ? [[id, el.scrollWidth, el.clientWidth]] : [];
        }),
      );
      assert.deepEqual(result, []);
      const { height } = p.viewportSize();
      const rect = await l('#footer').boundingBox();
      assert.ok(
        rect.y >= 0 && rect.y + rect.height <= height + 1,
        'footer clipped ' + JSON.stringify(rect),
      );
    };
    const theme = (dark) =>
      p.evaluate((on) => {
        document.body.classList.toggle('vscode-dark', on);
        const vars = {
          '--vscode-foreground': '#d6d6d6',
          '--vscode-descriptionForeground': '#aaa',
          '--vscode-sideBar-background': '#202020',
          '--vscode-editor-background': '#292929',
          '--vscode-textLink-foreground': '#8cbfff',
          '--vscode-errorForeground': '#fd9595',
        };
        for (const [k, v] of Object.entries(vars))
          document.documentElement.style.setProperty(k, on ? v : '');
      }, dark);
    await wait('#modelName:text-is("GPT-6.3-Astra")');
    await l('#input').fill('检查第 3 折的训练进度并汇总验证结果。');
    await click('#send');
    await until(() => m.agent.active);
    const event = m.agent.event;
    event('phase', { id: 'p', phase: 'commentary' });
    event('delta', { itemId: 'p', delta: '数据划分已核对。' });
    await wait('.commentary');
    dropNext = true;
    event('delta', { itemId: 'p', delta: '正在检查' });
    await until(() => !dropNext);
    event('delta', { itemId: 'p', delta: '第 3 折的验证指标。' });
    await wait('.commentary:has-text("正在检查第 3 折")');
    assert.equal(requests.filter((x) => x.type === 'ready').length, 2);
    event('message', {
      id: 'p',
      phase: 'commentary',
      text: '数据划分已核对。正在检查第 3 折的验证指标。',
    });
    event('plan', { plan, explanation: '以验证集的 AUC 为准，保留各折日志。' });
    event('working', cmd);
    event('output', { id: cmd.id, delta: log });
    await wait('.liveCmdHead');
    assert.equal(await l('.consoleLog').innerText(), '');
    assert.equal(m.eventsSent.filter((x) => x.type === 'terminal').length, 0);
    await click('.liveCmdHead');
    await wait('.consoleLog:has-text("08/30")');
    await l('.planToggle').press('Enter');
    await wait('#planDetails .planList');
    assert.equal(await l('#planDetails li').count(), 3);
    assert.equal(
      await l('#planDetails [aria-current=step]')
        .innerText()
        .then((x) => x.includes('检查训练日志')),
      true,
    );
    assert.equal(await l('.planToggle .planCount').innerText(), '1 / 3');
    await l('#input').focus();
    await fit();
    await shot('live');
    await theme(true);
    await shot('live-dark');
    for (const [width, height] of [
      [228, 430],
      [270, 630],
      [369, 630],
      [620, 720],
      [730, 550],
    ]) {
      await p.setViewportSize({ width, height });
      await fit();
    }
    await p.setViewportSize({ width: 426, height: 804 });
    await theme(false);
    await click('.logActions button[title="放大输出"]');
    assert.ok(await l('.liveCmd.larger').isVisible());
    event('output', { id: cmd.id, delta: '\n' + log.repeat(60) + '\nstream tail <img src=x>\n' });
    await wait('.consoleLog:has-text("stream tail")');
    assert.equal(await l('.consoleLog img').count(), 0);
    await click('.logFollow');
    await l('.consoleLog').evaluate((el) => (el.scrollTop = 0));
    event('output', { id: cmd.id, delta: 'end-of-line' });
    await wait('.consoleLog:has-text("end-of-line")');
    assert.equal(await l('.consoleLog').evaluate((el) => el.scrollTop), 0);
    await click('.logFollow');
    assert.ok(await l('.consoleLog').evaluate((el) => el.scrollTop > 0));
    await click('.logFollow');
    const reading = await l('.consoleLog').textContent();
    event('output', { id: cmd.id, delta: 'z'.repeat(52000) + 'rolling end' });
    await wait('.logClip:has-text("有新输出")');
    assert.equal(await l('.consoleLog').textContent(), reading);
    await click('.logFollow');
    await wait('.consoleLog:has-text("rolling end")');
    assert.equal((await l('.consoleLog').textContent()).length, 36000);
    await click('.logActions button[title="缩小输出"]');
    await click('.planEdit');
    await wait('#steerMode');
    await l('#input').fill('请加入按被试分组的结果。');
    await click('#send');
    await until(() => m.agent.steered);
    assert.equal(m.agent.steered.text, '请加入按被试分组的结果。');
    await until(() => !m.state.staging);
    const auth = m.agent.authorize('command', 'echo check', m.root.path);
    await wait('#pending');
    assert.ok(!(await l('#planDock').isVisible()) && !(await l('#liveTools').isVisible()));
    await fit();
    await click('#reject');
    assert.equal(await auth, false);
    await wait('#planDock');
    await wait('.consoleLog:has-text("rolling end")');
    event('tool', {
      ...cmd,
      aggregatedOutput: 'authoritative terminal text',
      exitCode: 0,
      status: 'completed',
    });
    await wait('.liveCmd.finished .consoleLog:has-text("authoritative")');
    event('plan', { plan: plan.map((x) => ({ ...x, status: 'completed' })) });
    await wait('.planCount:has-text("3 / 3")');
    event('message', { id: 'final', text: '第 3 折已完成。', phase: 'final_answer' });
    m.agent.lastCompleted = { thread: m.agent.thread, turn: randomUUID() };
    m.agent.done();
    await wait('.planArchive');
    assert.ok(!(await l('#planDock').isVisible()));
    await click('.liveCmdHead');
    await click('.planArchive summary');
    await wait('.planArchive li');
    assert.equal(await l('.planArchive li').count(), 3);
    await until(() => m.state.recovery?.canVerify);
    await click('#checkpoint');
    await wait('#menu [data-action=verify]');
    await click('#menu [data-action=verify]');
    await until(() => m.state.recovery?.verified);
    await click('#checkpoint');
    await shot('checkpoint');
    await p.keyboard.press('Escape');
    large = true;
    saveFails = true;
    await m.send('ask', { text: '请确认日志文件的保存状态。' });
    m.agent.lastCompleted = { thread: m.agent.thread, turn: randomUUID() };
    m.agent.done();
    await wait('#restoreAlert');
    await click('#restoreAlert');
    await wait('#menu [data-action=retry]');
    await shot('retry');
    saveFails = false;
    await click('#menu [data-action=retry]');
    await until(() => m.state.recovery?.severity === 2 && m.state.recovery?.kind === 'saved');
    await click('#checkpoint');
    await wait('#menu [data-action=handoff]');
    await shot('capacity');
    await click('#menu [data-action=handoff]');
    await until(() => m.state.phase === 'draft');
    await p.waitForFunction(() => document.querySelector('#input').value.includes('下一步'));
    assert.equal(m.agents.length, 1);
    assert.equal(m.state.permission, 'ask');
    assert.deepEqual(m.errors, []);
    assert.deepEqual(errors, []);
    console.log(
      'PASS host → webview: synchronized plan + inline command stream, loss recovery, no cross-input, approval priority, same-turn steering, checkpoint verification, retry and handoff, light/dark and 5 layouts',
    );
  } catch (error) {
    console.error('UI errors:', errors.slice(-3), 'Host:', m.errors, 'phase:', m.state?.phase);
    if (process.argv[2]) await p.screenshot({ path: path.join(process.argv[2], 'problem.png') });
    throw error;
  } finally {
    await m.ext.deactivate();
    for (const f of cleanup) await f();
    await browser.close();
    await fs.rm(base, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(e.stack.slice(-1400));
  process.exitCode = 1;
});
