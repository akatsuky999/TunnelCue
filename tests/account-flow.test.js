'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { randomUUID, createHash } = require('node:crypto');
const { URI } = require('vscode-uri');
const { mock } = require('./fixture');
const { Account } = require('../source/account');
const oauth = require('../source/oauth');

test('ChatGPT registration, browser callback, plan opt-in, token rotation and revocation stay on the Mac', async (t) => {
  const { generateKeyPair, exportJWK, SignJWT } =
    await import('../source/vendor/jose/dist/webapi/index.js');
  const pair = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'fixture' };
  const client = 'test-client-' + randomUUID(),
    sub = 'user-' + randomUUID();
  const dir = await fs.mkdtemp('/private/tmp/tcx-auth-');
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { v } = mock();
  const secretStore = new Map();
  const ctx = {
    subscriptions: [],
    globalStorageUri: { fsPath: dir },
    secrets: {
      async get(key) {
        assert.equal(key, 'tunnelcodex.oauth.v1');
        return secretStore.get(key);
      },
      async store(key, value) {
        assert.equal(key, 'tunnelcodex.oauth.v1');
        secretStore.set(key, value);
      },
      onDidChange() {
        return { dispose() {} };
      },
    },
  };
  const mac = new Account(v, ctx, () => {});
  const prompts = [],
    hosts = [],
    revoked = [];
  let extraUsage = false,
    registration,
    code,
    access,
    refresh,
    identity;
  const browser = globalThis.fetch;
  v.Uri.parse = URI.parse;
  v.commands.executeCommand = () => assert.fail('Login must not call the remote side');
  v.window.showInformationMessage = async (title, options, manage, confirm) => {
    assert(options.modal);
    prompts.push(title);
    assert.equal(manage, 'Manage usage');
    return extraUsage ? manage : confirm;
  };
  let usageVisits = 0;
  v.env.openExternal = async (uri) => {
    const url = new URL(uri.toString(true));
    if (url.href === 'https://chatgpt.com/settings/usage') {
      usageVisits++;
      return true;
    }
    assert.equal(url.origin + url.pathname, 'https://auth.openai.com/api/accounts/authorize');
    registration = url.searchParams;
    hosts.push(registration.get('ext_agent_host_id'));
    const fresh = registration.get('client_id') !== 'dynamic_agent_client';
    if (!fresh) assert.equal(registration.get('agent_name_hint'), 'TunnelCodex');
    else assert.equal(registration.get('client_id'), client);
    const callback = new URL(registration.get('redirect_uri'));
    assert.equal(callback.hostname, '127.0.0.1');
    assert.equal(callback.protocol, 'http:');
    code = randomUUID();
    callback.searchParams.set('state', registration.get('state'));
    callback.searchParams.set('code', code);
    if (!fresh) callback.searchParams.set('client_id', client);
    const reply = await browser(callback, { redirect: 'error' });
    assert.equal(reply.status, 200);
    return true;
  };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    const issuer = 'https://auth.openai.com';
    const form = opts.body;
    if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys: [jwk] });
    if (url === issuer + '/.well-known/openid-configuration')
      return Response.json({ issuer, revocation_endpoint: issuer + '/api/accounts/oauth/revoke' });
    if (url === issuer + '/api/accounts/oauth/revoke') {
      assert.equal(form.get('token'), refresh);
      revoked.push(form.get('token'));
      return Response.json({});
    }
    if (url === oauth.API + '/models') {
      assert.equal(opts.headers.Authorization, 'Bearer ' + access);
      return Response.json({
        models: [
          { slug: 'example', visibility: 'list' },
          { slug: 'hidden', visibility: 'hide' },
        ],
      });
    }
    assert.equal(url, issuer + '/api/accounts/oauth/token');
    assert.equal(opts.method, 'POST');
    assert.equal(form.get('client_id'), client);
    assert.equal(form.get('resource'), oauth.API);
    const renew = form.get('grant_type') === 'refresh_token';
    if (renew) assert.equal(form.get('refresh_token'), refresh);
    else {
      assert.equal(form.get('code'), code);
      assert.equal(form.get('redirect_uri'), registration.get('redirect_uri'));
      assert.equal(
        createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
        registration.get('code_challenge'),
      );
    }
    const now = Math.floor(Date.now() / 1000);
    identity = await new SignJWT({
      iss: issuer,
      aud: client,
      sub,
      iat: now,
      exp: now + 600,
      nonce: registration.get('nonce'),
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' })
      .sign(pair.privateKey);
    access = 'fixture-' + randomUUID();
    refresh = 'refresh-' + randomUUID();
    return Response.json({
      scope: 'openid resource.invoke chatgpt.tokens.use.direct offline_access',
      token_type: 'Bearer',
      access_token: access,
      refresh_token: refresh,
      id_token: identity,
      expires_in: renew ? 3600 : 120,
    });
  });
  const signal = new AbortController().signal;
  assert.equal(await mac.login(signal), true);
  assert.match(prompts[0], /正在使用 ChatGPT 套餐/);
  assert.equal(mac.state, 'confirmed');
  const oldAccess = access,
    oldRefresh = refresh;
  const initialGrant = mac.grant;
  const credential = await mac.access();
  assert.equal(credential.grant, initialGrant);
  assert.equal(credential.access, access);
  assert.notEqual(access, oldAccess);
  assert.notEqual(refresh, oldRefresh);
  assert.equal((await oauth.catalog(access)).length, 1);
  assert(!JSON.stringify([...secretStore.values()]).includes(identity));
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(secretStore.size, 1);
  await mac.logout();
  assert.equal(mac.state, 'offline');
  assert.equal(revoked.length, 1);
  for (const item of [access, refresh, oldAccess, oldRefresh, code, identity])
    assert(!JSON.stringify([...secretStore.values()]).includes(item));
  await mac.login(signal);
  assert.equal(hosts[0], hosts[1]);
  assert.equal(prompts.length, 1);
  assert.equal(mac.state, 'pending');
  await assert.rejects(mac.access(), /点数/);
  extraUsage = true;
  assert.equal(await mac.confirm(), false);
  assert.equal(usageVisits, 1);
  await assert.rejects(mac.access(), /点数/);
  extraUsage = false;
  assert.equal(await mac.confirm(), true);
  assert.notEqual(mac.grant, initialGrant);
  await assert.rejects(mac.access(initialGrant), /授权/);
  await mac.logout();
  assert.equal(revoked.length, 2);
});
