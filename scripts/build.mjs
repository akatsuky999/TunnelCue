import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const json = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const { version } = await json('package.json');
const runtime = await json('remote/runtime.json');
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.match(runtime.version, /^\d+\.\d+\.\d+(?:-[a-z]+\.[\d.]+)?$/);
assert.deepEqual(runtime, await json('source/runtime.json'));
assert.deepEqual(await fs.readFile('source/wire.js'), await fs.readFile('remote/wire.js'));
for (const [folder, name, kind] of [
  ['source', 'tunnelcodex', 'ui'],
  ['remote', 'tunnelcodex-executor', 'workspace'],
]) {
  const manifest = await json(folder + '/package.json');
  assert.equal(manifest.name, name);
  assert.equal(manifest.displayName, kind === 'ui' ? 'TunnelCue' : 'TunnelCue Executor');
  assert.equal(manifest.publisher, 'tunnelcodex');
  assert.deepEqual(manifest.extensionKind, [kind]);
  assert.equal(manifest.version, version);
  assert.deepEqual(await fs.readFile(folder + '/LICENSE'), await fs.readFile('LICENSE'));
}
async function digest(file) {
  assert((await fs.lstat(file)).isFile());
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
for (const dir of ['.cache', '.build', 'dist']) {
  await fs.mkdir(dir, { recursive: true });
  assert((await fs.lstat(dir)).isDirectory());
}
const stage = await fs.mkdtemp(path.resolve('.build/run-'));
async function installBinary(arch, tool) {
  const { target } = runtime.linux[arch];
  const { archive, sha256 } = tool === 'bwrap' ? runtime.linux[arch].bwrap : runtime.linux[arch];
  assert.match(target, /^(?:aarch64|x86_64)-unknown-linux-musl$/);
  const entry = tool + '-' + target;
  const name = entry + '.tar.gz';
  const file = path.resolve('.cache', name);
  if (
    !(await fs.lstat(file).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    }))
  ) {
    if (process.env.TUNNELCUE_OFFLINE === '1' || process.env.TUNNELCODEX_OFFLINE === '1')
      throw Error('Missing verified archive ' + name);
    const url =
      'https://github.com/openai/codex/releases/download/rust-v' + runtime.version + '/' + name;
    const download = path.join(stage, randomUUID());
    console.log('Downloading', url);
    execFileSync(
      'curl',
      [
        '--disable',
        '-fsSL',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--retry',
        '2',
        '--max-time',
        '300',
        '-o',
        download,
        url,
      ],
      { stdio: 'inherit' },
    );
    assert.equal(await digest(download), archive, 'Unexpected download checksum');
    await fs.rename(download, file);
  }
  assert.equal(await digest(file), archive, 'Unexpected cached archive checksum for ' + name);
  const listing = execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).trim();
  assert.equal(listing, entry);
  const dest = path.join(
    stage,
    'remote/bin',
    arch,
    tool === 'bwrap' ? 'codex-resources/bwrap' : 'codex-exec-server',
  );
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const out = await fs.open(dest, 'wx', 0o755);
  try {
    execFileSync('tar', ['-xOzf', file, entry], { stdio: ['ignore', out.fd, 'inherit'] });
  } finally {
    await out.close();
  }
  assert.equal(await digest(dest), sha256, 'Unexpected executable checksum for ' + arch);
  await fs.chmod(dest, 0o755);
}
function pack(folder, file) {
  execFileSync(
    process.execPath,
    [
      path.resolve('node_modules/@vscode/vsce/vsce'),
      'package',
      '--no-dependencies',
      '--allow-missing-repository',
      '--no-rewrite-relative-links',
      '--out',
      path.join(stage, file),
    ],
    {
      cwd: path.join(stage, folder),
      stdio: 'inherit',
      env: {
        ...process.env,
        TZ: 'UTC',
        SOURCE_DATE_EPOCH: '1767225600',
        COPYFILE_DISABLE: '1',
      },
    },
  );
}
const executor = 'TunnelCue-Executor-' + version + '.vsix';
const mac = 'TunnelCue-' + version + '.vsix';
try {
  for (const dir of ['remote', 'source']) {
    const to = path.join(stage, dir);
    await fs.cp(dir, to, {
      recursive: true,
      filter: async (filename) => {
        const rel = path.relative(root, filename);
        if (
          rel === 'source/bundle' ||
          rel === 'remote/bin' ||
          path.basename(filename).startsWith('.')
        )
          return false;
        assert(!(await fs.lstat(filename)).isSymbolicLink(), 'Symlink in package tree');
        return true;
      },
    });
    await fs.copyFile('THIRD_PARTY_NOTICES.md', path.join(to, 'THIRD_PARTY_NOTICES.md'));
  }
  await fs.mkdir(path.join(stage, 'remote/bin'));
  await fs.mkdir(path.join(stage, 'source/bundle'));
  for (const arch of ['x64', 'arm64']) {
    await installBinary(arch, 'codex-exec-server');
    await installBinary(arch, 'bwrap');
  }
  pack('remote', executor);
  const inner = path.join(stage, executor);
  await fs.copyFile(inner, path.join(stage, 'source/bundle/executor.payload'));
  await fs.writeFile(
    path.join(stage, 'source/bundle/executor.json'),
    JSON.stringify({
      id: 'tunnelcodex.tunnelcodex-executor',
      version,
      sha256: await digest(inner),
    }) + '\n',
  );
  pack('source', mac);
  const sums = [];
  for (const name of [mac, executor])
    sums.push((await digest(path.join(stage, name))) + '  ' + name);
  await fs.writeFile(path.join(stage, 'SHA256SUMS'), sums.join('\n') + '\n');
  for (const name of [mac, executor, 'SHA256SUMS'])
    await fs.rename(path.join(stage, name), path.join('dist', name));
  console.log(sums.join('\n'));
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
