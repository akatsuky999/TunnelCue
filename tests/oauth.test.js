'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const auth = require('../source/oauth');
const { locked, Account } = require('../source/account');
const { modelsFor, layout, localEnv } = require('../source/agent');
const { mock } = require('./fixture');
const record = {
  scope: 'resource.invoke chatgpt.tokens.use.direct offline_access',
  access_token: 'test-access-no-real-credential',
  refresh_token: 'test-refresh-not-real',
  expires_in: 3600,
  token_type: 'Bearer',
};
const client = 'oaiapp_sample1';
test('registration uses loopback, S256, unique state and nonce, scope and audience', () => {
  const a = auth.attempt('urn:uuid:fixture');
  const url = new URL(auth.authorizeURL(a, 12809)),
    p = url.searchParams;
  assert.equal(url.origin, 'https://auth.openai.com');
  assert.equal(p.get('client_id'), 'dynamic_agent_client');
  assert.equal(p.get('agent_name_hint'), auth.NAME);
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.equal(
    p.get('code_challenge'),
    crypto.createHash('sha256').update(a.verifier).digest('base64url'),
  );
  assert(!url.href.includes(a.verifier));
  assert.notEqual(p.get('state'), p.get('nonce'));
  assert.equal(p.get('resource'), 'https://api.openai.com/v1');
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:12809/auth/callback');
  assert(p.get('scope').split(' ').includes('chatgpt.tokens.use.direct'));
});
test('loopback rejects foreign state then accepts only first valid callback', async () => {
  const a = auth.attempt('urn:uuid:fixture');
  const form = await auth.browser(
    a,
    async (url) => {
      const uri = new URL(url).searchParams.get('redirect_uri');
      const wrong = await fetch(uri + '?state=fake');
      assert.equal(wrong.status, 400);
      const good = await fetch(uri + '?state=' + a.state + '&code=sample&client_id=' + client);
      assert.equal(good.status, 200);
      return true;
    },
    AbortSignal.timeout(3000),
  );
  assert.equal(form.client_id, client);
  assert.equal(form.code_verifier, a.verifier);
  assert.equal(form.redirect_uri, a.redirect);
  assert(!('client_secret' in form));
  await assert.rejects(fetch(a.redirect));
});
test('returning registration pinned, callback duplicates, denial and mismatches rejected', () => {
  for (const prior of [undefined, { client }]) {
    const a = auth.attempt('test', prior),
      url = new URL(auth.authorizeURL(a, 23651));
    if (prior) assert(!url.searchParams.has('agent_name_hint'));
    const cb = new URL(a.redirect + '?state=' + a.state + '&code=sample');
    if (prior) assert.equal(auth.callback(a, cb).client_id, client);
    else assert.throws(() => auth.callback(a, cb));
    cb.searchParams.set('client_id', client);
    for (const extra of [
      '&state=fake',
      '&code=another',
      '&client_id=' + client,
      '&error=access_denied',
      '&iss=elsewhere',
    ])
      assert.throws(() => auth.callback(a, new URL(cb.href + extra)));
    cb.searchParams.set('client_id', prior ? 'other_client' : 'dynamic_agent_client');
    assert.throws(() => auth.callback(a, cb));
  }
});
test('signed OIDC identity enforces issuer, audience, expiry, nonce, subject and signature', async () => {
  const { SignJWT, generateKeyPair, exportJWK } =
    await import('../source/vendor/jose/dist/webapi/index.js');
  const key = await generateKeyPair('RS256');
  const keys = { keys: [{ ...(await exportJWK(key.publicKey)), kid: '1' }] };
  const now = Math.floor(Date.now() / 1000);
  async function make(change = {}) {
    return new SignJWT({
      iss: 'https://auth.openai.com',
      aud: client,
      iat: now,
      exp: now + 120,
      sub: 'demo',
      nonce: 'n',
      ...change,
    })
      .setProtectedHeader({ alg: 'RS256', kid: '1' })
      .sign(key.privateKey);
  }
  const verify = (jwt) => auth.identity(jwt, client, 'n', 'demo', keys);
  const good = await make();
  assert.equal(await verify(good), 'demo');
  for (const x of [
    { iss: 'https://example.org' },
    { aud: 'else' },
    { nonce: 'no' },
    { exp: now - 500 },
    { sub: 'other' },
  ])
    await assert.rejects(verify(await make(x)));
  await assert.rejects(verify(good.slice(0, -5) + 'aaaaa'));
});
test('plan inference scope required, replacement identity pinned, refresh rotates', () => {
  assert.throws(() => auth.tokenRecord({ ...record, scope: 'openid profile' }, client, 'demo'));
  const r = auth.tokenRecord(record, client, 'demo');
  assert.throws(() => auth.tokenRecord(record, 'other', 'demo', r));
  const next = auth.tokenRecord(
    { ...record, refresh_token: 'next-refresh-value', scope: undefined },
    client,
    'demo',
    r,
  );
  assert.equal(next.refresh, 'next-refresh-value');
  assert.equal(next.grant, r.grant);
  assert.notEqual(next.revision, r.revision);
});
test('remote catalog order and effort intersection, no bundled-only or hidden model', () => {
  const data = ['one', 'two', 'three'].map((model) => ({
    model,
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }],
  }));
  const list = modelsFor(
    [{ slug: 'two', supported_reasoning_levels: [{ effort: 'low' }] }, { slug: 'one' }],
    data,
  );
  assert.deepEqual(
    list.map((m) => m.id),
    ['two', 'one'],
  );
  assert.deepEqual(list[0].efforts, ['low']);
  assert.deepEqual(list[1].efforts, ['low']);
});
test('production config only permits plan provider, no key inheritance or token in TOML', (t) => {
  const dir = fs.mkdtempSync('/private/tmp/plan-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { env } = layout(dir, { access: record.access_token });
  const config = fs.readFileSync(env.CODEX_HOME + '/config.toml', 'utf8'),
    target = fs.readFileSync(env.CODEX_HOME + '/environments.toml', 'utf8');
  assert(!config.includes(record.access_token));
  assert(!target.includes(record.access_token));
  for (const text of [
    'model_provider="openai_chatgpt_plan"',
    'base_url="https://api.openai.com/v1"',
    'env_key="ACCESS_TOKEN"',
    'requires_openai_auth=false',
    'supports_websockets=false',
    '[agents]\nenabled=false',
    'multi_agent=false',
    'multi_agent_v2=false',
    'subagent_thread_environments=false',
  ])
    assert(config.includes(text));
  assert(target.includes('include_local = false'));
  assert(target.includes('"-i","/usr/bin/nc","-U"'));
  assert(!target.includes('ACCESS_TOKEN'));
  assert.deepEqual(
    localEnv({
      ACCESS_TOKEN: 'a',
      OPENAI_API_KEY: 'a',
      OPENAI_BASE_URL: 'x',
      CODEX_HOME: 'x',
      NODE_OPTIONS: 'x',
    }),
    {},
  );
});
test('cross-window access serializes, missing cap confirmation and changed grant block all use', async (t) => {
  const dir = fs.mkdtempSync('/private/tmp/plan-account-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const one = auth.tokenRecord(record, client, 'demo');
  const state = { session: one };
  const { v } = mock();
  const a = new Account(
    v,
    {
      globalStorageUri: { fsPath: dir },
      subscriptions: [],
      secrets: {
        onDidChange() {},
        async get() {
          return JSON.stringify(state);
        },
      },
    },
    () => {},
  );
  await assert.rejects(a.access(), /点数/);
  state.checked = one.grant;
  await assert.rejects(a.access('foreign'), /授权/);
  assert.equal((await a.access(one.grant)).access, record.access_token);
  let active = 0;
  await Promise.all(
    [1, 2].map(() =>
      locked(dir, async () => {
        assert.equal(++active, 1);
        await new Promise((r) => setTimeout(r, 20));
        active--;
      }),
    ),
  );
});
test('resume resets remote-only approval, rejects stale policy, foreign environment or provider before another turn', async () => {
  const { Agent } = require('../source/agent');
  const target = {
    environmentId: 'tunnelcodex',
    cwd: '/srv/example',
    runtimeWorkspaceRoots: ['/srv/example'],
  };
  for (const condition of ['valid', 'missing', 'local', 'stale', 'wrong', 'unknown-model']) {
    const calls = [];
    const current = {
      id: 'original',
      ephemeral: false,
      environments: [target],
      modelProvider: auth.PROVIDER,
    };
    const first = {
      ...current,
      environments:
        condition === 'local'
          ? [{ environmentId: 'local' }]
          : condition === 'missing'
            ? []
            : [target],
    };
    const a = Object.assign(Object.create(Agent.prototype), {
      ready: async () => {},
      target,
      models: [{ id: 'one' }],
      permissions: new Map([['original', 'full']]),
      fail: () => {},
      progress: () => {},
      rpc: async (method, p) => {
        calls.push(method);
        if (method === 'thread/resume')
          return {
            modelProvider: condition === 'wrong' ? 'openai' : auth.PROVIDER,
            model: condition === 'unknown-model' ? 'other' : 'one',
            thread: first,
            approvalPolicy: condition === 'stale' ? 'never' : 'on-request',
            sandbox: { type: 'workspaceWrite', networkAccess: false },
          };
        if (method === 'thread/settings/update') {
          assert.deepEqual(p.environments, [target]);
          assert.equal(p.approvalPolicy, 'on-request');
          return {};
        }
        if (method === 'thread/read') return { thread: current };
        throw Error('unexpected call');
      },
    });
    if (['valid', 'missing'].includes(condition)) {
      await a.startThread('original');
      assert.equal(a.permissions.get('original'), 'ask');
      if (condition === 'missing')
        assert.deepEqual(calls, ['thread/resume', 'thread/settings/update', 'thread/read']);
    } else await assert.rejects(a.startThread('original'));
    assert(!calls.includes('turn/start'));
  }
});
test('access expiry cannot launch commands, provider switch rejected', async () => {
  const { Agent, verified } = require('../source/agent');
  let started = 0;
  await assert.rejects(
    Agent.prototype.ask.call(
      { expires: Date.now() - 100, rpc: async () => started++ },
      'ignore',
      'example',
      'low',
    ),
    /到期/,
  );
  assert.equal(started, 0);
  const target = { environmentId: 'tunnelcodex', cwd: '/x', runtimeWorkspaceRoots: ['/x'] };
  assert.throws(() =>
    verified(
      { modelProvider: 'openai', thread: { ephemeral: false, id: 'x', environments: [target] } },
      target,
    ),
  );
});
