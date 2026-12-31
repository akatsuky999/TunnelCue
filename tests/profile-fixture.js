'use strict';
const { setup } = require('./sidebar-fixture');
const { until } = require('./fixture');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

async function profile(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tcx-test-'));
  const keys = new Map(),
    hosts = new Set();
  t.after(async () => {
    for (const host of hosts) await host.close();
    await fs.rm(base, { recursive: true, force: true });
  });
  async function boot(options = {}) {
    const cleanup = [];
    const m = setup({ after: (f) => cleanup.push(f) }, false, { ...options, base, keys });
    hosts.add(m);
    m.close = async () => {
      if (!hosts.delete(m)) return;
      await m.ext.deactivate();
      for (const f of cleanup) await f();
    };
    await until(
      () =>
        m.state.historyError ||
        (m.api.status().historyReady && m.state.id && m.state.rules.version),
    );
    return m;
  }
  return { base, keys, boot };
}
function complete(m, text = 'done') {
  m.agent.event('message', { id: randomUUID(), phase: 'final_answer', text });
  m.agent.done();
}
module.exports = { profile, complete };
