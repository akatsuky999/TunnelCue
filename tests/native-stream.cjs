'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cp = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { meta, profile } = require('../source/rules');
const { findCLI, verifyCLI } = require('../source/runtime');
const Live = require('../source/live');

const model = 'gpt-6.3-astra';
const token = 'synthetic-' + randomUUID();
const text = 'Offline fixture ' + randomUUID();
const rule = { ...meta(text), text, version: 1 };
const host = 'mock-executor';
const agents = [];
const requests = [];
const answers = [];
const patchMarker = 'patch-' + randomUUID();
const approved = [];
let bin, root, dir, vm;
const vmSocket = process.argv[2] === '--vm' && process.argv[3];
const mode = vmSocket && process.argv.includes('--ask') ? 'ask' : 'full';

const endpoint = http.createServer(async (req, res) => {
  if (
    req.socket.remoteAddress !== '127.0.0.1' ||
    req.method !== 'POST' ||
    req.url !== '/v1/responses' ||
    req.headers.authorization !== 'Bearer ' + token
  ) {
    res.writeHead(403).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  requests.push(body);
  const answer = 'fixture-reply-' + randomUUID();
  answers.push(answer);
  const id = 'resp_' + requests.length;
  const item = {
    id: 'msg_fixture_' + requests.length,
    type: 'message',
    role: 'assistant',
    phase: 'final_answer',
    status: 'completed',
    content: [{ type: 'output_text', text: answer }],
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const emit = (type, data) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
  emit('response.created', { response: { id, status: 'in_progress' } });
  const n = requests.length;
  if (n === 1)
    console.log('model input mentions update_plan', JSON.stringify(body).includes('update_plan'));
  if (vm && (n === 5 || n === 6)) {
    const common = { call_id: 'call_' + n, id: 'tool_' + n, status: 'completed' };
    const patch = '*** Begin Patch\n*** Add File: output.txt\n+' + patchMarker + '\n*** End Patch';
    const tool =
      n === 5
        ? { ...common, name: 'apply_patch', type: 'custom_tool_call', input: patch }
        : {
            ...common,
            name: 'exec_command',
            type: 'function_call',
            arguments: JSON.stringify({ cmd: 'cat output.txt', yield_time_ms: 3000 }),
          };
    emit('response.output_item.added', {
      item: { ...tool, status: 'in_progress', ...(n === 5 ? { input: '' } : { arguments: '' }) },
      output_index: 0,
    });
    emit('response.output_item.done', { item: tool, output_index: 0 });
    emit('response.completed', { response: { id, status: 'completed', output: [tool] } });
    res.end();
    return;
  }
  if (n <= 3) {
    const plan = {
      explanation: 'Offline test',
      plan: [
        { step: 'Read output', status: n === 1 ? 'in_progress' : 'completed' },
        { step: 'Summarize output', status: n === 1 ? 'pending' : 'in_progress' },
      ],
    };
    const command = {
      cmd: 'sleep 0.3; printf "tcx-first\\n"; sleep 0.8; printf "tcx-last\\n"; sleep 0.4',
      yield_time_ms: 3500,
    };
    const tool = {
      type: 'function_call',
      name: n === 2 ? 'exec_command' : 'update_plan',
      call_id: 'call_' + n,
      id: 'fc_' + n,
      arguments: JSON.stringify(n === 2 ? command : plan),
      status: 'completed',
    };
    emit('response.output_item.added', {
      item: { ...tool, arguments: '', status: 'in_progress' },
      output_index: 0,
    });
    emit('response.output_item.done', { item: tool, output_index: 0 });
    emit('response.completed', { response: { id, status: 'completed', output: [tool] } });
    res.end();
    return;
  }
  emit('response.output_item.added', {
    item: { ...item, content: [], status: 'in_progress' },
    output_index: 0,
  });
  emit('response.output_text.delta', {
    delta: answer,
    item_id: item.id,
    output_index: 0,
    content_index: 0,
  });
  emit('response.output_item.done', { item, output_index: 0 });
  emit('response.completed', {
    response: {
      id,
      status: 'completed',
      output: [item],
      usage: {
        input_tokens: 64,
        output_tokens: 1,
        total_tokens: 65,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    },
  });
  res.end();
});

const spawn = cp.spawn;
cp.spawn = (cli, args, { env, cwd }) => {
  assert.equal(cli, bin);
  assert.deepEqual(args, verifyCLI(bin).args);
  assert.match(env.HOME, /^\/private\/tmp\/tcx1-[\w-]+$/);
  const home = env.CODEX_HOME;
  assert.equal(home, path.join(env.HOME, 'state'));
  assert.equal(cwd, path.join(env.HOME, 'host'));
  assert.equal(fs.realpathSync(home), home);
  const { address, port } = endpoint.address();
  assert.equal(address, '127.0.0.1');
  const url = 'http://127.0.0.1:' + port + '/v1';
  const file = path.join(home, 'config.toml');
  const conf = fs
    .readFileSync(file, 'utf8')
    .replace('"https://api.openai.com/v1"', JSON.stringify(url));
  assert.equal(conf.split('base_url=').length, 2);
  assert.ok(conf.includes('base_url="' + url + '"') && !/https?:\/\//.test(conf.replace(url, '')));
  fs.writeFileSync(file, conf);
  if (!vm)
    fs.writeFileSync(
      path.join(home, 'environments.toml'),
      [
        'include_local=false',
        'default="none"',
        '[[environments]]',
        'id="tunnelcodex"',
        'program="/bin/sh"',
        'args=' +
          JSON.stringify([
            '-c',
            'unset ACCESS_TOKEN; cd "$1" && exec "$2" exec-server --listen stdio',
            'fixture',
            root.path,
            bin,
          ]),
        '',
      ].join('\n'),
    );
  const policy = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(allow network-outbound (remote tcp "localhost:' + port + '"))',
    ...(vm
      ? [
          '(allow network-outbound (remote unix-socket (literal ' +
            JSON.stringify(env.HOME + '/bridge.sock') +
            ')))',
        ]
      : []),
    '(deny file-read* file-write* (subpath "/Users"))',
    '(allow file-read* (literal ' + JSON.stringify(cli) + '))',
  ].join('\n');
  const child = spawn('/usr/bin/sandbox-exec', ['-p', policy, cli, ...args], {
    cwd,
    stdio: 'pipe',
    env: {
      PATH: '/bin:/usr/bin',
      HOME: env.HOME,
      TMPDIR: dir,
      CODEX_HOME: home,
      ACCESS_TOKEN: token,
      NO_PROXY: '127.0.0.1,localhost',
    },
  });
  child.stderr.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n'))
      if (
        /sandbox-exec|sandbox_init|sandbox_compile|Permission denied|Operation not permitted/i.test(
          line,
        )
      )
        console.error(line.replaceAll(token, '[fixture]').replaceAll(cli, '[cli]').slice(0, 240));
  });
  return child;
};
const { Agent } = require('../source/agent');
cp.spawn = spawn;

function create(saved) {
  const a = new Agent({
    root,
    bin,
    v: vm?.v || {},
    pin: vm?.pin,
    saved,
    authorize: (kind, body, where) => {
      const accepted =
        mode === 'ask' &&
        where === root.path &&
        (kind === 'read' ||
          body.includes('tcx-first') ||
          (body.includes('output.txt') && ['write', 'escalate'].includes(kind)));
      if (accepted) approved.push(kind);
      return accepted;
    },
    credential: { access: token, expires: Date.now() + 120000, grant: 'synthetic-grant' },
    catalog: [{ slug: model }],
    prepareProfile: () => profile(rule, model, 512000),
    event: (kind, data) => {
      if (kind === 'usage') a.usage = data;
      if (kind === 'message') a.reply = data.text;
      if (kind === 'done' || kind === 'failed') a.finish?.({ kind, data });
    },
  });
  agents.push(a);
  a.exited = once(a.child, 'close');
  if (vm) return a;
  a.channel.connect = async () =>
    (a.channel.info = {
      host,
      os: 'linux',
      user: 'fixture',
      cwd: root.path,
      version: require('../source/wire').version,
    });
  a.ensureTarget = async () => {
    await a.ready();
    assert.equal(a.target.cwd, root.path);
    assert.equal((await a.rpc('environment/status', { environmentId: 'local' })).status, 'unknown');
  };
  return a;
}

async function exercise() {
  const a = create();
  const events = [];
  const orig = a.event;
  a.event = (kind, data) => {
    events.push({ kind, data, at: performance.now() });
    if (vm && process.env.TC_TEST_TRACE && ['failed', 'tool', 'done'].includes(kind))
      console.log(kind, JSON.stringify(data).slice(0, 500));
    orig(kind, data);
  };
  await a.open();
  if (vm) {
    assert.equal(a.channel.info.host, vm.pin.host);
    await a.channel.ensureLive();
  }
  await a.setPermission(mode);
  const done = new Promise((resolve) => (a.finish = resolve));
  await a.ask('Synthetic output and planning test', model, 'medium', [], mode);
  const result = await done;
  assert.equal(result.kind, 'done');
  assert.equal(result.data.status, 'completed');
  assert.equal(requests.length, 4);
  const plans = events.filter((e) => e.kind === 'plan').map((e) => Live.normalizePlan(e.data));
  assert.equal(plans.length, 2);
  assert.deepEqual(
    plans[0].steps.map((s) => s.status),
    ['inProgress', 'pending'],
  );
  assert.deepEqual(
    plans[1].steps.map((s) => s.status),
    ['completed', 'inProgress'],
  );
  const start = events.find((e) => e.kind === 'working');
  const chunks = events.filter((e) => e.kind === 'output');
  const end = events.find((e) => e.kind === 'tool');
  assert.ok(start && end && start.data.type === 'commandExecution');
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((e) => e.data.id === start.data.id && e.at >= start.at && e.at < end.at));
  assert.equal(
    chunks
      .map((x) => x.data.delta)
      .join('')
      .replaceAll('\r', ''),
    'tcx-first\ntcx-last\n',
  );
  assert.equal(end.data.aggregatedOutput.replaceAll('\r', ''), 'tcx-first\ntcx-last\n');
  assert.equal(end.data.exitCode, 0);
  assert.equal(end.data.id, start.data.id);
  if (vm) {
    const reply = new Promise((resolve) => {
      a.finish = resolve;
    });
    await a.ask('Create and review the synthetic file', model, 'medium', [], mode);
    const outcome = await reply;
    assert.equal(outcome.kind, 'done');
    assert.equal(outcome.data.status, 'completed');
    assert.equal(requests.length, 7);
    assert.ok(
      events.some(
        (x) => x.kind === 'tool' && x.data.type === 'fileChange' && x.data.status === 'completed',
      ),
    );
    assert.ok(
      events.some(
        (x) =>
          x.kind === 'tool' &&
          x.data.type === 'commandExecution' &&
          x.data.exitCode === 0 &&
          x.data.aggregatedOutput.trim() === patchMarker,
      ),
    );
    assert.equal(a.channel.calls['fs/writeFile'], 1);
    if (mode === 'ask') assert.ok(approved.includes('write'));
    assert(JSON.stringify(requests[6].input).includes(patchMarker));
    assert(!JSON.stringify(requests).includes(token));
    console.log(
      'PASS signed native patch, readback by Linux process and prior output in model context',
      mode,
    );
  }
  const snap = await a.snapshot();
  assert.ok(snap.bytes > 0);
  assert.equal(await require('../source/rollout').verify(snap), snap.bytes);
  if (vm) {
    a.close();
    await Promise.all([a.exited, a.channel.stopping]);
    const restored = create(snap);
    await restored.open();
    assert.equal(restored.thread, snap.thread);
    assert.equal(restored.permissions.get(restored.thread), 'ask');
    const reply = new Promise((resolve) => {
      restored.finish = resolve;
    });
    await restored.ask('Continue synthetic history', model, 'medium', [], 'ask');
    assert.equal((await reply).data.status, 'completed');
    assert.equal(requests.length, 8);
    assert(JSON.stringify(requests[7].input).includes(patchMarker));
    console.log(
      'PASS cross-process resume, same thread, previous tool results and fresh permissions',
    );
  }
  console.log(
    JSON.stringify({
      plans: plans.length,
      chunks: chunks.length,
      firstOutputBeforeExitMs: Math.round(end.at - chunks[0].at),
      beforeFinalReceipt: true,
      exitCode: end.data.exitCode,
      verifiedSnapshot: true,
    }),
  );
}

async function main() {
  bin = await findCLI();
  dir = fs.mkdtempSync('/private/tmp/native-live-stream-');
  let timer;
  try {
    root = { path: dir + '/workspace', toString: () => 'vscode-remote://tunnel+mock' + root.path };
    if (vmSocket) {
      vm = await require('./vm-fixture.cjs').fixture(vmSocket, token);
      root = vm.root;
      const { Setup } = require('../source/setup');
      const setup = new Setup(
        vm.v,
        { globalState: new Map() },
        { busy: () => false, refresh() {}, render() {} },
      );
      await setup.probe(root, vm.pin, new AbortController().signal);
      console.log('PASS native connection check without login or model calls');
    } else fs.mkdirSync(root.path, { mode: 0o700 });
    endpoint.listen(0, '127.0.0.1');
    await once(endpoint, 'listening');
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Offline resize test timed out')), 45000);
    });
    await Promise.race([exercise(), timeout]);
    console.log('PASS', verifyCLI(bin).version, 'stream probe');
  } finally {
    clearTimeout(timer);
    for (const a of agents) a.close();
    await Promise.allSettled(agents.map((a) => a.exited));
    if (vm) {
      await Promise.allSettled(agents.map((a) => a.channel.stopping));
      vm.close();
    }
    endpoint.closeAllConnections();
    endpoint.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(String(e.stack || e).slice(0, 800));
  process.exitCode = 1;
});
