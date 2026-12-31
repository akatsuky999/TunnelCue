'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Agent } = require('../source/agent');
const { Channel } = require('../source/channel');
const { withReferences } = require('../source/context');
const { makeFiles } = require('../source/files');
const { limit } = require('../source/wire');
const { mock, deferred, until } = require('./fixture');

function client(t) {
  const { v, root } = mock();
  const events = [];
  const a = Object.assign(Object.create(Agent.prototype), {
    v,
    root,
    target: { environmentId: 'tunnelcodex', cwd: root.path },
    channel: { info: { os: 'linux', cwd: root.path } },
    thread: 'thread',
    permissions: new Map([['thread', 'ask']]),
    models: [{ id: 'model', efforts: ['high'] }],
    expires: Date.now() + 60000,
    event: (kind, data) => events.push({ kind, data }),
    close() {
      clearTimeout(this.active?.timer);
      this.active?.abort();
      this.active = null;
      this.closed = true;
    },
  });
  t.after(() => a.close());
  return { a, events, ask: (guard) => a.ask('sample', 'model', 'high', [], 'ask', guard) };
}

test('independent status probes overlap and a cancellation during verification prevents turn/start', async (t) => {
  const { a, ask } = client(t);
  const stop = new AbortController();
  const ready = deferred();
  const calls = [];
  a.rpc = async (method, { environmentId }) => {
    calls.push([method, environmentId]);
    if (environmentId === 'tunnelcodex') await ready.promise;
    return { status: environmentId === 'tunnelcodex' ? 'ready' : 'unknown' };
  };
  const turn = ask(() => stop.signal.throwIfAborted());
  assert.deepEqual(calls, [
    ['environment/status', 'tunnelcodex'],
    ['environment/status', 'local'],
  ]);
  stop.abort(Error('cancelled'));
  ready.resolve();
  await assert.rejects(turn, /cancelled/);
  assert.equal(calls.length, 2);
  assert.ok(!a.active);
});
test('every environment and permission check still gates dispatch', async (t) => {
  const { a, ask } = client(t);
  for (const [remote, local] of [
    ['ready', 'ready'],
    ['unknown', 'unknown'],
  ]) {
    a.rpc = async (method, { environmentId }) => {
      assert.equal(method, 'environment/status');
      return { status: environmentId === 'tunnelcodex' ? remote : local };
    };
    await assert.rejects(
      ask(() => assert.fail('unexpected dispatch')),
      /执行器不可用|唯一远程环境/,
    );
  }
  a.ensureTarget = async () => a.permissions.set(a.thread, 'full');
  await assert.rejects(
    ask(() => assert.fail('unexpected dispatch')),
    /权限/,
  );
  assert.ok(!a.active);
});

test('an unconfirmed turn/start reports failure and rejects its caller without a retry', async (t) => {
  const { a, events, ask } = client(t);
  const calls = [];
  a.ensureTarget = async () => calls.push('verify');
  a.rpc = async (method) => {
    calls.push(method);
    throw Error('turn/start 超时。');
  };
  await assert.rejects(
    ask(() => {
      assert.ok(!a.active);
      calls.push('guard');
    }),
    /turn\/start 超时/,
  );
  assert.deepEqual(calls, ['verify', 'guard', 'turn/start']);
  assert.deepEqual(events, [{ kind: 'failed', data: 'turn/start 超时。' }]);
  assert.equal(a.closed, true);
});

test('a completed turn with a late RPC timeout cannot close the next active turn', async (t) => {
  const { a, events, ask } = client(t);
  const late = deferred();
  a.ensureTarget = async () => {};
  a.rpc = async () => {
    await late.promise;
    throw Error('late');
  };
  const first = ask();
  await until(() => a.active);
  const send = (method, extra) =>
    a.receive({ method, params: { threadId: a.thread, turnId: 'old', ...extra } });
  send('turn/started', { turn: { id: 'old' } });
  send('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'pwd' } });
  assert.deepEqual(events.at(-1), {
    kind: 'working',
    data: { type: 'commandExecution', id: 'cmd', command: 'pwd' },
  });
  send('turn/completed', { turn: { id: 'old', status: 'completed' } });
  a.rpc = async () => ({ turn: { id: 'new' } });
  await ask();
  late.resolve();
  await first;
  assert.equal(a.active.id, 'new');
  assert.ok(!a.closed);
  assert.ok(!events.some((e) => e.kind === 'failed'));
});

test('three file snapshots use 11 simulated round trips instead of 33, with identical path checks', async (t) => {
  const { v, root } = mock();
  const refs = ['a', 'b', 'c'].map((n) => ({ path: 'one/two/three/' + n + '.txt' }));
  let pending = [],
    rounds = 0,
    processed = 0;
  const tick = () =>
    new Promise((resolve) => {
      if (!pending.length)
        setImmediate(() => {
          const group = pending;
          pending = [];
          rounds++;
          for (const done of group) done();
        });
      processed++;
      pending.push(resolve);
    });
  v.workspace.fs.stat = async (uri) => {
    await tick();
    return { type: uri.path.endsWith('.txt') ? 1 : 2, size: 1, mtime: 0 };
  };
  v.workspace.fs.readFile = async (uri) => {
    await tick();
    return Buffer.from(uri.path.slice(-5, -4));
  };
  const s = { root, reads: new Map() },
    files = makeFiles(v);
  const run = (refs) => withReferences(s, { refs, text: 'T' }, files, () => {});
  for (const ref of refs) await run([ref]);
  const serial = rounds;
  assert.equal(processed, 33);
  rounds = processed = 0;
  s.reads.clear();
  const prompt = await run(refs);
  assert.deepEqual(
    JSON.parse(prompt.split('\n').at(-1)).map((e) => e.content),
    ['a', 'b', 'c'],
  );
  assert.equal(s.reads.size, 3);
  assert.equal(processed, 33);
  assert.equal(serial, 33);
  assert.equal(rounds, 11);
  t.diagnostic('Independent attachment calls, simulated RTTs: ' + serial + ' -> ' + rounds);
});

test('a failed group cannot commit any revisions or read later groups', async () => {
  const s = { reads: new Map() };
  const refs = Array.from({ length: 7 }, (_, n) => ({ path: String(n) }));
  const calls = [];
  const files = {
    snapshot: async (_, path) => {
      calls.push(path);
      if (path === '4') throw Error('changed');
      return { text: path, revision: path };
    },
    page: (snap) => snap,
  };
  await assert.rejects(
    withReferences(s, { refs, text: 'T' }, files, () => {}),
    /changed/,
  );
  assert.deepEqual(calls, ['0', '1', '2', '3', '4', '5']);
  assert.equal(s.reads.size, 0);
});

function transport(t, pieces) {
  const { v, root } = mock();
  const ch = new Channel(
    v,
    root,
    '/mock',
    false,
    () => {},
    () => false,
  );
  ch.info = { cwd: root.path };
  const frames = [],
    order = [];
  ch.socket = pieces;
  ch.socket.write = (msg) => order.push('denied ' + JSON.parse(msg).id);
  ch.rpc = async (op, data) => {
    assert.equal(op, 'tx');
    const frame = Buffer.from(data, 'base64');
    assert.ok(frame.length <= limit);
    frames.push(frame);
    order.push('tx');
  };
  t.after(() => ch.releaseWrites());
  return { ch, frames, order };
}
const req = (id, method = 'fs/getMetadata', params = {}) =>
  JSON.stringify({ id, method, params }) + '\n';
test('only same-chunk small approved metadata requests are combined; each line is checked', async (t) => {
  const lines = Array.from({ length: 16 }, (_, id) => req(id));
  const single = transport(
    t,
    lines.map((x) => Buffer.from(x)),
  );
  await single.ch.transmit();
  assert.equal(single.frames.length, 16);
  const { ch, frames } = transport(t, [Buffer.from(lines.join(''))]);
  const seen = [],
    checked = [];
  ch.guardLine = (line) => {
    seen.push(line.toString());
    return true;
  };
  const allowed = ch.allowed.bind(ch);
  ch.allowed = async (name, p) => {
    checked.push(name);
    return allowed(name, p);
  };
  await ch.transmit();
  assert.deepEqual(seen, lines);
  assert.equal(checked.length, 16);
  assert.equal(ch.calls['fs/getMetadata'], 16);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], Buffer.concat(single.frames));
  t.diagnostic(
    'Same 16 complete reads, serial tx calls: ' + single.frames.length + ' -> ' + frames.length,
  );
});
test('writes, replies, denials and a split request stay in their original order', async (t) => {
  const a = req(1) + req(2);
  const write = req(3, 'fs/writeFile', { path: 'file:///tmp/synthetic.txt', dataBase64: 'eA==' });
  const reply = '{"id":4,"result":true}\n';
  const b = req(5),
    denied = req(6, 'unknown/method'),
    c = req(7);
  const split = req(8),
    d = req(9) + req(10);
  const { ch, frames, order } = transport(t, [
    Buffer.from(a + write + reply + b + denied + c + split.slice(0, 5)),
    Buffer.from(split.slice(5) + d),
  ]);
  ch.isFull = () => true;
  await ch.transmit();
  assert.deepEqual(
    frames.map((x) => x.toString()),
    [a, write, reply, b, c, split, d],
  );
  assert.deepEqual(order, ['tx', 'tx', 'tx', 'tx', 'denied 6', 'tx', 'tx', 'tx']);
});
test('a protected line is never sent or joined to a later request', async (t) => {
  const { ch, frames } = transport(t, [Buffer.from(req(1)), Buffer.from(req(2) + req(3) + req(4))]);
  ch.guardLine = (line) => JSON.parse(line).id !== 3;
  await assert.rejects(ch.transmit(), /受保护/);
  assert.ok(!frames.some((f) => f.includes(req(3)) || f.includes(req(4))));
  assert.equal(frames[0].toString(), req(1));
});
test('a partial next request never delays delivery of the complete request', async (t) => {
  const { ch, frames } = transport(t, []);
  ch.socket = (async function* () {
    yield Buffer.from(req(1) + req(2).slice(0, 7));
    assert.equal(frames[0].toString(), req(1));
    yield Buffer.from(req(2).slice(7));
  })();
  await ch.transmit();
  assert.equal(frames[1].toString(), req(2));
});
test('split multibyte JSON frame is joined once and all tx chunks are byte-exact', async (t) => {
  const input = Buffer.from(
    req(1, 'fs/getMetadata', { path: '温度' + 'x'.repeat(4 * 1024 * 1024) }),
  );
  const mark = input.indexOf('温') + 1;
  const pieces = [input.subarray(0, mark)];
  for (let i = mark; i < input.length; i += 65536) pieces.push(input.subarray(i, i + 65536));
  const { ch, frames } = transport(t, pieces);
  const concat = Buffer.concat;
  let copied = 0;
  const tracker = t.mock.method(Buffer, 'concat', (parts, size) => {
    const b = concat(parts, size);
    if (b.subarray(0, mark).equals(pieces[0])) copied += b.length;
    return b;
  });
  try {
    await ch.transmit();
  } finally {
    tracker.mock.restore();
  }
  assert.deepEqual(Buffer.concat(frames), input);
  assert.equal(copied, input.length);
  let total = 0,
    previous = 0;
  for (const piece of pieces) previous += total += piece.length;
  t.diagnostic(
    'Fragmented message join, bytes copied by repeated prefix joins vs one join: ' +
      previous +
      ' -> ' +
      copied,
  );
});

test('permission changes and full batches always end the previous metadata packet', async (t) => {
  const lines = Array.from({ length: 35 }, (_, i) => req(i));
  const { ch, frames } = transport(t, [Buffer.from(lines.join(''))]);
  let full = false,
    n = 0;
  ch.isFull = () => full;
  const previous = ch.allowed.bind(ch);
  ch.allowed = async (name, p) => {
    const decision = await previous(name, p);
    if (++n === 2) full = true;
    return decision;
  };
  await ch.transmit();
  assert.deepEqual(
    frames.map((f) => f.toString()),
    [lines.slice(0, 2).join(''), lines.slice(2, 34).join(''), lines[34]],
  );
});
test('oversize split requests fail before parsing or sending', async (t) => {
  const piece = Buffer.alloc(65536, 32);
  const { ch, frames } = transport(t, Array(512).fill(piece));
  await assert.rejects(ch.transmit(), /执行消息超过上限/);
  assert.equal(frames.length, 0);
});
