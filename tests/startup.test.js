'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const cp = require('node:child_process');
const path = require('node:path');

function harness(t, fn) {
  const home = fs.mkdtempSync('/private/tmp/tcx-probe-test-');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const dir = path.join(home, '.vscode', 'extensions', 'openai.chatgpt-1.2.3-darwin-' + arch);
  const bin = path.join(dir, 'bin', arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64', 'codex');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ publisher: 'openai', name: 'chatgpt' }),
  );
  fs.writeFileSync(bin, 'placeholder', { mode: 0o700 });
  const calls = [];
  t.mock.method(os, 'homedir', () => home);
  const original = cp.execFile;
  cp.execFile = (program, args, options, done) => {
    calls.push({ program, args, options });
    setImmediate(() => fn(calls, done));
  };
  t.after(() => {
    cp.execFile = original;
  });
  const key = require.resolve('../source/runtime');
  delete require.cache[key];
  const runtime = require(key);
  t.after(() => {
    delete require.cache[key];
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { runtime, bin, calls };
}
test('startup is shared, retries only a timed out version probe and checks identity before spawn', async (t) => {
  const { runtime, bin, calls } = harness(t, (list, done) => {
    if (list.length === 1) done(Object.assign(Error('secret must not leak'), { killed: true }));
    else done(null, { stdout: 'codex-cli 0.179.0-alpha.5.1\n' });
  });
  assert.throws(() => runtime.verifyCLI(bin), /核验/);
  const paths = await Promise.all([runtime.findCLI(), runtime.findCLI(), runtime.findCLI()]);
  assert.deepEqual(paths, [bin, bin, bin]);
  assert.equal(runtime.verifyCLI(bin).version, '0.179.0-alpha.5.1');
  assert.deepEqual(
    calls.map((x) => x.options.timeout),
    [20000, 10000],
  );
  for (const { options, args } of calls) {
    assert.deepEqual(args, ['--version']);
    assert.deepEqual(Object.keys(options.env).sort(), ['CODEX_HOME', 'HOME', 'PATH']);
    assert.equal(options.cwd, options.env.CODEX_HOME);
    assert.equal(fs.existsSync(options.cwd), false);
  }
  await runtime.findCLI();
  assert.equal(calls.length, 2);
  fs.appendFileSync(bin, 'changed');
  assert.throws(() => runtime.verifyCLI(bin), /核验/);
  await runtime.findCLI();
  assert.equal(calls.length, 3);
});
test('no retry or sensitive stderr on fatal non-timeout launch error', async (t) => {
  const { runtime, calls } = harness(t, (_, done) =>
    done(Object.assign(Error('private test error'), { code: 'EACCES' })),
  );
  await assert.rejects(
    runtime.findCLI(),
    (e) => /读取版本失败/.test(e.message) && !/private/.test(e.message),
  );
  assert.equal(calls.length, 1);
});
test('schema generation timeouts fail closed and name the failing stage', async (t) => {
  const { runtime, bin, calls } = harness(t, (list, done) => {
    if (list.length === 3) done(Object.assign(Error('private detail'), { code: 'ETIMEDOUT' }));
    else done(null, { stdout: 'codex-cli 0.180.0-alpha.5.1\n' });
  });
  await assert.rejects(runtime.findCLI(), /生成接口描述超时/);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].args[1], 'generate-json-schema');
  assert.throws(() => runtime.verifyCLI(bin), /核验/);
});
