import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import { verifySyntax } from './syntax.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const sourceOnly = process.argv.includes('--source-only');
const packageMeta = JSON.parse(await fs.readFile('package.json', 'utf8'));
const { version } = packageMeta;
const allowed = new Set([
  'source',
  'remote',
  'tests',
  'docs',
  'scripts',
  '.gitattributes',
  '.gitignore',
  '.prettierrc.json',
  '.prettierignore',
  'README.md',
  'README.zh-CN.md',
  'SECURITY.md',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'THIRD_PARTY_NOTICES.md',
  'LICENSE',
  'package.json',
  'package-lock.json',
]);
const ignore = new Set(['.git', 'node_modules', '.cache', '.build', 'dist']);
const local = [os.homedir(), root].filter((p) => typeof p === 'string' && p.length > 5);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const tree = new Map();
const checks = [
  ['local account path', /\/(?:Users|home)\/(?!example(?:\/|$))[\p{L}\p{N}_.-]+/iu],
  ['private temp file', /\/(?:private\/)?var\/folders\/[^\s/]{2}\//i],
  [
    'private key',
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----\s*(?:\\n)?[a-zA-Z0-9+\/=]{20,}/,
  ],
  [
    'provider credential',
    /\b(?:sk-(?:proj-|svcacct-)?[\w-]{25,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[A-Z0-9]{16})\b/,
  ],
  ['bearer credential', /\bBearer\s+[A-Za-z0-9_.~+/-]{30,}/i],
  ['JWT', /\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{14,}/],
  ['cloud metadata endpoint', /\b169\.254\.169\.254\b/],
  ['account hint in URL', /https?:\/\/[^\/\s:@]+:[^\/\s@]{10,}@/],
];
function checkText(file, bytes) {
  const raw = bytes.toString('utf8');
  assert(bytes.equals(Buffer.from(raw)), file + ' is not plain UTF-8');
  verifySyntax(file, raw);
  const normalized = raw
    .normalize('NFKC')
    .replace(/%(?:[0-9a-f]{2})/gi, (value) => String.fromCharCode(parseInt(value.slice(1), 16)))
    .replace(/\\(?:u([0-9a-f]{4})|x([0-9a-f]{2}))/gi, (_, u, x) =>
      String.fromCharCode(parseInt(u || x, 16)),
    )
    .replace(/\\\//g, '/');
  for (const text of new Set([raw, normalized])) {
    for (const hint of local) assert(!text.includes(hint), 'Local machine trace in ' + file);
    for (const [name, pattern] of checks) assert(!pattern.test(text), name + ' in ' + file);
  }
  if (/^source\/[^/]+\.js$/.test(file) && file !== 'source/marked.js') {
    assert(!/['"]tunnel\+[a-z0-9]/i.test(raw), 'Fixed Tunnel in ' + file);
    assert(
      !/\b(?:SLURM_CONF|MODULEPATH|LMOD_CMD)\b/.test(raw),
      'Site-specific environment in ' + file,
    );
  }
  if (/^remote\/[^/]+\.js$/.test(file)) {
    assert(
      !/node:(?:http|https|tls|net|dns)|fetch\s*\(|openai[.]com|OPENAI_API_KEY|ACCESS_TOKEN|v\.secrets/.test(
        raw,
      ),
      'Unexpected network or credential API in ' + file,
    );
  }
}
function checkImage(file, b) {
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let offset = 8,
    last;
  while (offset + 12 <= b.length) {
    const length = b.readUInt32BE(offset);
    last = b.subarray(offset + 4, offset + 8).toString('ascii');
    assert(
      ['IHDR', 'sRGB', 'IDAT', 'PLTE', 'tRNS', 'IEND', 'gAMA', 'pHYs', 'cHRM'].includes(last),
      'Unexpected PNG metadata in ' + file,
    );
    offset += length + 12;
    if (last === 'IEND') break;
  }
  assert.equal(last, 'IEND');
  assert.equal(offset, b.length);
}
async function visit(dir = '') {
  for (const entry of await fs.readdir(dir || '.', { withFileTypes: true })) {
    const name = entry.name;
    const file = path.posix.join(dir, name);
    if (!dir && ignore.has(name)) continue;
    if (!dir) assert(allowed.has(name), 'Unexpected top-level entry ' + name);
    assert(!entry.isSymbolicLink(), 'Symlink in public source ' + file);
    assert(
      !/^(?:\.env(?:\..*)?|\.git|\.DS_Store|\.vscode|node_modules|\.codex|auth\.json|sessions|history-v1|credentials?|secrets?|id_(?:rsa|ed25519)|.+\.(?:pem|key|sqlite3?|db|log|vsix|tar\.gz|payload|jsonl))$/i.test(
        name,
      ),
      'Private or generated file ' + file,
    );
    if (entry.isDirectory()) {
      await visit(file);
      continue;
    }
    assert(entry.isFile(), 'Special file ' + file);
    const bytes = await fs.readFile(file);
    assert(bytes.length < 5 * 1024 * 1024, 'Large unreviewed file ' + file);
    if (/^docs\/images\/[\w-]+\.png$/.test(file)) checkImage(file, bytes);
    else checkText(file, bytes);
    tree.set(file, hash(bytes));
  }
}
function verifyTree() {
  assert(tree.has('source/vendor/jose/dist/webapi/index.js'), 'Missing bundled OAuth library');
  if (existsSync('.git')) {
    const files = execFileSync(
      'git',
      [
        '-c',
        'core.fsmonitor=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
      ],
      { encoding: 'utf8' },
    );
    const published = new Set(files.split('\0').filter(Boolean));
    for (const name of tree.keys())
      assert(published.has(name), 'Required source excluded by Git: ' + name);
    for (const name of published)
      assert(tree.has(name), 'Git includes a file outside the reviewed source: ' + name);
  }
  for (const folder of ['remote', 'source']) {
    assert.equal(tree.get(folder + '/LICENSE'), tree.get('LICENSE'));
    assert.equal(tree.get(folder + '/runtime.json'), tree.get('source/runtime.json'));
    assert.equal(tree.get(folder + '/wire.js'), tree.get('source/wire.js'));
  }
}
async function entries(file) {
  const zip = await promisify(yauzl.open)(file, { lazyEntries: true, autoClose: true });
  const files = new Map();
  let expanded = 0;
  await new Promise((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', (entry) => {
      (async () => {
        const name = entry.fileName;
        assert(!name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..'));
        assert(!files.has(name), 'Duplicate ZIP member ' + name);
        assert.notEqual(
          (entry.externalFileAttributes >>> 16) & 0o170000,
          0o120000,
          'Symlink in VSIX',
        );
        expanded += entry.uncompressedSize;
        assert(
          expanded < 200 * 1024 * 1024 && entry.uncompressedSize <= 90 * 1024 * 1024,
          'Unexpected ZIP expansion',
        );
        const stream = await promisify(zip.openReadStream.bind(zip))(entry);
        const data = [];
        for await (const bytes of stream) data.push(bytes);
        const body = Buffer.concat(data);
        assert.equal(body.length, entry.uncompressedSize);
        if (name === '[Content_Types].xml' || name === 'extension.vsixmanifest') {
          checkText(name, body);
        } else assert(name.startsWith('extension/'), 'Unknown member ' + name);
        files.set(name, {
          hash: hash(body),
          mode: entry.externalFileAttributes >>> 16,
          data: name === 'extension/bundle/executor.json' ? JSON.parse(body) : undefined,
        });
        zip.readEntry();
      })().catch((e) => {
        zip.close();
        reject(e);
      });
    });
    zip.readEntry();
  });
  return files;
}
async function verifyRelease() {
  const runtime = JSON.parse(await fs.readFile('source/runtime.json', 'utf8'));
  const main = 'TunnelCodex-' + version + '.vsix';
  const remote = 'TunnelCodex-Executor-' + version + '.vsix';
  assert.deepEqual((await fs.readdir('dist')).sort(), ['SHA256SUMS', main, remote].sort());
  const sums = [];
  const remoteHash = hash(await fs.readFile('dist/' + remote));
  for (const [pkg, dir] of [
    [main, 'source'],
    [remote, 'remote'],
  ]) {
    const filename = 'dist/' + pkg;
    assert((await fs.lstat(filename)).isFile());
    sums.push(hash(await fs.readFile(filename)) + '  ' + pkg);
    const files = await entries(filename);
    for (const name of ['[Content_Types].xml', 'extension.vsixmanifest'])
      assert(files.delete(name));
    const expected = new Map();
    for (const [source, checksum] of tree) {
      if (!source.startsWith(dir + '/')) continue;
      const name = source.slice(dir.length + 1);
      if (name.startsWith('vendor/jose/dist/types/')) continue;
      const normalized = { LICENSE: 'LICENSE.txt', 'README.md': 'readme.md' }[name] || name;
      expected.set(normalized, checksum);
    }
    expected.set('THIRD_PARTY_NOTICES.md', tree.get('THIRD_PARTY_NOTICES.md'));
    if (dir === 'remote') {
      for (const [arch, target] of Object.entries(runtime.linux)) {
        const base = 'bin/' + arch + '/';
        expected.set(base + 'codex-exec-server', target.sha256);
        expected.set(base + 'codex-resources/bwrap', target.bwrap.sha256);
      }
    } else {
      expected.set('bundle/executor.payload', remoteHash);
      const metadata = files.get('extension/bundle/executor.json');
      assert.deepEqual(metadata?.data, {
        id: 'tunnelcodex.tunnelcodex-executor',
        version,
        sha256: remoteHash,
      });
      files.delete('extension/bundle/executor.json');
    }
    for (const [name, checksum] of expected) {
      const member = files.get('extension/' + name);
      assert.equal(member?.hash, checksum, 'Missing or changed ' + dir + '/' + name);
      if (name.startsWith('bin/')) assert(member.mode & 0o100, 'Missing executable bit on ' + name);
      files.delete('extension/' + name);
    }
    assert.deepEqual([...files.keys()], [], 'Unexpected VSIX members');
  }
  assert.equal(await fs.readFile('dist/SHA256SUMS', 'utf8'), sums.join('\n') + '\n');
}
await visit();
verifyTree();
const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf8'));
for (const [name, item] of Object.entries(lock.packages)) {
  if (!name) continue;
  assert(
    item.resolved?.startsWith('https://registry.npmjs.org/') && /^sha512-/.test(item.integrity),
    'Unpinned or private dependency ' + name,
  );
}
console.log(
  'PASS public source audit of',
  tree.size,
  'files and',
  Object.keys(lock.packages).length - 1,
  'locked packages',
);
if (!sourceOnly) {
  await verifyRelease();
  console.log(
    'PASS both VSIX manifests, exact file lists, all four ELF checksums, embedded payload and SHA256SUMS',
  );
}
