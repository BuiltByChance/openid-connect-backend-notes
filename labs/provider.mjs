import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { generateKeyPair, exportJWK } from 'jose';
import { Provider } from 'oidc-provider';

// 仅将登录和同意页换成固定测试交互。协议端点、授权码、PKCE 和令牌均由 oidc-provider 处理。
export async function makeProvider(issuer, registration, interactionKey, denyConsent) {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const signingKey = { ...await exportJWK(privateKey), kid: 'lab-rsa', use: 'sig', alg: 'RS256' };
  const op = new Provider(issuer, {
    clients: [registration],
    jwks: { keys: [signingKey] },
    cookies: {
      keys: [randomBytes(32).toString('hex')],
      short: { secure: false },
      long: { secure: false },
    },
    ttl: { Interaction: 300, Session: 300, Grant: 300, AccessToken: 300, IdToken: 300 },
    features: { devInteractions: { enabled: false } },
    interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
    findAccount: async (_ctx, id) => {
      if (id === 'learner-42') return { accountId: id, claims: async () => ({ sub: id }) };
    },
  });
  const endpoint = op.callback();
  return async (req, res) => {
    if (!req.url.startsWith('/interaction/')) return endpoint(req, res);
    if (req.headers['x-lab-interaction'] !== interactionKey) {
      return res.writeHead(403).end();
    }
    const { prompt, params, session } = await op.interactionDetails(req, res);
    if (prompt.name === 'login') {
      return op.interactionFinished(req, res, { login: { accountId: 'learner-42' } });
    }
    assert.equal(prompt.name, 'consent');
    if (denyConsent) return op.interactionFinished(req, res, { error: 'access_denied' });
    const grant = new op.Grant({ clientId: params.client_id, accountId: session.accountId });
    grant.addOIDCScope('openid');
    return op.interactionFinished(req, res, { consent: { grantId: await grant.save() } });
  };
}
