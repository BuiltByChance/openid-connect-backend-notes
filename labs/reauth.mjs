import assert from 'node:assert/strict'
import { URLSearchParams } from 'node:url'

// 输入是已完成协议校验的 ID Token 声明。此处只测应用决策，验签在 id-token.mjs。
const now = 1_900_000_000
const requiredAcr = 'urn:bookshop:staff:strong'
const params = new URLSearchParams({
  scope: 'openid', response_type: 'code', max_age: '300', acr_values: requiredAcr,
})
const maxAge = Number(params.get('max_age'))
const recent = { iat: now - 1, auth_time: now - 180, acr: requiredAcr, amr: ['pwd', 'otp'] }

function decideForSensitiveAction(claims) {
  if (!Number.isFinite(claims.auth_time)) return 'missing_auth_time'
  if (claims.auth_time > now || now - claims.auth_time > maxAge) return 'reauthenticate'
  if (claims.acr !== requiredAcr) return 'step_up'
  return 'allow'
}

for (const [label, claims, expected] of [
  ['signed 1s ago, authenticated 180s ago', recent, 'allow'],
  ['signed 1s ago, authenticated 1800s ago', { ...recent, auth_time: now - 1800 }, 'reauthenticate'],
  ['exactly 300s ago', { ...recent, auth_time: now - 300 }, 'allow'],
  ['auth_time absent', { iat: recent.iat, acr: requiredAcr }, 'missing_auth_time'],
  ['only basic acr', { ...recent, acr: 'urn:bookshop:staff:basic' }, 'step_up'],
  ['amr absent, agreed acr present', { ...recent, amr: undefined }, 'allow'],
]) {
  const result = decideForSensitiveAction(claims)
  assert.equal(result, expected)
  console.log('%s → %s', label, result)
}

// OP 对 prompt=none 的三种示例响应。真实 OP 还可能需要选择账号等其他交互。
function silentResponse({ authenticated, consented }) {
  if (!authenticated) return 'login_required'
  if (!consented) return 'consent_required'
  return 'code'
}

for (const [authenticated, consented, expected] of [
  [false, false, 'login_required'], [true, false, 'consent_required'], [true, true, 'code'],
]) {
  assert.equal(silentResponse({ authenticated, consented }), expected)
  console.log('prompt=none | session=%s | consent=%s → %s', authenticated, consented, expected)
}
