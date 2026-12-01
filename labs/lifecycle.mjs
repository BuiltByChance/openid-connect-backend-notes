import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, jwtVerify, SignJWT } from 'jose';

// 内存时间线，不发出网络请求。每次运行都创建独立的签名密钥、授权和会话。
let now = 1_900_000_000;
const issuer = 'https://issuer.example';
const clientId = 'review-backend';
const metadata = { end_session_endpoint: issuer + '/logout' };
const client = { post_logout_redirect_uris: ['https://rp.example/signed-out'] };
const browserId = randomUUID();
const rpSessions = new Set([browserId]);
const opSessions = new Set([browserId]);
const logoutStates = new Map();

// 仅模拟本实验的 web client、code flow 和明确同意分支。
function permitOffline({ scope, responseType, prompt, userConsented }) {
  return scope.split(' ').includes('offline_access') && responseType === 'code' &&
    prompt.split(' ').includes('consent') && userConsented;
}
const request = {
  scope: 'openid email offline_access', responseType: 'code', prompt: 'consent', userConsented: true,
};
assert.equal(permitOffline({ ...request, scope: 'openid' }), false);
assert.equal(permitOffline({ ...request, responseType: 'id_token' }), false);
assert.equal(permitOffline({ ...request, userConsented: false }), false);
assert.equal(permitOffline(request), true);
console.log('[offline] openid alone / no code / no consent -> no offline grant | consent + code -> eligible');

const grant = {
  clientId,
  scopes: new Set(request.scope.split(' ')),
  currentRefresh: permitOffline(request) ? randomUUID() : undefined,
  refreshExpiresAt: now + 600,
  revoked: false,
  accessTokens: new Map(),
};
function issueAccess(scopes) {
  const token = randomUUID();
  grant.accessTokens.set(token, { expiresAt: now + 30, scopes: new Set(scopes) });
  return { access_token: token, token_type: 'Bearer', expires_in: 30, scope: [...scopes].join(' ') };
}
function canAccess(token, requiredScope = 'openid') {
  const record = grant.accessTokens.get(token);
  return !grant.revoked && Boolean(record) && now < record.expiresAt && record.scopes.has(requiredScope);
}
function canRefresh(token, at = now) {
  return Boolean(token) && token === grant.currentRefresh && !grant.revoked && at < grant.refreshExpiresAt;
}
function refresh(form, authenticatedClientId, rotate = true) {
  if (form.get('grant_type') !== 'refresh_token') throw new Error('unsupported_grant_type');
  if (authenticatedClientId !== grant.clientId || !canRefresh(form.get('refresh_token'))) {
    throw new Error('invalid_grant');
  }
  const requestedScope = form.get('scope');
  const scopes = requestedScope ? requestedScope.split(' ') : [...grant.scopes];
  if (scopes.some(scope => !grant.scopes.has(scope))) {
    throw new Error('invalid_scope');
  }
  const access = issueAccess(scopes);
  if (!rotate) return access;
  grant.currentRefresh = randomUUID();
  return { ...access, refresh_token: grant.currentRefresh };
}
function refreshForm(token) {
  return new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token });
}

const { publicKey, privateKey } = await generateKeyPair('RS256');
const loginNonce = randomUUID();
const authenticatedAt = now;
function issueIdToken(extraClaims = {}) {
  return new SignJWT({
    iss: issuer, sub: 'u-42', aud: clientId, sid: 'op-session-42',
    auth_time: authenticatedAt, ...extraClaims,
  }).setProtectedHeader({ alg: 'RS256' }).setIssuedAt(now).setExpirationTime(now + 300).sign(privateKey);
}
async function verifyIdToken(token) {
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ['RS256'], issuer, audience: clientId,
    requiredClaims: ['iss', 'sub', 'aud', 'iat', 'exp'], currentDate: new Date(now * 1000), maxTokenAge: 300,
  });
  return payload;
}
const idToken = await issueIdToken({ nonce: loginNonce });
const original = await verifyIdToken(idToken);
assert.equal(original.nonce, loginNonce);
// OP 留存对这次签发的 ID Token 与当前浏览器会话的关联，用于识别注销提示。
const issuedHints = new Map([[idToken, browserId]]);
const first = { ...issueAccess(grant.scopes), refresh_token: grant.currentRefresh, id_token: idToken };
assert.equal(canAccess(first.access_token), true);
assert.equal(canAccess(first.access_token, 'email'), true);
now += first.expires_in;
assert.equal(canAccess(first.access_token), false);
assert.equal(rpSessions.has(browserId) && opSessions.has(browserId), true);
console.log('[clock] t+30: access expired | RP session active | OP session active');

// 机密客户端的身份在该函数调用前已验证，此处聚焦于授权与客户端绑定。
assert.throws(() => refresh(refreshForm(first.refresh_token), 'another-client'), /invalid_grant/);
const expanded = refreshForm(first.refresh_token);
expanded.set('scope', 'openid admin');
assert.throws(() => refresh(expanded, clientId), /invalid_scope/);
const narrowed = refreshForm(first.refresh_token);
narrowed.set('scope', 'openid');
const next = refresh(narrowed, clientId);
assert.equal(next.scope, 'openid');
assert.equal(canAccess(next.access_token), true);
assert.equal(canAccess(next.access_token, 'email'), false);
assert.equal(canRefresh(first.refresh_token), false);
assert.equal(canRefresh(next.refresh_token), true);
assert.equal(canRefresh(next.refresh_token, grant.refreshExpiresAt), false);
assert.equal(Object.hasOwn(next, 'id_token'), false);
console.log('[refresh] new access valid | refresh rotated | old refresh inactive | no new ID Token');
console.log('[expiry] new refresh valid at t+30 | expires at t+600');
const withoutRotation = refresh(refreshForm(next.refresh_token), clientId, false);
assert.equal(withoutRotation.scope, request.scope);
assert.equal(canAccess(withoutRotation.access_token, 'email'), true);
console.log('[refresh scope] openid only -> email unavailable | omit scope on next refresh -> email available');
const storedRefresh = withoutRotation.refresh_token ?? next.refresh_token;
assert.equal(Object.hasOwn(withoutRotation, 'refresh_token'), false);
assert.equal(canRefresh(storedRefresh), true);
console.log('[refresh options] scope expansion -> invalid_scope | omitted refresh_token -> retain current');

// 这个 OP 只为一个字符串受众签发 ID Token。RP 保存最初已验证的身份以核对刷新结果。
async function verifyRefreshedIdToken(token) {
  const claims = await verifyIdToken(token);
  assert.equal(claims.iss, original.iss, 'issuer changed');
  assert.equal(claims.sub, original.sub, 'subject changed');
  assert.equal(claims.aud, original.aud, 'audience changed');
  if (claims.auth_time !== undefined) assert.equal(claims.auth_time, original.auth_time, 'authentication time changed');
  if (claims.nonce !== undefined) assert.equal(claims.nonce, original.nonce, 'nonce changed');
  return claims;
}
const withIdToken = { ...refresh(refreshForm(storedRefresh), clientId, false), id_token: await issueIdToken() };
const renewed = await verifyRefreshedIdToken(withIdToken.id_token);
assert.equal(renewed.iat, original.iat + 30);
assert.equal(renewed.auth_time, authenticatedAt);
assert.equal(renewed.nonce, undefined);
await verifyRefreshedIdToken(await issueIdToken({ nonce: loginNonce }));
await assert.rejects(verifyRefreshedIdToken(await issueIdToken({ sub: 'u-84' })), /subject changed/);
await assert.rejects(verifyRefreshedIdToken(await issueIdToken({ auth_time: now })), /authentication time changed/);
await assert.rejects(verifyRefreshedIdToken(await issueIdToken({ nonce: randomUUID() })), /nonce changed/);
console.log('[refresh identity] same identity | iat +30s | original auth_time | nonce omitted or matched');

const logout = new URL(metadata.end_session_endpoint);
const returnUri = client.post_logout_redirect_uris[0];
const state = randomUUID();
logoutStates.set(browserId, state);
logout.search = new URLSearchParams({
  id_token_hint: first.id_token, post_logout_redirect_uri: returnUri, state,
}).toString();
rpSessions.delete(browserId);
assert.equal(opSessions.has(browserId), true);
console.log('[local logout] RP session closed | OP session active');

function opLogout(url, browser) {
  const params = url.searchParams;
  if (!client.post_logout_redirect_uris.includes(params.get('post_logout_redirect_uri'))) {
    throw new Error('unregistered logout redirect');
  }
  if (issuedHints.get(params.get('id_token_hint')) !== browser || !opSessions.has(browser)) {
    throw new Error('unknown logout session');
  }
  opSessions.delete(browser);
  const callback = new URL(params.get('post_logout_redirect_uri'));
  callback.searchParams.set('state', params.get('state'));
  return callback;
}
function completeLogout(callback, browser) {
  const expected = logoutStates.get(browser);
  if (!expected || expected !== callback.searchParams.get('state')) throw new Error('unexpected logout state');
  logoutStates.delete(browser);
}
const unregistered = new URL(logout);
unregistered.searchParams.set('post_logout_redirect_uri', returnUri + '/');
assert.throws(() => opLogout(unregistered, browserId), /unregistered logout redirect/);
const callback = opLogout(logout, browserId);
assert.equal(opSessions.has(browserId), false);
assert.equal(callback.origin + callback.pathname, returnUri);
completeLogout(callback, browserId);
assert.throws(() => completeLogout(callback, browserId), /unexpected logout state/);
assert.equal(canRefresh(next.refresh_token), true);
console.log('[OP logout] exact return URI | state consumed | OP session closed | offline grant active');

// 本 OP 的撤销策略覆盖同一授权下的所有令牌。
grant.revoked = true;
assert.equal(canAccess(next.access_token), false);
assert.throws(() => refresh(refreshForm(next.refresh_token), clientId), /invalid_grant/);
console.log('[revoke] grant revoked | access inactive | refresh -> invalid_grant');
