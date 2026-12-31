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
const C = require('../source/conversations');
const { resizeThread } = require('../source/resize');

const model = 'gpt-6.3-astra';
const token = 'synthetic-' + randomUUID();
const text = 'Offline fixture ' + randomUUID();
const rule = { ...meta(text), text, version: 1 };
const host = 'mock-executor';
const agents = [];
const requests = [];
const answers = [];
let bin, root, dir;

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
    v: {},
    saved,
    authorize: () => false,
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
  const keys = new Map();
  const ctx = { secrets: { get: (k) => keys.get(k), store: (k, v) => keys.set(k, v) } };
  const library = () => new C.Library(ctx, 'synthetic-' + dir, assert.fail, dir + '/vault');
  const store = library();
  await store.load(root);
  const first = create();
  const info = await first.open();
  const thread = first.thread;
  const prompts = [];
  const s = Object.assign(C.fresh(root), {
    agent: first,
    thread,
    store,
    phase: 'ready',
    permission: 'ask',
    requireApproval: true,
    model,
    models: info.models,
    effort: 'medium',
    host,
    ruleVersion: rule.version,
    rulesHash: rule.hash,
    window: 512000,
    draft: 'unsent-fixture-draft',
  });
  const id = s.id;
  async function persisted() {
    await store.flush();
    const records = await library().load(root);
    assert.equal(records.length, 1);
    const [copy] = records;
    assert.equal(copy.id, id);
    assert.equal(copy.native.thread, thread);
    assert.equal(copy.native.turn, s.native.turn);
    assert.equal(copy.native.root, root.toString());
    assert.equal(copy.native.host, host);
    assert.equal(copy.native.user, 'fixture');
    assert.equal(copy.native.model, model);
    assert.equal(copy.native.rulesHash, rule.hash);
    assert.equal(copy.native.window, s.window);
    assert.equal(copy.window, s.window);
    assert.equal(copy.requireApproval, true);
    assert.equal(copy.draft, 'unsent-fixture-draft');
    assert.deepEqual(copy.items, s.items);
    assert.ok(
      copy.native.rollout === s.native.rollout && copy.native.checksum === s.native.checksum,
    );
    assert.ok(
      !require('node:zlib').gunzipSync(Buffer.from(copy.native.rollout, 'base64')).includes(token),
    );
  }
  async function ask() {
    const a = s.agent;
    const prompt = 'fixture-question-' + randomUUID();
    prompts.push(prompt);
    a.usage = a.reply = null;
    const done = new Promise((resolve) => {
      a.finish = resolve;
    });
    await a.ask(prompt, model, s.effort, [], 'ask');
    const { kind, data } = await done;
    assert.equal(kind, 'done');
    assert.equal(data.status, 'completed');
    assert.equal(a.thread, thread);
    assert.equal(requests.length, prompts.length);
    const body = requests.at(-1);
    assert.equal(body.model, model);
    const input = JSON.stringify(body.input);
    for (const marker of [text, ...prompts, ...answers.slice(0, -1)])
      assert.equal(input.split(marker).length - 1, 1, 'missing or repeated fixture history');
    let last = -1;
    for (const row of [...s.items, { kind: 'user', text: prompt }]) {
      const index = body.input.findIndex(
        (item) => item.role === row.kind && JSON.stringify(item).includes(row.text),
      );
      assert.ok(index > last, 'fixture message role or order changed');
      last = index;
    }
    assert.equal(a.reply, answers.at(-1));
    s.usage = a.usage;
    s.items.push({ kind: 'user', text: prompt }, { kind: 'assistant', text: a.reply });
    assert.equal(await store.checkpoint(s), true);
    await persisted();
    console.log(
      JSON.stringify({
        turn: prompts.length,
        requested: s.window,
        effective: s.usage?.modelContextWindow,
        sameThread: true,
        historyVerified: true,
      }),
    );
    assert.equal(s.usage?.modelContextWindow, Math.floor(s.window * 0.95));
  }
  async function swap(value) {
    const old = s.agent;
    const prior = s.native;
    const count = requests.length;
    s.applying = true;
    try {
      await resizeThread(s, value, {
        occupied: 1,
        guard() {
          assert.equal(s.agent, old);
        },
        create(saved) {
          const a = create(saved);
          const open = a.open.bind(a);
          a.open = async () => {
            const result = await open();
            assert.notEqual(a.dir, old.dir);
            assert.equal(a.thread, old.thread);
            assert.equal(old.child.exitCode, null);
            await old.ready();
            return result;
          };
          return a;
        },
      });
    } finally {
      s.applying = false;
    }
    assert.ok(old.closed && !s.agent.closed && s.agent !== old);
    assert.equal(s.id, id);
    assert.equal(s.thread, thread);
    assert.equal(requests.length, count);
    assert.equal(s.window, value);
    assert.equal(s.native.turn, prior.turn);
    assert.ok(s.native.rollout === prior.rollout);
    assert.equal(s.usage.modelContextWindow, null);
    await persisted();
  }
  await ask();
  await swap(872000);
  await ask();
  await swap(333333);
  await ask();
  assert.equal(requests.length, 3);
}

async function main() {
  bin = await findCLI();
  dir = fs.mkdtempSync('/private/tmp/native-resize-94-');
  let timer;
  try {
    root = { path: dir + '/workspace', toString: () => 'vscode-remote://tunnel+mock' + root.path };
    fs.mkdirSync(root.path, { mode: 0o700 });
    endpoint.listen(0, '127.0.0.1');
    await once(endpoint, 'listening');
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Offline resize test timed out')), 45000);
    });
    await Promise.race([exercise(), timeout]);
    console.log(
      'PASS',
      verifyCLI(bin).version,
      'parallel resume, encrypted restart, exact history, loopback only',
    );
  } finally {
    clearTimeout(timer);
    for (const a of agents) a.close();
    await Promise.allSettled(agents.map((a) => a.exited));
    endpoint.closeAllConnections();
    endpoint.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e.message.slice(0, 400));
  process.exitCode = 1;
});
