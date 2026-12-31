'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { Duplex } = require('node:stream');
const { Channel } = require('../source/channel');
const wire = require('../remote/wire');

function bridge(t, { legacy = false, hold = [], tamper, ping = true } = {}) {
  const key = Buffer.alloc(32, 7);
  const id = 'a'.repeat(40);
  const { root } = require('./fixture').mock();
  const hello = {
    id,
    dir: root.path,
    host: 'worker.example.invalid',
    user: 'tester',
    version: wire.version,
    os: 'linux',
    arch: 'x64',
    sandbox: require('../source/runtime.json').linux.x64.bwrap.sha256,
    binary: require('../source/runtime.json').linux.x64.sha256,
  };
  const info = {
    ...hello,
    cwd: root.path,
    fixture: false,
    os: 'linux',
    arch: 'x64',
    binary: '4cf723f515a34d74cf04e10fa88292e5a29476340bf839d0fa5d9d56117d7313',
    ...(legacy ? {} : { ping: true, leaseMs: 150_000 }),
  };
  const sent = [],
    failures = [],
    waiting = new Map();
  let attach;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(net, 'createServer', (accept) => {
    attach = accept;
    return {
      once() {
        return this;
      },
      listen(address, cb) {
        assert.equal(address, '/mock/bridge.sock');
        cb();
      },
      close() {},
    };
  });
  t.mock.method(fs, 'chmodSync', (address, mode) => {
    assert.equal(address, '/mock/bridge.sock');
    assert.equal(mode, 0o600);
  });
  function respond(name, value) {
    if (!hold.includes(name)) return Promise.resolve(value);
    assert.equal(waiting.has(name), false, 'duplicate in-flight ' + name);
    return new Promise((resolve) =>
      waiting.set(name, () => {
        waiting.delete(name);
        resolve(value);
      }),
    );
  }
  const v = {
    env: { remoteName: 'tunnel' },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: root }],
      fs: {
        stat(file) {
          assert.equal(file.path, '/tmp/tcx1-' + id);
          return respond('stat', { type: 1, size: 32 });
        },
        readFile(file) {
          assert.equal(file.path, '/tmp/tcx1-' + id);
          return respond('read', key);
        },
      },
    },
    commands: {
      executeCommand(command, message) {
        assert.equal(command, wire.command);
        const { op, seq, arg, tag } = message;
        sent.push(message);
        if (op === 'hello') return respond(op, { ...hello, ping: true });
        assert.equal(message.id, id);
        wire.verify(key, [id, op, seq, arg], tag);
        if (op === 'ping') assert.equal(arg, null);
        const value = { start: info, ping, tx: true, rx: 'b2s=', stop: true }[op];
        assert.notEqual(value, undefined);
        const signature = wire.sign(key, [id, op, seq, value]);
        return respond(op, { value, tag: tamper === op ? '0'.repeat(64) : signature });
      },
    },
  };
  const channel = new Channel(
    v,
    root,
    '/mock',
    false,
    (e) => failures.push(e),
    undefined,
    require('../source/servers').pinFor(root, hello),
  );
  t.after(async () => {
    channel.close();
    await channel.stopping;
  });
  return {
    channel,
    failures,
    waiting,
    messages: (op) => sent.filter((m) => m.op === op),
    attach: (socket) => attach(socket),
    async tick(ms) {
      t.mock.timers.tick(ms);
      await new Promise(setImmediate);
    },
  };
}

for (const step of ['hello', 'stat', 'read', 'start']) {
  test('Mac pairing tolerates a 56.5s remote pause during ' + step, async (t) => {
    const m = bridge(t, { hold: [step] });
    const connecting = m.channel.connect();
    await m.tick(0);
    assert.ok(m.waiting.has(step));
    await m.tick(56_500);
    m.waiting.get(step)();
    assert.equal((await connecting).leaseMs, 150_000);
    assert.equal(m.messages('hello').length, 1);
    assert.equal(m.messages('start').length, 1);
  });
}

test('Mac signed ping remains independent of tx and rx during a 56.5s host pause', async (t) => {
  const m = bridge(t, { hold: ['tx', 'rx', 'ping'] });
  await m.channel.connect();
  const sending = m.channel.push(Buffer.from('once'));
  const receiving = m.channel.rpc('rx');
  const checking = m.channel.ensureLive();
  await m.tick(56_500);
  for (const op of ['ping', 'rx', 'tx']) {
    assert.deepEqual(
      m.messages(op).map((msg) => msg.seq),
      [1],
    );
    m.waiting.get(op)();
  }
  await Promise.all([checking, sending]);
  assert.equal(await receiving, 'b2s=');
  assert.equal(m.messages('tx')[0].arg, Buffer.from('once').toString('base64'));
  assert.equal(m.channel.life.signal.aborted, false);
  const next = m.channel.ensureLive();
  assert.deepEqual(
    m.messages('ping').map((msg) => msg.seq),
    [1, 2],
  );
  m.waiting.get('ping')();
  await next;
});

test('Mac rejects unsigned heartbeat capability claims when signed start does not support ping', async (t) => {
  const m = bridge(t, { legacy: true });
  await assert.rejects(m.channel.connect(), /验证失败/);
  assert.equal(m.messages('ping').length, 0);
  assert.equal(m.messages('tx').length, 0);
  assert.equal(m.messages('rx').length, 0);
  m.channel.close();
  await assert.rejects(m.channel.ensureLive(), /通道断开/);
  assert.equal(m.messages('stop').length, 1);
});

test('Mac rejects forged start capabilities', async (t) => {
  const m = bridge(t, { tamper: 'start' });
  await assert.rejects(m.channel.connect(), /认证失败/);
  assert.equal(m.channel.info, undefined);
  assert.equal(m.channel.server, undefined);
});

for (const [options, error] of [
  [{ tamper: 'ping' }, /认证失败/],
  [{ ping: false }, /未确认存活/],
]) {
  test('Mac rejects an invalid heartbeat response ' + error, async (t) => {
    const m = bridge(t, options);
    await m.channel.connect();
    await assert.rejects(m.channel.ensureLive(), error);
    assert.equal(m.messages('ping').length, 1);
  });
}

for (const op of ['tx', 'ping']) {
  test('Mac never retries timed-out ' + op + ' or accepts its late result', async (t) => {
    const m = bridge(t, { hold: [op] });
    await m.channel.connect();
    const result =
      op === 'tx' ? m.channel.push(Buffer.alloc(wire.limit + 1)) : m.channel.ensureLive();
    const rejected = assert.rejects(result, /响应超时/);
    await m.tick(90_000);
    await rejected;
    m.waiting.get(op)();
    await m.tick(180_000);
    assert.equal(m.messages(op).length, 1);
  });
}

test('Mac receive loop closes once on timeout and discards the late frame', async (t) => {
  const m = bridge(t, { hold: ['rx'] });
  await m.channel.connect();
  const delivered = [];
  const socket = new Duplex({
    read() {},
    write(bytes, _, cb) {
      delivered.push(bytes);
      cb();
    },
  });
  m.attach(socket);
  await m.tick(89_999);
  assert.equal(socket.destroyed, false);
  await m.tick(1);
  assert.equal(socket.destroyed, true);
  assert.equal(m.failures.length, 1);
  assert.match(m.failures[0].message, /响应超时/);
  m.waiting.get('rx')();
  await m.tick(180_000);
  assert.equal(m.messages('rx').length, 1);
  assert.equal(m.messages('stop').length, 1);
  assert.deepEqual(delivered, []);
});
