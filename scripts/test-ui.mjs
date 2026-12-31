import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const out = process.argv[2] && resolve(process.argv[2]);
if (out) mkdirSync(out, { recursive: true });
const failures = [];
for (const name of [
  'setup-ui',
  'sidebar-polish',
  'paging',
  'sidebar-ui',
  'context-ui',
  'live-ui',
  'visual',
  'link-browser',
  'perf',
  'soak',
]) {
  console.log('Running', name);
  const test = spawnSync(process.execPath, ['tests/' + name + '.cjs', ...(out ? [out] : [])], {
    timeout: 100000,
    stdio: 'inherit',
  });
  if (test.status !== 0) failures.push(name);
}
if (failures.length) throw Error('Failed browser or stream tests: ' + failures.join(', '));
