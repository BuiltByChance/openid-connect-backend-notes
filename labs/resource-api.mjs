import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { errors, generateKeyPair, jwtVerify, SignJWT } from 'jose';

const now = Date.UTC(2030, 0, 1) / 1000;
const issuer = 'https://auth.example.test';
const resource = 'https://api.example.test/ledger';
const permission = 'ledger:read';
const key = await generateKeyPair('RS256');
const clientId = 'ledger-web';

// The API's operator selects the validation profile. A request cannot change it.
class InvalidAccessToken extends Error {}

async function readLedger(token, validate) {
  let claims;
  try {
    claims = await validate(token);
  } catch (error) {
    if (error instanceof errors.JOSEError || error instanceof InvalidAccessToken) {
      return { status: 401, error: 'invalid_token' };
    }
    throw error;
  }
  if (typeof claims.scope !== 'string' || !claims.scope.split(' ').includes(permission)) {
    return { status: 403, error: 'insufficient_scope' };
  }
  return { status: 200 };
}

// Local signing fixture. Each sample gets a distinct token identifier.
function issue(changes = {}, typ = 'at+jwt', privateKey = key.privateKey) {
  return new SignJWT({
    iss: issuer, aud: resource, sub: 'user-42', client_id: clientId,
    iat: now - 10, exp: now + 300, jti: randomUUID(), scope: permission, ...changes,
  }).setProtectedHeader({ alg: 'RS256', typ }).sign(privateKey);
}

async function validateJwt(token) {
  const { payload } = await jwtVerify(token, key.publicKey, {
    typ: 'at+jwt', algorithms: ['RS256'], issuer, audience: resource,
    requiredClaims: ['iss', 'aud', 'sub', 'client_id', 'exp', 'iat', 'jti'],
    currentDate: new Date(now * 1000),
    clockTolerance: 0,
  });
  for (const field of ['sub', 'client_id', 'jti']) {
    if (typeof payload[field] !== 'string' || !payload[field]) {
      throw new InvalidAccessToken(field);
    }
  }
  return payload;
}

const allowed = { status: 200 };
const invalid = { status: 401, error: 'invalid_token' };
const insufficient = { status: 403, error: 'insufficient_scope' };
for (const typ of ['at+jwt', 'application/at+jwt']) {
  assert.deepEqual(await readLedger(await issue({}, typ), validateJwt), allowed);
}
const otherKey = await generateKeyPair('RS256');
const invalidSamples = [
  await issue({}, 'JWT'),
  await issue({}, 'at+jwt', otherKey.privateKey),
  await issue({ iss: issuer + '/' }),
  await issue({ aud: clientId }),
  await issue({ exp: now }),
  await issue({ jti: undefined }),
];
for (const token of invalidSamples) {
  assert.deepEqual(await readLedger(token, validateJwt), invalid);
}
assert.deepEqual(await readLedger(await issue({ scope: 'ledger:read-all' }), validateJwt), insufficient);
console.log('PASS JWT: both access-token media types -> 200; type, signature, iss, aud, exp, jti checked -> 401');
console.log('PASS JWT scope: ledger:read-all does not grant ledger:read -> 403');

// Introspection fixtures. The API authenticates with a separate, ephemeral service credential.
const endpoint = new URL('/introspect', issuer);
const serviceCredential = randomBytes(32).toString('base64url');
const active = { active: true, aud: resource, exp: now + 300, scope: permission };
const records = new Map();
function opaqueSample(response) {
  const handle = randomBytes(32).toString('base64url');
  records.set(handle, response);
  return handle;
}

// In-process substitute for the AS's authenticated HTTPS endpoint.
async function introspectionFixture(request) {
  assert.equal(request.url, endpoint.href);
  assert.equal(request.method, 'POST');
  if (request.headers.get('authorization') !== 'Bearer ' + serviceCredential) {
    return new Response(null, { status: 401 });
  }
  const body = await request.formData();
  assert.equal(body.get('token_type_hint'), 'access_token');
  return Response.json(records.get(body.get('token')) ?? { active: false });
}

async function introspect(token, credential = serviceCredential) {
  const response = await introspectionFixture(new Request(endpoint, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + credential },
    body: new URLSearchParams({ token, token_type_hint: 'access_token' }),
  }));
  if (!response.ok) throw new Error('introspection service returned HTTP ' + response.status);
  const result = await response.json();
  const audiences = Array.isArray(result.aud) ? result.aud : [result.aud];
  // This AS contract returns aud and exp on every active access-token record.
  if (result.active !== true || !audiences.includes(resource) ||
      !Number.isFinite(result.exp) || result.exp <= now) {
    throw new InvalidAccessToken('inactive or outside the resource contract');
  }
  return result;
}

const handle = opaqueSample(active);
assert.deepEqual(await readLedger(handle, introspect), allowed);
assert.deepEqual(await readLedger('unknown-fixture', introspect), invalid);
assert.deepEqual(await readLedger(opaqueSample({ ...active, aud: 'another-api' }), introspect), invalid);
assert.deepEqual(await readLedger(opaqueSample({ ...active, exp: now }), introspect), invalid);
assert.deepEqual(await readLedger(opaqueSample({ ...active, scope: 'ledger:summary' }), introspect), insufficient);
await assert.rejects(readLedger(handle, token => introspect(token, 'incorrect-fixture')), /service returned HTTP 401/);
console.log('PASS introspection: active + matching resource, expiry, scope -> 200; inactive/wrong audience/expired -> 401; missing scope -> 403');
console.log('PASS service identity: rejected API credential -> introspection HTTP 401, ledger access denied');
