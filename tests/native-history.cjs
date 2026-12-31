'use strict';
const fs = require('node:fs'),
  cp = require('node:child_process'),
  http = require('node:http'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  assert = require('node:assert/strict');
const dir = fs.mkdtempSync('/private/tmp/tcx-native-');
let bin;
const model = 'gpt-6.3-astra',
  token = 'fake-token:' + crypto.randomUUID(),
  rules = 'Synthetic instructions ' + crypto.randomUUID();
const { meta, profile } = require('../source/rules');
const root = { toString: () => 'vscode-remote://tunnel+mock' + dir, path: dir };
const { History } = require('../source/history');
const keys = new Map();
const history = () =>
  new History(
    { secrets: { get: (k) => keys.get(k), store: (k, x) => keys.set(k, x) } },
    'mock account' + root.toString(),
    dir + '/vault',
  ).init();
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const requests = [];
const callId = 'call_' + crypto.randomBytes(12).toString('hex');
const freshToken = () => crypto.randomBytes(16).toString('hex');
const first = 'synthetic user ' + freshToken(),
  responseId = 'synthetic assistant ' + freshToken();
const endpoint = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const b of req) chunks.push(b);
  const d = JSON.parse(Buffer.concat(chunks));
  if (JSON.stringify(d.input.at(-1)).includes('halt-test')) {
    requests.push(d);
    await new Promise((r) => setTimeout(r, 1000));
    if (res.destroyed) return;
  }
  requests.push(d);
  assert.equal(req.headers.authorization, 'Bearer ' + token);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const event = (type, payload) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n');
  const id = 'resp_' + Date.now(),
    text = responseId + ' ' + requests.length,
    item = {
      id: 'msg_t_' + Date.now(),
      type: 'message',
      role: 'assistant',
      phase: 'final_answer',
      content: [{ type: 'output_text', text }],
      status: 'completed',
    };
  event('response.created', { response: { id, status: 'in_progress' } });
  if (requests.length === 1) {
    const tool = {
      type: 'function_call',
      name: 'synthetic_unknown_tool',
      call_id: callId,
      id: 'fc_mock',
      arguments: '{}',
      status: 'completed',
    };
    event('response.output_item.added', {
      output_index: 0,
      item: { ...tool, arguments: '', status: 'in_progress' },
    });
    event('response.output_item.done', { output_index: 0, item: tool });
    event('response.completed', { response: { id, status: 'completed', output: [tool] } });
    return res.end();
  }
  event('response.output_item.added', {
    item: { ...item, content: [], status: 'in_progress' },
    output_index: 0,
  });
  event('response.output_text.delta', {
    delta: text,
    item_id: item.id,
    output_index: 0,
    content_index: 0,
  });
  event('response.output_item.done', { item, output_index: 0 });
  event('response.completed', {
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
function previewCheckpoint(snap) {
  const { gzipSync, gunzipSync } = require('node:zlib');
  const raw = gunzipSync(Buffer.from(snap.rollout, 'base64'));
  const split = raw.indexOf(10);
  const header = JSON.parse(raw.subarray(0, split).toString());
  assert.equal(header.payload.cli_version, snap.pin);
  const pin = '0.179.0-alpha.5.1';
  assert.equal(header.payload.originator, 'TunnelCue');
  header.payload.originator = 'TunnelCodex';
  header.payload.cli_version = pin;
  const data = Buffer.concat([Buffer.from(JSON.stringify(header)), raw.subarray(split)]);
  return {
    ...snap,
    pin,
    checksum: crypto.createHash('sha256').update(data).digest('hex'),
    rollout: gzipSync(data).toString('base64'),
  };
}
const spawn = cp.spawn;
cp.spawn = (cli, args, { env, cwd }) => {
  assert.equal(bin, cli);
  const home = env.CODEX_HOME;
  const url = 'http://127.0.0.1:' + endpoint.address().port + '/v1';
  const conf = fs
    .readFileSync(home + '/config.toml', 'utf8')
    .replace('"https://api.openai.com/v1"', JSON.stringify(url));
  assert(conf.includes('base_url="' + url + '"') && !conf.includes('https://'));
  fs.writeFileSync(home + '/config.toml', conf);
  fs.writeFileSync(
    home + '/environments.toml',
    'include_local=false\ndefault="none"\n[[environments]]\nid="tunnelcodex"\nprogram=' +
      JSON.stringify('/bin/sh') +
      '\nargs=' +
      JSON.stringify([
        '-c',
        'unset ACCESS_TOKEN; cd "$1" && exec "$2" exec-server --listen stdio',
        'fixture',
        dir,
        bin,
      ]) +
      '\n',
  );
  const policy = [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(allow network-outbound (remote tcp "localhost:' + endpoint.address().port + '"))',
    '(deny file-read* file-write* (subpath "/Users"))',
    '(allow file-read* (literal ' + JSON.stringify(cli) + '))',
  ].join('\n');
  const c = spawn('/usr/bin/sandbox-exec', ['-p', policy, cli, ...args], {
    cwd,
    env: {
      PATH: '/bin:/usr/bin',
      HOME: dir,
      TMPDIR: dir,
      CODEX_HOME: home,
      ACCESS_TOKEN: token,
      NO_PROXY: '127.0.0.1,localhost',
    },
    stdio: 'pipe',
  });
  return c;
};
const { Agent } = require('../source/agent');
cp.spawn = spawn;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let agent = null,
  result,
  freshSize = 512000;
function create(saved) {
  const a = new Agent({
    bin,
    root,
    v: {},
    credential: { access: token, expires: Date.now() + 150000, grant: 'synthetic' },
    catalog: [{ slug: model }, { slug: 'gpt-6.2-sol' }],
    prepareProfile: (_models, chosen) =>
      profile(
        { ...meta(rules), text: rules, version: 1 },
        chosen?.model || model,
        saved ? 128000 : freshSize,
      ),
    event: (kind, d) => {
      if (kind === 'done' || kind === 'failed') result = [kind, d];
    },
    saved,
  });
  a.channel.connect = async () =>
    (a.channel.info = {
      os: 'linux',
      cwd: dir,
      host: 'mock-host',
      user: 'research',
      version: require('../source/wire').version,
    });
  a.ensureTarget = async () => a.ready();
  return a;
}
async function ask(text, selected = model) {
  result = null;
  if (text)
    await agent.ask(
      text,
      selected,
      'medium',
      text === first ? [png] : [],
      agent.permissions.get(agent.thread),
    );
  else await agent.compact();
  for (let i = 0; i < 200 && !result; i++) await pause(25);
  if (result?.[0] === 'failed') throw Error(result[1]);
  assert.equal(result[1].status, 'completed');
}
const close = async (a) => {
  if (!a || a.child.exitCode !== null) return;
  const p = new Promise((r) => a.child.once('close', r));
  a.close();
  await p;
};
endpoint.listen(0, '127.0.0.1', async () => {
  try {
    bin = await require('../source/runtime').findCLI();
    agent = create();

    await agent.open();
    await agent.setPermission('full');
    await ask(first);
    const snap = await agent.snapshot();
    assert.equal(snap.pin, require('../source/runtime').verifyCLI(bin).version);
    assert.equal(requests.length, 2);
    assert.equal(snap.thread, agent.thread);
    assert(!JSON.stringify(snap).includes(token));
    assert(!require('node:zlib').gunzipSync(Buffer.from(snap.rollout, 'base64')).includes(token));
    const writer = await history();
    const legacy = previewCheckpoint(snap);
    await writer.save({ id: crypto.randomUUID(), updated: Date.now(), native: legacy });
    await writer.flush();
    const prevDir = agent.dir;
    await close(agent);
    const reader = await history();
    const [record] = await reader.list();
    assert.deepEqual(record.native, legacy);
    agent = create(record.native);
    await agent.open();
    assert.notEqual(prevDir, agent.dir);
    assert.equal(agent.thread, snap.thread);
    assert.equal(requests.length, 2);
    assert.equal(agent.permissions.get(agent.thread), 'ask');
    assert.equal(agent.profiles.get(agent.thread).window, 512000);
    await ask('Continuing');
    assert.equal((await agent.snapshot()).pin, legacy.pin);
    console.log('PASS: pre-rename native history resumed under', snap.pin);
    assert.equal(requests.length, 3);
    const resumed = requests[2].input;
    assert(JSON.stringify(resumed).includes(png));
    assert.equal(
      resumed.filter((x) => x.role === 'user' && JSON.stringify(x).includes(first)).length,
      1,
    );
    assert.equal(
      resumed.filter((x) => x.role === 'assistant' && JSON.stringify(x).includes(responseId + ' 2'))
        .length,
      1,
    );
    for (const type of ['function_call', 'function_call_output'])
      assert.equal(resumed.filter((x) => x.type === type && x.call_id === callId).length, 1);
    assert.equal(JSON.stringify(resumed).split(rules).length - 1, 1);
    await ask(null);
    assert(result[1].compactOk);
    const post = await agent.snapshot();
    assert.notEqual(snap.turn, post.turn);
    assert.equal(post.thread, snap.thread);
    await close(agent);
    agent = create(post);
    await agent.open();
    assert.equal(agent.thread, snap.thread);
    await ask('After compact');
    assert.equal(requests.length, 5);
    assert(JSON.stringify(requests[4].input).includes(responseId + ' 4'));
    assert.equal(JSON.stringify(requests[4].input).split(rules).length - 1, 1);
    await close(agent);
    freshSize = 0;
    agent = create();
    await agent.open();
    await ask('model1');
    await ask('model2', 'gpt-6.2-sol');
    const modelSaved = await agent.snapshot();
    assert.equal(modelSaved.model, 'gpt-6.2-sol');
    await close(agent);
    agent = create(modelSaved);
    const reopened = await agent.open();
    assert.equal(reopened.model, 'gpt-6.2-sol');
    await ask('new window', 'gpt-6.2-sol');
    assert(JSON.stringify(requests.at(-1).input).includes('model2'));
    result = null;
    await agent.ask('halt-test', 'gpt-6.2-sol', 'medium');
    await pause(40);
    await agent.interrupt();
    for (let i = 0; i < 240 && !result; i++) await pause(25);
    assert.equal(result?.[1]?.status, 'interrupted');
    const interrupted = await agent.snapshot();
    assert(interrupted?.turn && interrupted.turn !== modelSaved.turn);
    await close(agent);
    agent = create({ ...snap, host: 'different-host' });
    await assert.rejects(agent.open(), /节点/);
    await close(agent);
    agent = create({ ...snap, rulesHash: 'changed' });
    await assert.rejects(agent.open(), /规则/);
    console.log('PASS: model switches, interrupted checkpoint, changed host/rules refused');
    console.log(
      'PASS: encrypted history, native UUID, PNG, user and assistant history, matching tool call/output, reset permissions, saved window, manual compaction and fresh-process continuation',
    );
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await close(agent);
    endpoint.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
