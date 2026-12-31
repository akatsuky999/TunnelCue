'use strict';
const { setup } = require('./sidebar-fixture');
const { setTimeout: delay } = require('node:timers/promises');
const { until } = require('./fixture');
const assert = require('node:assert/strict');
const cap = require('../source/live').CAP;
const { performance } = require('node:perf_hooks');
async function main() {
  const cleanup = [];
  const m = setup({ after: (f) => cleanup.push(f) });
  const sessions = [],
    all = new Map();
  const report = {
    sessions: 4,
    bytesOffered: 0,
    posts: 0,
    changedView: 0,
    packets: 0,
    liveBytes: 0,
    maxTail: 0,
    finalReceipts: 0,
    wrongOwner: 0,
  };
  const post = m.view.webview.postMessage.bind(m.view.webview);
  try {
    m.incremental = true;
    await m.send('ready', { incremental: 1 });
    m.view.webview.postMessage = async (packet) => {
      report.posts++;
      if (packet.type === 'terminal') {
        const s = all.get(packet.session);
        if (!s || s.id !== m.state.id || s.turn !== packet.turn || s.token !== packet.token)
          report.wrongOwner++;
        const before = s.text || '';
        if (packet.replace) s.text = packet.output;
        else {
          assert.equal(packet.baseRevision, s.rev);
          assert.equal(before.length, packet.from);
          s.text = before.slice(packet.drop) + packet.output;
        }
        s.rev = packet.revision;
        report.maxTail = Math.max(report.maxTail, s.text.length);
        report.packets++;
        report.liveBytes += Buffer.byteLength(JSON.stringify(packet));
        if (packet.done) report.finalReceipts++;
        await delay(65);
        return true;
      }
      if (packet.type === 'state' || packet.type === 'patch')
        assert.ok(!JSON.stringify(packet.items).includes('only-in-live-'));
      await post(packet);
      m.eventsSent.length = 0;
      return true;
    };
    for (let i = 0; i < report.sessions; i++) {
      if (i) await m.send('new');
      await m.ask();
      const id = m.state.id,
        turn = m.state.turn;
      const owner = { id, turn, agent: m.agent, idx: i };
      sessions.push(owner);
      all.set(id, owner);
      owner.agent.event('working', {
        type: 'commandExecution',
        id: 'shared-local-id',
        command: 'echo only-in-live-' + i,
      });
      owner.agent.event('plan', { plan: [{ status: 'inProgress', step: 'Command ' + i }] });
    }
    const started = performance.now();
    let high = 0;
    for (let i = 0; i < 16; i++) {
      const s = sessions[i % 4];
      await m.send('switch', { id: s.id });
      report.changedView++;
      s.token = 'watch-' + i;
      await m.send('watchCommand', {
        turn: s.turn,
        token: s.token,
        id: 'shared-local-id',
        open: true,
      });
      for (let n = 0; n < 16; n++) {
        for (const owner of sessions) {
          const prefix = 'only-in-live-' + owner.idx + ' part ' + i + '-' + n + '\n';
          const delta = prefix + 'x'.repeat(131072 - prefix.length - 1) + '\n';
          report.bytesOffered += Buffer.byteLength(delta);
          owner.agent.event('output', { id: 'shared-local-id', delta });
          owner.agent.event('usage', {
            last: { totalTokens: 1234 + i * 16 + n },
            modelContextWindow: 258400,
          });
        }
        await delay(12);
        if (n === 3 || n === 11) {
          assert.equal(m.state.id, s.id);
          if (s.text)
            for (const other of sessions)
              if (s !== other) assert.ok(!s.text.includes('only-in-live-' + other.idx));
        }
        high = Math.max(high, process.memoryUsage().heapUsed);
      }
    }
    for (const s of sessions) {
      s.agent.event('tool', {
        id: 'shared-local-id',
        type: 'commandExecution',
        status: 'completed',
        command: 'echo only-in-live-' + s.idx,
        exitCode: 0,
        aggregatedOutput: 'final-' + s.idx,
      });
      s.agent.event('plan', { plan: [{ status: 'completed', step: 'Command ' + s.idx }] });
      s.agent.done();
    }
    await until(() => m.state.phase === 'ready');
    assert.equal(report.wrongOwner, 0);
    assert.equal(report.finalReceipts, 1);
    assert.equal(sessions.at(-1).text, 'final-3');
    assert.ok(report.maxTail <= cap);
    assert.ok(report.packets > 16 && report.liveBytes < report.bytesOffered / 8);
    for (const s of sessions) {
      await m.send('switch', { id: s.id });
      assert.equal(m.state.phase, 'ready');
      const plan = m.state.items.find((x) => x.kind === 'plan');
      assert.equal(plan.steps[0].step, 'Command ' + s.idx);
      assert.equal(plan.steps[0].status, 'completed');
      assert.ok(!m.state.terminals);
    }
    assert.equal(m.errors.length, 0);
    console.log(
      JSON.stringify(
        {
          ...report,
          elapsedMs: Math.round(performance.now() - started),
          sampledProcessHeapMiB: Math.round(high / 1024 / 1024),
          scope:
            '128 MiB synthetic output from four mocked agents. One visible, changing subscriber with 65 ms delivery latency. Same item identifier in every conversation.',
        },
        null,
        2,
      ),
    );
  } finally {
    for (const f of cleanup) await f();
  }
}
main().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
