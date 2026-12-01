import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

// 夹具承接第 2、3 章：登录已完成，RP 已经验证该 ID Token。
const verifiedIdentity = { iss: 'https://issuer.example', sub: 'u-42' };
const profile = {
  sub: 'u-42', name: 'Lin', preferred_username: 'lin',
  email: 'lin@example.test', email_verified: true,
};
const tokens = new Map();

// 模拟授权已经完成后，OP 为特定资源记录的授权结果。
function grant(resource, scopes, claims = {}) {
  const token = randomUUID();
  tokens.set(token, { resource, scopes: new Set(scopes.split(' ')), claims });
  return token;
}

function send(res, status, body, challenge) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (challenge) headers['WWW-Authenticate'] = challenge;
  res.writeHead(status, headers).end(JSON.stringify(body));
}

// 这一端点只实现本章展示的部分字段。具体披露仍由 OP 决定。
function userInfo({ scopes, claims }) {
  const result = { sub: profile.sub };
  if (scopes.has('profile')) result.name = profile.name;
  if (scopes.has('email')) {
    result.email = profile.email;
    result.email_verified = profile.email_verified;
  }
  if (Object.hasOwn(claims.userinfo ?? {}, 'preferred_username')) {
    result.preferred_username = profile.preferred_username;
  }
  return result;
}

const server = createServer((req, res) => {
  const path = req.url;
  if (req.method !== 'GET' || !['/userinfo', '/orders'].includes(path)) {
    return send(res, 404, {});
  }
  const match = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
  if (!match) return send(res, 401, {}, 'Bearer realm="lab"');
  const credential = tokens.get(match[1]);
  if (credential?.resource !== path) {
    return send(res, 401, {}, 'Bearer error="invalid_token"');
  }
  if (path === '/userinfo') return send(res, 200, userInfo(credential));
  if (!credential.scopes.has('orders:read')) {
    return send(res, 403, {}, 'Bearer error="insufficient_scope", scope="orders:read"');
  }
  return send(res, 200, { orders: ['sample-order'] });
});

function accountKey(identity) {
  // 数据库中可用对应的两列构成唯一键，并使用区分大小写的比较。
  return JSON.stringify([identity.iss, identity.sub]);
}

function saveProfile(accounts, identity, claims) {
  if (claims.sub !== identity.sub) throw new Error('subject mismatch');
  accounts.set(accountKey(identity), claims);
}

await new Promise((resolve, reject) => {
  server.once('error', reject).listen(0, '127.0.0.1', resolve);
});
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  function get(path, token) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    return fetch(new URL(path, base), { headers, redirect: 'error' });
  }

  const basic = grant('/userinfo', 'openid');
  const full = grant('/userinfo', 'openid profile email');
  const basicResponse = await get('/userinfo', basic);
  assert.equal(basicResponse.status, 200);
  assert.deepEqual(await basicResponse.json(), { sub: profile.sub });
  const fullResponse = await get('/userinfo', full);
  assert.equal(fullResponse.status, 200);
  const claims = await fullResponse.json();
  assert.deepEqual(claims, {
    sub: profile.sub, name: profile.name, email: profile.email, email_verified: true,
  });
  console.log('[scope] openid -> sub | openid profile email -> sub,name,email,email_verified');

  const individualClaims = { userinfo: { preferred_username: null } };
  const byName = grant('/userinfo', 'openid', individualClaims);
  assert.deepEqual(await (await get('/userinfo', byName)).json(), {
    sub: profile.sub, preferred_username: 'lin',
  });
  console.log('[claims] openid + claims.userinfo.preferred_username -> sub,preferred_username');

  const accounts = new Map();
  saveProfile(accounts, verifiedIdentity, claims);
  assert.throws(() => saveProfile(accounts, verifiedIdentity, { sub: 'u-84' }), /subject mismatch/);
  assert.deepEqual(accounts.get(accountKey(verifiedIdentity)), claims);
  const otherIssuer = { iss: 'https://second-issuer.example', sub: verifiedIdentity.sub };
  saveProfile(accounts, otherIssuer, { sub: profile.sub, email: profile.email });
  assert.equal(accounts.size, 2);
  console.log('[identity] subject mismatch -> discard | same sub and email, two issuers -> 2 accounts');

  const noCredentials = await get('/userinfo');
  assert.equal(noCredentials.status, 401);
  assert.match(noCredentials.headers.get('www-authenticate'), /^Bearer /);
  const wrongResource = await get('/orders', full);
  assert.equal(wrongResource.status, 401);
  assert.match(wrongResource.headers.get('www-authenticate'), /invalid_token/);
  const limited = await get('/orders', grant('/orders', 'orders:summary'));
  assert.equal(limited.status, 403);
  assert.match(limited.headers.get('www-authenticate'), /insufficient_scope/);
  const permitted = await get('/orders', grant('/orders', 'orders:read'));
  assert.equal(permitted.status, 200);
  assert.deepEqual(await permitted.json(), { orders: ['sample-order'] });
  console.log('[api] no Bearer -> 401 | wrong resource -> 401 | missing scope -> 403 | orders:read -> 200');
} finally {
  const closed = once(server, 'close');
  server.close();
  await closed;
}
