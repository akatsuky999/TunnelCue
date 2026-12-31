'use strict';
const { chromium } = require('playwright');
const { html } = require('../source/view');
const { project } = require('../source/timeline');
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 420, height: 840 } }),
      errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.evaluate(() => (window.acquireVsCodeApi = () => ({ postMessage: () => {} })));
    await p.setContent(html());
    const items = project([
      { id: 'u', kind: 'user', text: '队列状态' },
      ...Array.from({ length: 100 }, (_, i) => ({
        id: 'c' + i,
        kind: 'tool',
        tool: 'terminal',
        time: Date.now(),
        body: 'x'.repeat(8192),
        text: '执行命令',
      })),
      { id: 'reply', kind: 'assistant', text: '开头\n\n' },
    ]);
    const result = await p.evaluate(async (items) => {
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const input = document.getElementById('input');
      window.postMessage(
        {
          type: 'state',
          seq: 1,
          id: 't',
          phase: 'running',
          models: [],
          items,
          queue: [],
          refs: [],
          started: Date.now(),
        },
        '*',
      );
      await raf();
      await raf();
      const frames = [],
        events = [],
        delays = [],
        long = [];
      const obs = new PerformanceObserver((list) =>
        long.push(...list.getEntries().map((e) => e.duration)),
      );
      obs.observe({ type: 'longtask' });
      const original = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) =>
        original((time) => {
          const a = performance.now();
          cb(time);
          frames.push(performance.now() - a);
        });
      for (let i = 0; i < 120; i++) {
        const a = performance.now();
        input.value = '正在核对样例 ' + i;
        input.dispatchEvent(new Event('input'));
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'delta',
              seq: i + 2,
              id: 'reply',
              session: 't',
              delta: i % 8 ? '追加一段可见文本。' : '\n\n**结论** ',
            },
          }),
        );
        events.push(performance.now() - a);
        await new Promise((r) => original(r));
        delays.push(performance.now() - a);
      }
      obs.disconnect();
      const p95 = (a) => Number(a.sort((x, y) => x - y)[Math.floor(a.length * 0.95)]?.toFixed(3));
      return {
        samples: events.length,
        activityLines: document.querySelectorAll('.work').length,
        hiddenPre: document.querySelectorAll('.steps pre').length,
        renderP95: p95(frames),
        dispatchP95: p95(events),
        toNextFrameP95: p95(delays),
        longTasks: long.length,
        textBytes: document.getElementById('messages').innerText.length,
      };
    }, items);
    console.log(JSON.stringify({ ...result, errors }));
    if (errors.length || !result.textBytes || result.activityLines !== 1 || result.hiddenPre !== 0)
      process.exitCode = 1;
  } finally {
    await b.close();
  }
})();
