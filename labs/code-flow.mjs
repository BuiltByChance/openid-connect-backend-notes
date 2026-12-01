import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import * as oidc from 'openid-client';
import { CookieJar } from 'tough-cookie';
import { makeProvider } from './provider.mjs';

const clientId = 'review-backend';
const clientSecret = randomBytes(32).toString('hex');
const interactionKey = randomBytes(32).toString('hex');
const denyConsent = process.argv.includes('--deny');
const transactions = new Map();

function serve(server, handler) {
  server.on('request', (req, res) => {
    Promise.resolve(handler(req, res)).catch(error => {
      console.error('本机请求失败', error.code ?? error.name);
      res.writeHead(500).end('lab request failed');
    });
  });
}

async function listen(server, host) {
  server.listen(0, host);
  await once(server, 'listening');
  return `http://${host}:${server.address().port}`;
}

function relyingParty(config, rpOrigin) {
  return async (req, res) => {
    const url = new URL(req.url, rpOrigin);
    res.setHeader('Cache-Control', 'no-store');
    if (url.origin !== rpOrigin || req.method !== 'GET') return res.writeHead(400).end();
    if (url.pathname === '/login') {
      const transactionId = randomBytes(32).toString('hex');
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      transactions.set(transactionId, { state, nonce, verifier, expires: Date.now() + 300_000 });
      // 只有短期句柄进入浏览器；回调路径 + Cookie 将事务绑定到发起登录的浏览器。
      res.setHeader('Set-Cookie', `login_tx=${transactionId}; HttpOnly; SameSite=Lax; Path=/callback; Max-Age=300`);
      const location = oidc.buildAuthorizationUrl(config, {
        response_type: 'code', scope: 'openid', redirect_uri: rpOrigin + '/callback',
        state, nonce, code_challenge_method: 'S256',
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      });
      return res.writeHead(302, { location: location.href }).end();
    }
    if (url.pathname !== '/callback') return res.writeHead(404).end();
    const transactionId = /(?:^|;\s*)login_tx=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    const tx = transactions.get(transactionId);
    transactions.delete(transactionId);
    res.setHeader('Set-Cookie', 'login_tx=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/callback');
    if (!tx || tx.expires <= Date.now()) return res.writeHead(400).end('login transaction expired');
    try {
      const tokens = await oidc.authorizationCodeGrant(config, url, {
        expectedState: tx.state, expectedNonce: tx.nonce, pkceCodeVerifier: tx.verifier,
        idTokenExpected: true,
      });
      const claims = tokens.claims();
      assert.ok(claims && claims.iss === config.serverMetadata().issuer);
      assert.equal(claims.aud, clientId); // 此实验只签发单受众令牌。
      assert.equal(claims.sub, 'learner-42');
      assert.ok(tokens.access_token && tokens.id_token);
      return res.writeHead(200).end(claims.sub);
    } catch (error) {
      if (error instanceof oidc.AuthorizationResponseError && error.error === 'access_denied') {
        return res.writeHead(403).end('access_denied');
      }
      throw error;
    }
  };
}

// 浏览器只跟随重定向和存取 Cookie；换码使用上面 RP 中的独立 HTTP 客户端。
async function followLogin(rpOrigin, issuer, metadata) {
  const jar = new CookieJar();
  let url = new URL('/login', rpOrigin);
  for (let step = 0; step < 12; step += 1) {
    assert.ok([rpOrigin, issuer].includes(url.origin));
    const headers = { cookie: await jar.getCookieString(url.href) };
    if (url.origin === issuer && url.pathname.startsWith('/interaction/')) {
      headers['x-lab-interaction'] = interactionKey;
    }
    if (url.origin + url.pathname === metadata.authorization_endpoint) {
      const q = url.searchParams;
      assert.ok(q.get('response_type') === 'code' && q.get('scope') === 'openid');
      assert.ok(q.get('state') && q.get('nonce') && q.get('code_challenge'));
      assert.equal(q.get('code_challenge_method'), 'S256');
      assert.ok(!q.has('code_verifier') && !q.has('client_secret'));
      console.log('授权请求  response_type=code  scope=openid  state + nonce + S256');
    }
    if (url.origin === rpOrigin && url.pathname === '/callback') {
      assert.ok(/(?:^|;\s*)login_tx=/.test(headers.cookie));
      assert.ok(!/(?:^|;\s*)_session(?:\.sig)?=/.test(headers.cookie));
      if (!denyConsent) {
        const opCookies = await jar.getCookies(issuer);
        assert.ok(opCookies.some(cookie => cookie.key === '_session'));
      }
      assert.ok(url.searchParams.has(denyConsent ? 'error' : 'code') && url.searchParams.has('state'));
      assert.ok(!url.searchParams.has('access_token') && !url.searchParams.has('id_token'));
      assert.equal(url.searchParams.get('iss'), issuer);
      console.log('浏览器回调  ' + (denyConsent ? 'error + state + iss' : 'code + state + iss'));
    }
    const response = await fetch(url, { headers, redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) await jar.setCookie(cookie, url.href);
    const body = await response.text();
    if ([302, 303].includes(response.status)) {
      url = new URL(response.headers.get('location'), url);
      continue;
    }
    assert.equal(response.status, denyConsent ? 403 : 200);
    assert.equal(body, denyConsent ? 'access_denied' : 'learner-42');
    return;
  }
  throw new Error('登录重定向次数超限');
}

const rpServer = createServer();
const opServer = createServer();
try {
  const rpOrigin = await listen(rpServer, '127.0.0.1');
  const issuer = await listen(opServer, 'localhost');
  const redirectUri = rpOrigin + '/callback';
  serve(opServer, await makeProvider(issuer, {
    client_id: clientId, client_secret: clientSecret, redirect_uris: [redirectUri],
    response_types: ['code'], grant_types: ['authorization_code'],
    token_endpoint_auth_method: 'client_secret_basic',
  }, interactionKey, denyConsent));
  const config = await oidc.discovery(new URL(issuer), clientId, {
    id_token_signed_response_alg: 'RS256',
  }, oidc.ClientSecretBasic(clientSecret), {
    execute: [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks],
  });
  const metadata = config.serverMetadata();
  assert.equal(metadata.issuer, issuer);
  assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
  console.log('发现文档  issuer 匹配，OP 支持 S256');
  let tokenRequests = 0;
  let jwksRequests = 0;
  config[oidc.customFetch] = async (url, options) => {
    if (url === metadata.token_endpoint) {
      tokenRequests += 1;
      const form = new URLSearchParams(options.body);
      assert.equal(options.method, 'POST');
      assert.equal(form.get('grant_type'), 'authorization_code');
      assert.equal(form.get('redirect_uri'), redirectUri);
      assert.ok(form.has('code') && form.has('code_verifier'));
      assert.ok(new Headers(options.headers).get('Authorization')?.startsWith('Basic '));
      console.log('后端换码  POST  client_secret_basic  code_verifier  redirect_uri 匹配');
    }
    if (url === metadata.jwks_uri) jwksRequests += 1;
    return fetch(url, options);
  };
  serve(rpServer, relyingParty(config, rpOrigin));
  await followLogin(rpOrigin, issuer, metadata);
  assert.equal(tokenRequests, denyConsent ? 0 : 1);
  assert.equal(jwksRequests, denyConsent ? 0 : 1);
  console.log(denyConsent ? '用户拒绝  access_denied，换码请求 0 次' : '登录完成  JWKS 验签  sub=learner-42');
} finally {
  await Promise.all([rpServer[Symbol.asyncDispose](), opServer[Symbol.asyncDispose]()]);
}
