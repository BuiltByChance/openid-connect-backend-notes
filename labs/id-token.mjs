import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  createLocalJWKSet, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify, SignJWT,
} from 'jose';

// Both the issuer fixtures and the RP live in this process. Freeze time to test exact boundaries.
const now = Date.UTC(2030, 0, 1) / 1000;
const issuer = 'https://id.example.test';
const clientId = 'ledger-web';
const ledgerRp = { clientId, trustedAudiences: [clientId, 'ledger-companion'] };
const transaction = { nonce: randomBytes(32).toString('base64url') };
const claims = {
  iss: issuer, sub: 'user-42', aud: clientId,
  iat: now - 10, exp: now + 300, nonce: transaction.nonce,
};

async function makeKey(kid) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' };
  return { jwk, privateKey };
}

function issue(payload, key) {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: key.jwk.kid })
    .sign(key.privateKey);
}

// A registered issuer and its key set are supplied by the RP configuration.
// Each caller below supplies an initial login transaction that included a nonce.
async function verify(token, keys, { expectedIssuer = issuer, login = transaction, rp = ledgerRp } = {}) {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    issuer: expectedIssuer,
    audience: rp.clientId,
    requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce'],
    currentDate: new Date(now * 1000),
    clockTolerance: 0,
    maxTokenAge: 600,
  });

  if (typeof payload.sub !== 'string' || !/^[\x00-\x7f]{1,255}$/u.test(payload.sub)) {
    throw new Error('invalid subject');
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.every(audience => rp.trustedAudiences.includes(audience))) {
    throw new Error('untrusted additional audience');
  }
  // Our registration policy requires azp on multi-audience tokens.
  if ((audiences.length > 1 || payload.azp !== undefined) && payload.azp !== rp.clientId) {
    throw new Error('unexpected authorized party');
  }
  if (payload.nonce !== login.nonce) {
    throw new Error('nonce mismatch');
  }
  if (login.maxAge !== undefined && (
    !Number.isFinite(payload.auth_time) || payload.auth_time > now ||
    now - payload.auth_time > login.maxAge
  )) {
    throw new Error('recent authentication required');
  }
  return payload;
}

const firstKey = await makeKey('key-1');
const secondKey = await makeKey('key-2');
const originalKeys = createLocalJWKSet({ keys: [firstKey.jwk] });
const firstToken = await issue(claims, firstKey);
const verified = await verify(firstToken, originalKeys);

assert.equal(firstToken.split('.').length, 3);
assert.deepEqual(decodeProtectedHeader(firstToken), { alg: 'RS256', kid: 'key-1' });
assert.equal(verified.sub, 'user-42');
assert.equal(firstKey.jwk.d, undefined);
// Simulate a public-key configuration mistake: expected kid, unrelated public key.
const incorrectKeys = createLocalJWKSet({ keys: [{ ...secondKey.jwk, kid: 'key-1' }] });
await assert.rejects(verify(firstToken, incorrectKeys), { code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
const ecKey = await generateKeyPair('ES256');
const ecToken = await new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'ec-key' }).sign(ecKey.privateKey);
await assert.rejects(verify(ecToken, originalKeys), { code: 'ERR_JOSE_ALG_NOT_ALLOWED' });
console.log('PASS signature: 3 JWS segments, RS256, kid=key-1, matching public key required');

async function checkChanges(changes, options) {
  const token = await issue({ ...claims, ...changes }, firstKey);
  return verify(token, originalKeys, options);
}

await assert.rejects(checkChanges({ iss: issuer + '/' }), { claim: 'iss' });
await assert.rejects(checkChanges({ aud: 'another-client' }), { claim: 'aud' });
await checkChanges({ aud: [clientId, 'ledger-companion'], azp: clientId });
await assert.rejects(checkChanges({ aud: [clientId, 'another-client'], azp: clientId }), /additional audience/);
await assert.rejects(checkChanges({ aud: [clientId, 'ledger-companion'] }), /authorized party/);
await assert.rejects(checkChanges({ azp: 'ledger-companion' }), /authorized party/);
console.log('PASS recipient: exact issuer, trusted audiences, registered azp policy');

await assert.rejects(checkChanges({ nonce: undefined }), { claim: 'nonce' });
await assert.rejects(checkChanges({ nonce: 'different-login' }), /nonce mismatch/);
await assert.rejects(checkChanges({ sub: undefined }), { claim: 'sub' });
await assert.rejects(checkChanges({ sub: 42 }), /invalid subject/);
await assert.rejects(checkChanges({ exp: now }), { claim: 'exp' });
await assert.rejects(checkChanges({ iat: now + 1 }), { claim: 'iat' });
await assert.rejects(checkChanges({ iat: now - 601 }), { claim: 'iat' });
const recentLogin = { login: { ...transaction, maxAge: 60 } };
await checkChanges({ auth_time: now - 60 }, recentLogin);
await assert.rejects(checkChanges({ auth_time: now - 61 }, recentLogin), /recent authentication/);
await assert.rejects(checkChanges({}, recentLogin), /recent authentication/);
console.log('PASS transaction and time: nonce, required claims, exp, iat, max_age/auth_time');

// Model a SQL UNIQUE (issuer, subject) constraint with two case-sensitive strings.
function accountKey({ iss, sub }) {
  return JSON.stringify([iss, sub]);
}
const emailBefore = await checkChanges({ email: 'before@example.test' });
const emailAfter = await checkChanges({ email: 'after@example.test' });
assert.equal(accountKey(emailBefore), accountKey(emailAfter));
const secondIssuer = 'https://id-b.example.test';
const secondLogin = { nonce: randomBytes(32).toString('base64url') };
const otherToken = await issue({ ...claims, iss: secondIssuer, nonce: secondLogin.nonce }, secondKey);
const otherKeys = createLocalJWKSet({ keys: [secondKey.jwk] });
const otherIdentity = await verify(otherToken, otherKeys, { expectedIssuer: secondIssuer, login: secondLogin });
assert.notEqual(accountKey(verified), accountKey(otherIdentity));

// OP-side records for one user: one public identifier and an opaque identifier per sector.
const opUser = {
  publicSubject: 'user-42',
  pairwiseBySector: { 'ledger.example.test': 'pw-71bb', 'supplier.example.test': 'pw-3fd0' },
};
async function registeredLogin(registeredClientId, opAssignedSubject) {
  const login = { nonce: randomBytes(32).toString('base64url') };
  const rp = { clientId: registeredClientId, trustedAudiences: [registeredClientId] };
  const token = await issue({ ...claims, aud: rp.clientId, sub: opAssignedSubject, nonce: login.nonce }, firstKey);
  return accountKey(await verify(token, originalKeys, { rp, login }));
}
const publicPortal = await registeredLogin('public-portal', opUser.publicSubject);
const publicReader = await registeredLogin('public-reader', opUser.publicSubject);
assert.equal(publicPortal, publicReader);
const ledger = await registeredLogin('ledger-web', opUser.pairwiseBySector['ledger.example.test']);
const reports = await registeredLogin('ledger-reports', opUser.pairwiseBySector['ledger.example.test']);
const supplier = await registeredLogin('supplier-web', opUser.pairwiseBySector['supplier.example.test']);
assert.equal(ledger, reports);
assert.notEqual(ledger, supplier);
console.log('PASS account: stable across email changes, distinct across issuers; public stable across clients, pairwise stable within each sector');

const rotatedKey = await makeKey('key-3');
const newToken = await issue(claims, rotatedKey);
await assert.rejects(verify(newToken, originalKeys), { code: 'ERR_JWKS_NO_MATCHING_KEY' });
// Simulate replacing the cache with a fresh snapshot from the original issuer's jwks_uri.
const overlappingKeys = createLocalJWKSet({ keys: [firstKey.jwk, rotatedKey.jwk] });
await verify(firstToken, overlappingKeys);
await verify(newToken, overlappingKeys);
console.log('PASS rotation: cached key-1 misses key-3; refreshed JWKS verifies both generations');
