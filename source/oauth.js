'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const { requireThat: check } = require('./policy');
const ISSUER = 'https://auth.openai.com';
const API = 'https://api.openai.com/v1';
const DYNAMIC = 'dynamic_agent_client';
const { displayName: NAME } = require('./package.json');
const PROVIDER = 'openai_chatgpt_plan';
const SCOPE = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const random = () => crypto.randomBytes(32).toString('base64url');
function attempt(host, prior) {
  const verifier = random(),
    state = random(),
    nonce = random();
  return { state, nonce, verifier, prior, host };
}
function authorizeURL(a, port) {
  a.redirect = 'http://127.0.0.1:' + port + '/auth/callback';
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: a.prior?.client || DYNAMIC,
    ...(!a.prior?.client ? { agent_name_hint: NAME } : {}),
    ext_agent_host_id: a.host,
    redirect_uri: a.redirect,
    scope: SCOPE,
    resource: API,
    state: a.state,
    nonce: a.nonce,
    code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(a.verifier).digest('base64url'),
  });
  return ISSUER + '/api/accounts/authorize?' + p.toString().replaceAll('+', '%20');
}
function callback(a, url) {
  const q = url.searchParams;
  check(
    url.origin + url.pathname === a.redirect &&
      !url.hash &&
      q.get('state') === a.state &&
      ['code', 'client_id', 'state', 'error', 'iss'].every((k) => q.getAll(k).length <= 1),
    'OAuth 回调校验失败。',
  );
  check(!q.has('error'), '登录已取消或套餐分享未授权。');
  check(!q.has('iss') || q.get('iss') === ISSUER, '授权来源不符。');
  const client = q.get('client_id') ?? a.prior?.client;
  check(
    typeof client === 'string' &&
      /^[A-Za-z0-9_.-]{5,256}$/.test(client) &&
      client !== DYNAMIC &&
      (!a.prior?.client || client === a.prior.client) &&
      q.get('code') &&
      q.get('code').length < 8192,
    '应用注册未完成或客户端不匹配。',
  );
  return {
    grant_type: 'authorization_code',
    client_id: client,
    code: q.get('code'),
    code_verifier: a.verifier,
    redirect_uri: a.redirect,
  };
}
async function browser(a, open, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let finished = false;
    const server = http.createServer((req, res) => {
      const no = (code, txt) => {
        res.writeHead(code, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        });
        res.end(txt);
      };
      if (
        finished ||
        req.method !== 'GET' ||
        req.headers.host !== '127.0.0.1:' + server.address()?.port ||
        !req.url.startsWith('/auth/callback?')
      )
        return no(404, 'Invalid callback');
      let url;
      try {
        url = new URL(req.url, a.redirect);
      } catch {
        return no(400, 'Invalid URL');
      }
      if (url.searchParams.get('state') !== a.state) return no(400, 'Invalid state');
      try {
        const form = callback(a, url);
        no(200, NAME + ' 已收到回调。请返回 VS Code 查看套餐授权结果，可以关闭此标签页。');
        finish(null, form);
      } catch (e) {
        no(400, '授权未完成，请返回 VS Code。');
        finish(e);
      }
    });
    const abort = () => finish(Error('已取消授权。'));
    const timeout = setTimeout(() => finish(Error('登录超时，请重新登录。')), 600000);
    function finish(e, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      server.close();
      server.closeIdleConnections?.();
      if (e) reject(e);
      else resolve(value);
    }
    server.on('error', () => finish(Error('无法开启 Mac 本机授权回调。')));
    signal?.addEventListener('abort', abort, { once: true });
    server.listen(0, '127.0.0.1', async () => {
      if (finished) return server.close();
      try {
        check(await open(authorizeURL(a, server.address().port)), '未能打开浏览器。');
      } catch {
        finish(Error('请允许 VS Code 打开 OpenAI 登录页面。'));
      }
    });
  });
}
async function request(url, opts = {}) {
  let r;
  try {
    r = await fetch(url, {
      ...opts,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
      credentials: 'omit',
    });
  } catch {
    throw Error('Mac 无法访问 OpenAI 官方端点，请检查网络。');
  }
  if (!r.ok) {
    const code = (await r.json().catch(() => null))?.error;
    if (code === 'invalid_grant') throw Error('本插件的授权已失效，请重新使用 ChatGPT 登录。');
    throw Error(
      'OpenAI ' +
        r.status +
        ' · ' +
        (r.status === 429
          ? '已限流或达到套餐上限，请检查用量。'
          : '授权或套餐请求失败，未使用备用密钥。'),
    );
  }
  return r;
}
async function exchange(form) {
  const r = await request(ISSUER + '/api/accounts/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({ ...form, resource: API }),
  });
  return r.json().catch(() => {
    throw Error('授权响应格式不正确。');
  });
}
async function identity(jwt, client, nonce, prior, keys) {
  try {
    const { jwtVerify, createLocalJWKSet } = await import('./vendor/jose/dist/webapi/index.js');
    const jwks = keys || (await (await request(ISSUER + '/.well-known/jwks.json')).json());
    const { payload: p } = await jwtVerify(jwt, createLocalJWKSet(jwks), {
      algorithms: ['RS256'],
      issuer: ISSUER,
      audience: client,
      requiredClaims: ['iat', 'sub', 'exp'],
      clockTolerance: 30,
    });
    check(
      typeof p.sub === 'string' &&
        p.sub &&
        (!prior || prior === p.sub) &&
        p.iat <= Date.now() / 1000 + 30 &&
        (!p.azp || p.azp === client) &&
        (!Array.isArray(p.aud) || p.aud.length === 1 || p.azp === client) &&
        (!nonce || p.nonce === nonce),
      'identity',
    );
    return p.sub;
  } catch {
    throw Error('ChatGPT 登录签名、账号或授权校验失败。');
  }
}
function tokenRecord(r, client, sub, old, now = Date.now()) {
  const scopes = String(r.scope ?? old?.scope ?? '').split(/\s+/);
  check(
    ['chatgpt.tokens.use.direct', 'resource.invoke'].every((k) => scopes.includes(k)),
    '未授予 ChatGPT 套餐用量权限，已停止。',
  );
  check(
    /^Bearer$/i.test(r.token_type) &&
      typeof r.access_token === 'string' &&
      r.access_token.length > 20 &&
      typeof r.refresh_token === 'string' &&
      r.refresh_token.length > 10 &&
      Number.isFinite(r.expires_in) &&
      r.expires_in > 0 &&
      (!old || (old.sub === sub && old.client === client)),
    'OAuth 凭据不完整或账号发生变化。',
  );
  const limit = Number(r.earliest_refresh_at);
  const earliest = Number.isFinite(limit)
    ? limit < 1e12
      ? limit * 1000
      : limit
    : Date.parse(r.earliest_refresh_at);
  return {
    client,
    sub,
    scope: scopes.join(' '),
    access: r.access_token,
    refresh: r.refresh_token,
    expires: now + 1000 * r.expires_in,
    earliest: earliest || 0,
    revision: random(),
    grant: old?.grant || random(),
  };
}
async function signIn(host, prior, open, signal) {
  const a = attempt(host, prior);
  const form = await browser(a, open, signal);
  signal.throwIfAborted();
  const r = await exchange(form);
  const sub = await identity(r.id_token, form.client_id, a.nonce, prior?.sub);
  return tokenRecord(r, form.client_id, sub);
}
async function renew(old) {
  const r = await exchange({
    grant_type: 'refresh_token',
    client_id: old.client,
    refresh_token: old.refresh,
  });
  if (r.id_token) await identity(r.id_token, old.client, null, old.sub);
  return tokenRecord(r, old.client, old.sub, old);
}
async function revoke(old) {
  if (!old?.refresh) return true;
  const d = await (await request(ISSUER + '/.well-known/openid-configuration')).json();
  check(
    d.issuer === ISSUER && d.revocation_endpoint === ISSUER + '/api/accounts/oauth/revoke',
    '无法核实撤销地址。',
  );
  const r = await request(d.revocation_endpoint, {
    method: 'POST',
    body: new URLSearchParams({
      token: old.refresh,
      token_type_hint: 'refresh_token',
      client_id: old.client,
    }),
  });
  return r.status === 200;
}
async function catalog(access) {
  const result = await request(API + '/models', { headers: { Authorization: 'Bearer ' + access } });
  const list = (await result.json().catch(() => ({}))).models;
  check(Array.isArray(list), '未获得 ChatGPT 套餐模型目录，已停止。');
  return list.filter(
    (x) =>
      x.visibility === 'list' &&
      typeof x.slug === 'string' &&
      /^[A-Za-z0-9._-]{1,120}$/.test(x.slug),
  );
}
module.exports = {
  API,
  NAME,
  PROVIDER,
  attempt,
  authorizeURL,
  callback,
  identity,
  tokenRecord,
  signIn,
  renew,
  revoke,
  catalog,
  browser,
};
