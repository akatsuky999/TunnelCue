'use strict';

const CAP = 36000,
  MAX_COMMANDS = 16;
const truncate = (s, n) => (s.length <= n ? s : s.slice(0, n) + '…');
const cut = (s, n) =>
  s.length <= n ? s : s.slice(s.length - n + (/[\udc00-\udfff]/.test(s[s.length - n]) ? 1 : 0));
const idOK = (id) => typeof id === 'string' && id.length > 0 && id.length <= 512;
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
const terminalControls = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
function plain(text, limit = 1024) {
  return truncate(
    typeof text === 'string'
      ? text
          .slice(0, limit + 1)
          .replace(controls, '')
          .replace(/\r/g, '')
      : '',
    limit,
  );
}

class Tail {
  constructor(limit = CAP) {
    this.limit = limit;
    this.value = '';
    this.esc = '';
    this.cr = false;
    this.clipped = false;
    this.dropped = 0;
  }
  push(raw) {
    if (typeof raw !== 'string' || !raw) return;
    let start = 0,
      value = this.value;
    const append = (end) => {
      if (end <= start) return;
      const bytes = raw.slice(start, end);
      if (this.cr) {
        if (bytes[0] !== '\n') value = value.slice(0, value.lastIndexOf('\n') + 1);
        this.cr = false;
      }
      value += bytes;
      if (value.length > this.limit * 2) {
        const tail = cut(value, this.limit);
        this.dropped += value.length - tail.length;
        value = Buffer.from(tail, 'utf16le').toString('utf16le');
        this.clipped = true;
      }
    };
    let i = 0;
    while (i < raw.length) {
      if (this.esc) {
        const c = raw[i++];
        if (this.esc === 'esc') {
          this.esc = c === '[' ? 'csi' : ']PX^_'.includes(c) ? 'osc' : c === '\x1b' ? 'esc' : '';
        } else if (this.esc === 'csi') {
          if (c >= '@' && c <= '~') this.esc = '';
          else if (c === '\x1b') this.esc = 'esc';
        } else {
          if (c === '\x07' || c === '\x9c' || (this.esc === 'end' && c === '\\')) this.esc = '';
          else this.esc = c === '\x1b' ? 'end' : 'osc';
        }
        start = i;
        continue;
      }
      terminalControls.lastIndex = i;
      const match = terminalControls.exec(raw);
      const at = match ? match.index : raw.length;
      append(at);
      if (at === raw.length) break;
      const c = raw[at];
      if (c === '\x1b') this.esc = 'esc';
      else if (c === '\x9b') this.esc = 'csi';
      else if (c === '\x9d') this.esc = 'osc';
      else if (c === '\r') this.cr = true;
      else if (c === '\b' && value && !value.endsWith('\n'))
        value = value.slice(0, -(/[\udc00-\udfff]$/.test(value) ? 2 : 1));
      i = start = at + 1;
    }
    if (value.length > this.limit) {
      const tail = cut(value, this.limit);
      this.dropped += value.length - tail.length;
      value = tail;
      this.clipped = true;
    }
    this.value = value;
  }
}
function normalizeOutput(input, max = CAP) {
  const tail = new Tail(Math.max(0, max));
  tail.push(input);
  return (tail.clipped ? '… 仅保留末尾输出\n' : '') + tail.value;
}
function normalizePlan(p) {
  if (!Array.isArray(p?.plan) || p.plan.length > 128) return;
  const steps = [];
  for (const x of p.plan) {
    if (
      !x ||
      !['pending', 'inProgress', 'completed'].includes(x.status) ||
      typeof x.step !== 'string'
    )
      return;
    const step = plain(x.step.trim(), 1024);
    if (!step) return;
    steps.push({ step, status: x.status });
  }
  return { steps, explanation: plain(p.explanation, 2048) };
}
class Terminal {
  constructor(item, started) {
    this.id = item.id;
    this.command = plain(item.command, CAP);
    this.started = started;
    this.tail = new Tail();
    this.rev = 0;
  }
  append(delta) {
    if (this.done || !delta || typeof delta !== 'string') return;
    this.tail.push(delta);
    this.rev++;
    this.schedule();
  }
  schedule() {
    const w = this.watch;
    if (!w || w.busy || w.timer || w.rev === this.rev) return;
    w.timer = setTimeout(() => {
      w.timer = null;
      this.flush(w);
    }, 48);
    w.timer.unref?.();
  }
  subscribe(token, send) {
    this.unsubscribe();
    const w = (this.watch = { token, send, rev: -1, text: '', dropped: 0 });
    this.flush(w);
  }
  unsubscribe(token) {
    if (!this.watch || (token && this.watch.token !== token)) return;
    clearTimeout(this.watch.timer);
    this.watch = null;
  }
  flush(w) {
    if (!w || w !== this.watch || w.rev === this.rev) return;
    const text = this.tail.value,
      drop = this.tail.dropped - w.dropped;
    const reset =
      w.rev < 0 ||
      this.done ||
      drop < 0 ||
      (drop >= w.text.length && drop > 0) ||
      !text.startsWith(w.text.slice(drop));
    const pkt = {
      type: 'terminal',
      id: this.id,
      token: w.token,
      revision: this.rev,
      baseRevision: w.rev,
      drop: reset ? 0 : drop,
      from: reset ? 0 : w.text.length,
      replace: !!reset,
      output: reset ? text : text.slice(w.text.length - drop),
      clipped: this.tail.clipped,
      done: !!this.done,
      tag: this.tag,
      warning: this.warning,
    };
    if (w.rev < 0 || this.done) pkt.command = this.command;
    w.text = text;
    w.dropped = this.tail.dropped;
    w.rev = this.rev;
    w.busy = true;
    const finish = (ok) => {
      if (w !== this.watch) return;
      if (ok === false || this.done) return this.unsubscribe();
      w.busy = false;
      this.schedule();
    };
    try {
      Promise.resolve(w.send(pkt)).then(finish, () => finish(false));
    } catch {
      finish(false);
    }
  }
  finish(row) {
    this.done = true;
    this.tag = row.tag;
    this.warning = row.warning;
    this.command = row.command ?? this.command;
    this.rev++;
    this.tail.value = row.output ?? this.tail.value;
    this.tail.clipped = false;
    if (this.watch) {
      clearTimeout(this.watch.timer);
      this.flush(this.watch);
      this.unsubscribe();
    }
  }
}
function start(s, item, started) {
  if (item.type !== 'commandExecution' || !idOK(item.id)) return;
  const tasks = (s.terminals ??= new Map());
  if (tasks.has(item.id) || tasks.size >= MAX_COMMANDS) return;
  tasks.set(item.id, new Terminal(item, started));
}
function stopWatching(s) {
  for (const term of s?.terminals?.values() || []) term.unsubscribe();
}
function terminalMeta(s, label) {
  if (!s?.terminals?.size) return;
  return [...s.terminals.values()].map((x) => ({
    id: x.id,
    started: x.started,
    label: label(x.command),
  }));
}
function settle(s, row) {
  const term = s.terminals?.get(row.id);
  if (!term) return;
  s.terminals.delete(row.id);
  term.finish(row);
}
module.exports = {
  Tail,
  Terminal,
  normalizePlan,
  normalizeOutput,
  plain,
  start,
  stopWatching,
  terminalMeta,
  settle,
  CAP,
  idOK,
};
