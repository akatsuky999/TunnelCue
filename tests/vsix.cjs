'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { version } = require('../package.json');
const { mock } = require('./fixture');
assert.equal(process.platform, 'darwin');
const code = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
const dir = fs.mkdtempSync('/private/tmp/tcx-install-test-');
function cli(target, args) {
  const ext = path.join(dir, target, 'extensions');
  const user = path.join(dir, target, 'data');
  fs.mkdirSync(ext, { recursive: true });
  fs.mkdirSync(user, { recursive: true });
  return execFileSync(code, ['--user-data-dir', user, '--extensions-dir', ext, ...args], {
    cwd: dir,
    timeout: 90000,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: dir, TMPDIR: dir, LANG: 'en_US.UTF-8' },
  });
}
const hostID = 'tunnelcodex.tunnelcodex',
  execID = hostID + '-executor';
const sum = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function testInstall() {
  const location = path.resolve(__dirname, '../dist');
  const main = path.join(location, 'TunnelCue-' + version + '.vsix');
  const list = (target) =>
    cli(target, ['--list-extensions', '--show-versions']).trim().split('\n').filter(Boolean);
  assert.deepEqual(list('mac'), []);
  console.log('VS Code', cli('mac', ['--version']).split('\n')[0]);
  cli('mac', ['--install-extension', main, '--do-not-sync']);
  assert.deepEqual(list('mac'), [hostID + '@' + version]);
  const folder = path.join(dir, 'mac', 'extensions', hostID + '-' + version);
  const manifest = require(path.join(folder, 'package.json'));
  assert.deepEqual(manifest.extensionKind, ['ui']);
  assert.equal(manifest.displayName, 'TunnelCue');
  assert.equal(require(path.join(folder, 'oauth.js')).NAME, manifest.displayName);
  const html = require(path.join(folder, 'view.js')).html();
  assert(html.includes('id="setupScreen"') && html.includes('Continue with ChatGPT'));
  assert(html.includes('<title>TunnelCue</title>'));
  assert(!html.includes('TunnelCodex'));
  assert.equal(
    typeof (await import(path.join(folder, 'vendor/jose/dist/webapi/index.js'))).jwtVerify,
    'function',
  );
  const { v, root } = mock();
  let installed = 0;
  v.commands.executeCommand = async (name, uri) => {
    assert.equal(name, 'workbench.extensions.installExtension');
    assert.equal(
      sum(uri.fsPath),
      sum(path.join(location, 'TunnelCue-Executor-' + version + '.vsix')),
    );
    assert.deepEqual(list('linux-layout'), []);
    cli('linux-layout', ['--install-extension', uri.fsPath, '--do-not-sync']);
    installed++;
    assert.deepEqual(list('linux-layout'), [execID + '@' + version]);
  };
  await require(path.join(folder, 'servers.js')).install(
    v,
    { extensionPath: folder },
    root,
    new AbortController().signal,
  );
  assert.equal(installed, 1);
  const remote = path.join(dir, 'linux-layout', 'extensions', execID + '-' + version);
  const companion = require(path.join(remote, 'package.json'));
  assert.deepEqual(companion.extensionKind, ['workspace']);
  assert.equal(companion.displayName, 'TunnelCue Executor');
  const runtime = require(path.join(remote, 'runtime.json'));
  for (const arch of ['x64', 'arm64']) {
    const base = path.join(remote, 'bin', arch);
    assert.equal(sum(path.join(base, 'codex-exec-server')), runtime.linux[arch].sha256);
    assert.equal(sum(path.join(base, 'codex-resources/bwrap')), runtime.linux[arch].bwrap.sha256);
  }
  assert.deepEqual(list('mac'), [hostID + '@' + version]);
  console.log(
    'PASS isolated VS Code CLI installation, runtime imports, bundled VSIX extraction and both installed layouts',
  );
}
testInstall()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
