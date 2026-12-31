'use strict';
const { isDeepStrictEqual: same } = require('node:util');

class ViewFeed {
  reset() {
    this.last = undefined;
  }
  state(next) {
    const old = this.last;
    this.last = next;
    if (
      !old ||
      !next.id ||
      next.id !== old.id ||
      next.project !== old.project ||
      next.seq !== old.seq + 1
    )
      return next;
    let keep = 0;
    const count = Math.min(next.items.length, old.items.length);
    while (keep < count && same(next.items[keep], old.items[keep])) keep++;
    const packet = { ...next, type: 'patch', base: old.seq, keep, items: next.items.slice(keep) };
    for (const name of ['threads', 'models', 'executionPlan', 'proposal']) {
      if (same(old[name], next[name])) {
        (packet.retain ??= []).push(name);
        delete packet[name];
      }
    }
    return packet;
  }
  delta({ session, id, seq, delta }) {
    const last = this.last;
    if (!last || last.id !== session || last.seq + 1 !== seq) return this.reset();
    const i = last.items.findLastIndex((x) => x.id === id && x.kind === 'assistant' && !x.complete);
    if (i < 0) return this.reset();
    const items = last.items.slice();
    items[i] = { ...items[i], text: items[i].text + delta };
    this.last = { ...last, seq, items };
  }
}
module.exports = { ViewFeed };
