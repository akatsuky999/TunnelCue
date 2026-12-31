'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setup } = require('./sidebar-fixture');
const { parse, lookup } = require('../source/links');
const { mock } = require('./fixture');
const { root } = mock();
test('workspace paths, Linux URIs, encoded characters, and native line markers', () => {
  for (const s of [
    'src/a%20b.log',
    './src/a b.log',
    root.path + '/src/a b.log',
    'sandbox:' + root.path + '/src/a%20b.log',
    'file://' + root.path + '/src/a b.log',
    'vscode-remote://' + root.authority.replace('+', '%2B') + root.path + '/src/a b.log',
  ])
    assert.equal(parse(root, s).path, 'src/a b.log');
  assert.deepEqual(parse(root, './src/测试.log#L28C4-L29C5'), {
    path: 'src/测试.log',
    line: 28,
    column: 4,
    end: 29,
    endColumn: 5,
  });
  assert.equal(parse(root, 'train.out:42:8').column, 8);
  assert.equal(parse(root, 'train.out:42').line, 42);
  assert.equal(
    parse(root, 'https://example.org/test?q=abc&amp;b=3').external,
    'https://example.org/test?q=abc&b=3',
  );
});
test('host rejects foreign scopes, command URIs, credentials, and traversal', () => {
  for (const href of [
    'command:evil',
    'command%3Aevil',
    'vscode:terminal',
    'javascript:alert(1)',
    'data:text/html,hello',
    'file:///etc/passwd',
    'file://evil/dir',
    '/mnt/data/private',
    'sandbox:/tmp/report',
    '../a',
    '%2e%2e/a',
    'a%2f..%2fb',
    '/etc/passwd',
    root.path + '-other/x',
    '//remote',
    'https://me:secret@example.org',
    'vscode-remote://tunnel+other' + root.path + '/file',
    './.ssh/id_rsa',
    'key.pem',
    'a%00b',
    'a\\b',
  ])
    assert.throws(() => parse(root, href), href);
});
test('token indices include nested images, reference definitions and table cells only', () => {
  const row = {
    kind: 'assistant',
    complete: true,
    text:
      '[![预览](a.png)](full.png)\n\n| X |\n|---|\n| [训练](run.log#L7) |\n\n[网页][ex]\n\n[ex]: https://example.org\n\n' +
      '`[skip](fake)`',
  };
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => lookup(row, i).href),
    ['full.png', 'a.png', 'run.log#L7', 'https://example.org'],
  );
  for (const i of [-1, '0', 4, null]) assert.throws(() => lookup(row, i));
  assert.throws(() => lookup({ ...row, complete: false }, 0));
  assert.throws(() => lookup({ ...row, kind: 'user' }, 0));
});
async function setupMessage(t, text) {
  const m = setup(t);
  await m.send('connect');
  m.agent.event('message', { id: 'answer', text });
  m.agent.done();
  const cmd = m.v.commands.executeCommand;
  m.opened = [];
  m.v.commands.executeCommand = (k, ...args) =>
    k === 'vscode.open' ? m.opened.push(args[0]) : cmd(k, ...args);
  m.click = (index, extra = {}) => m.send('openLink', { id: 'answer', index, ...extra });
  m.preview = (index) => m.send('previewImage', { id: 'answer', index });
  return m;
}
test('click uses the actual reply, not an injected path; preserves remote authority, positions and large logs', async (t) => {
  const m = await setupMessage(
    t,
    '[log](train.log#L3-L8) [curve](./loss.png) [file](train.log) [bad](sym)',
  );
  m.doc.lineCount = 5;
  m.doc.lineAt = () => ({ text: '0123456789' });
  m.v.Range = class {
    constructor(...x) {
      this.points = x;
    }
  };
  m.v.window.showTextDocument = async (doc, options) => {
    m.range = options.selection;
  };
  m.disk = 'x'.repeat(3 * 1024 * 1024);
  await m.click(0);
  assert.deepEqual(m.range.points, [2, 0, 4, 10]);
  await m.click(1, { href: 'command:unsafe', path: '/etc/passwd' });
  await m.click(2);
  assert.deepEqual(
    m.opened.map((u) => u.path),
    [m.root.path + '/loss.png', m.root.path + '/train.log'],
  );
  assert.ok(
    m.opened.every((u) => u.scheme === 'vscode-remote' && u.authority === m.root.authority),
  );
  await m.click(3);
  assert.equal(m.errors.length, 1);
  await m.click(1, { session: 'stale' });
  assert.equal(m.opened.length, 2);
  assert.equal(m.reads, 0);
});
test('local raster bytes only, no automatic remote image downloads or SVG loads', async (t) => {
  const m = await setupMessage(
    t,
    '![Loss](loss.png) ![bad](https://example.org/image.png) [text](log.md) ![active](active.svg)',
  );
  m.disk = Buffer.from('89504e470d0a1a0a', 'hex');
  await m.preview(0);
  assert.match(m.eventsSent.at(-1).data, /^data:image\/png;base64,/);
  for (const i of [1, 2, 3]) {
    await m.preview(i);
    assert.equal(m.eventsSent.at(-1).data, undefined);
  }
  assert.equal(m.reads, 1);
  m.disk = '<svg onload="evil()"/>';
  await m.preview(0);
  assert.equal(m.eventsSent.at(-1).data, undefined);
  m.disk = Buffer.alloc(7 * 1024 * 1024);
  await m.preview(0);
  assert.equal(m.reads, 2);
  await m.click(0);
  assert.equal(m.opened.length, 1);
});
test('external URLs are explicit, cannot silently open a browser or switch projects', async (t) => {
  const m = await setupMessage(t, '[web](https://example.org/) [link](file:///etc/passwd)');
  m.v.Uri.parse = require('vscode-uri').URI.parse;
  let url;
  m.allow = false;
  m.v.env = {
    ...m.v.env,
    openExternal: async (u) => {
      url = u;
      return true;
    },
  };
  await m.click(0);
  assert.equal(url, undefined);
  m.allow = true;
  await m.click(0);
  assert.equal(url.authority, 'example.org');
  await m.click(1);
  assert.equal(m.opened.length, 0);
  assert.equal(m.errors.length, 1);
});
