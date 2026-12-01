import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import * as oidc from 'openid-client'

const trustedIssuer = 'https://login.example.test/tenants/bookshop'
const metadata = {
  issuer: trustedIssuer,
  authorization_endpoint: trustedIssuer + '/authorize',
  token_endpoint: trustedIssuer + '/token',
  jwks_uri: trustedIssuer + '/keys',
  userinfo_endpoint: trustedIssuer + '/userinfo',
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['RS256'],
  token_endpoint_auth_methods_supported: ['client_secret_basic'],
  code_challenge_methods_supported: ['S256'],
  scopes_supported: ['openid', 'profile'],
}
const registration = {
  client_id: 'bookshop-backend',
  redirect_uris: ['https://bookshop.example.test/auth/callback'],
  token_endpoint_auth_method: 'client_secret_basic',
}

async function discover(document) {
  // 固定传输响应，仍由 openid-client 构造请求并解析元数据。
  const config = await oidc.discovery(new URL(trustedIssuer), registration.client_id, {
    ...registration,
    client_secret: randomBytes(32).toString('base64url'),
  }, undefined, {
    [oidc.customFetch]: async (url, options) => {
      assert.equal(options.method, 'GET')
      assert.equal(String(url), trustedIssuer + '/.well-known/openid-configuration')
      return Response.json(document)
    },
  })
  assert.equal(config.serverMetadata().issuer, trustedIssuer)
  return config
}

const config = await discover(metadata)
console.log('Discovery GET /tenants/bookshop/.well-known/openid-configuration')
console.log('OP endpoints:', ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'userinfo_endpoint']
  .map(key => new URL(config.serverMetadata()[key]).pathname).join(' | '))
await assert.rejects(discover({ ...metadata, issuer: trustedIssuer + '/other' }),
  { code: 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED' })
console.log('issuer mismatch → rejected')

const callback = registration.redirect_uris[0]
assert(registration.redirect_uris.includes(callback))
assert(!registration.redirect_uris.includes(callback + '/'))
assert(config.serverMetadata().token_endpoint_auth_methods_supported.includes(registration.token_endpoint_auth_method))
assert(config.serverMetadata().response_types_supported.includes('code'))
assert(config.serverMetadata().code_challenge_methods_supported.includes('S256'))
const authUrl = oidc.buildAuthorizationUrl(config, {
  redirect_uri: callback, response_type: 'code', scope: 'openid profile',
  state: oidc.randomState(), nonce: oidc.randomNonce(),
  code_challenge: await oidc.calculatePKCECodeChallenge(oidc.randomPKCECodeVerifier()),
  code_challenge_method: 'S256',
})
assert.equal(authUrl.searchParams.get('client_id'), registration.client_id)
assert.equal(authUrl.searchParams.get('redirect_uri'), callback)
assert(!authUrl.searchParams.has('client_secret'))
console.log('RP registration → exact callback, client_secret_basic, code + S256')

// 从旧系统的请求参数辨认流程；本地示例实际只启用授权码流程。
function classify(scope, responseType) {
  if (!scope.split(' ').includes('openid')) return 'OAuth'
  const parts = responseType.split(' ').sort().join(' ')
  if (parts === 'code') return 'Code'
  if (['id_token', 'id_token token'].includes(parts)) return 'Implicit'
  if (['code id_token', 'code token', 'code id_token token'].includes(parts)) return 'Hybrid'
  return 'unsupported'
}

for (const [scope, responseType, expected] of [
  ['orders.read', 'code', 'OAuth'],
  ['openid profile', 'code', 'Code'],
  ['openid', 'id_token', 'Implicit'],
  ['openid', 'id_token token', 'Implicit'],
  ['openid', 'code id_token', 'Hybrid'],
  ['openid', 'token code', 'Hybrid'],
  ['openid', 'code id_token token', 'Hybrid'],
  ['openid', 'token', 'unsupported'],
]) {
  assert.equal(classify(scope, responseType), expected)
  console.log('scope=%s | response_type=%s → %s', scope, responseType, expected)
}
