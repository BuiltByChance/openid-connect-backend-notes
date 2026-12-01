# 授权码登录：从浏览器重定向到后端换码

假设你负责公司报销系统的后端。员工通过公司身份平台登录，应用需要知道当前员工是谁。身份平台是 OpenID Provider（OP），报销系统是 Relying Party（RP）。在授权码流程中，浏览器把授权码带回报销系统，报销系统通过单独的后端请求取得令牌。只有通过 ID Token 验证，应用才能使用其中的用户标识。[OIDC Core §3.1](https://openid.net/specs/openid-connect-core-1_0.html#CodeFlowAuth)

## 实验 1 · 跟随一次成功登录

在仓库根目录安装依赖后执行：

```sh
npm run lab:code
```

实验在两个本机地址的随机端口启动服务。RP 在 `127.0.0.1` 运行 `openid-client`，OP 在 `localhost` 运行 `oidc-provider`。浏览器模拟器按主机保存 Cookie。成功回调时，实验断言 OP 的会话 Cookie 仍保存在 OP 名下，发给 RP 的请求只携带本次登录的事务 Cookie。实验自动选择测试用户并同意登录，授权、换码和获取公钥都通过真实 HTTP 调用。完成后两个服务退出。OP 输出的内存存储提示符合本次单进程实验的设置。[RP 和浏览器](../labs/code-flow.mjs) · [本地 OP](../labs/provider.mjs)

```text
发现文档  issuer 匹配，OP 支持 S256
授权请求  response_type=code  scope=openid  state + nonce + S256
浏览器回调  code + state + iss
后端换码  POST  client_secret_basic  code_verifier  redirect_uri 匹配
登录完成  JWKS 验签  sub=learner-42
```

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant R as 报销系统 RP
    participant O as 身份平台 OP
    B->>R: GET /login
    R->>R: 保存 state、nonce 和 verifier
    R-->>B: 302 到 authorization_endpoint，设置事务 Cookie
    B->>O: 请求 code，携带 challenge、state、nonce
    O->>O: 用户登录并同意
    O-->>B: 302 到预注册的 redirect_uri
    B->>R: GET /callback，携带 code、state、iss 和 Cookie
    R->>O: POST token_endpoint，提交 code、verifier 和客户端凭据
    O-->>R: ID Token 和 Access Token
    R->>O: 从 jwks_uri 读取公钥
    R->>R: 验签并校验声明
    R-->>B: 返回测试用户标识 learner-42
```

### 浏览器带什么，后端留什么

| 参数 | 在本次登录中如何使用 | 运行实验时看哪里 |
| --- | --- | --- |
| `scope=openid`、`response_type=code` | RP 请求 OIDC 认证，指定浏览器回传授权码 | 第二行的授权请求 |
| `client_id`、`redirect_uri` | OP 按预注册的客户端和完整回调地址返回授权结果。RP 换码时提交同一地址 | `makeProvider` 的注册参数、`/login` 的构造参数和第四行 |
| `state` | RP 为本次登录生成随机值，连同浏览器事务保存在后端。OP 在成功或错误回调中原样带回，RP 交给库比对 | 第二、三行；回调中的 `expectedState` |
| `nonce` | RP 将随机值发给 OP，同时在事务中保存副本。OP 将它写进 ID Token，RP 校验令牌时与原值比对 | 第二行；换码调用中的 `expectedNonce` |
| `code_challenge`、`code_verifier` | RP 只把 challenge 送上前通道，保留 verifier。OP 从换码请求取到 verifier，按 S256 重新计算并比对 | 第二行和第四行；授权 URL 上断言没有 verifier |
| `iss` | 本地 OP 实现 RFC 9207，在回调参数中标明签发方。RP 将它与本次事务选定的 OP 对照 | 第三行；浏览器驱动也断言了其值 |

授权码流程中的 `nonce` 是可选参数，一旦发送就必须校验。本例对所有登录同时使用 `state`、`nonce` 和 S256，分别展示它们在哪一步被消费。RFC 9700 要求公开客户端使用 PKCE，也建议机密客户端使用。[OIDC Core §3.1.2.1](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest) · [Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) · [RFC 9700 §2.1.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1) · [RFC 9207 §2](https://www.rfc-editor.org/rfc/rfc9207.html#section-2)

回调里，RP 根据短期 `HttpOnly` Cookie 找回登录事务，取出后立即删除，并检查五分钟的有效期。同一次事务只能消费一次。实验进程退出时会释放用户中途离开所留下的记录。生产系统可给共享事务存储设置到期回收，并用原子操作取走一次性事务。换码成功后，实验从已验证的 ID Token 读取 `sub`。实务中可用 `(iss, sub)` 查找应用账号，再创建应用自己的登录会话。[Core §3.1.2.7](https://openid.net/specs/openid-connect-core-1_0.html#AuthResponseValidation) · [Core §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)

### 令牌端点如何识别报销系统

实验将 RP 注册为能够保守凭据的机密客户端。每次运行即时生成客户端密钥，通过 `client_secret_basic` 在换码请求的 HTTP Authorization 头中发送。表单则包含 `grant_type=authorization_code`、`code`、`redirect_uri`、`code_verifier`。前三个参数描述这次兑换，verifier 将兑换者与发起授权请求的一方绑定。第四行输出来自对实际请求头和表单的断言。[RFC 6749 §2.3.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-2.3.1) · [§4.1.3](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.3) · [RFC 7636 §4.6](https://www.rfc-editor.org/rfc/rfc7636.html#section-4.6)

本例约定 ID Token 签名算法为 RS256，并通过 `enableNonRepudiationChecks` 显式启用签名校验。最后一行出现时，RP 已用发现文档中的 JWKS 验签，并校验 `iss`、`aud`、时效及本次登录的 `nonce`。本地实验为随机回环端口单独放行 HTTP。接入真实 OP 时使用 HTTPS、验证服务端证书，并给生产环境事务 Cookie 设置 `Secure`。[Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) · [openid-client 验签接口](https://github.com/panva/openid-client/blob/v6.9.1/docs/functions/enableNonRepudiationChecks.md)

## 实验 2 · 计算一次 S256

拿 RFC 7636 附录 B 公布的 verifier 验算，先对 ASCII 字节做 SHA-256，再把摘要做无填充 Base64URL 编码。[RFC 7636 附录 B](https://www.rfc-editor.org/rfc/rfc7636.html#appendix-B)

```sh
node --input-type=module -e "import { calculatePKCECodeChallenge } from 'openid-client'; console.log(await calculatePKCECodeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'))"
```

预期输出 `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`。固定值用于对照标准向量。实验 1 中的 RP 每次调用 `randomPKCECodeVerifier()` 生成新的 verifier。

## 实验 3 · 用户拒绝时停在哪一步

先预测日志中哪一行会消失，再运行：

```sh
npm run lab:code -- --deny
```

本次测试用户在同意页选择拒绝。OP 将 `error=access_denied`、原 `state` 和本例的 `iss` 发回回调地址。RP 仍需校验这份回调属于当前事务，随后结束登录。最后两行如下。[OIDC Core §3.1.2.6](https://openid.net/specs/openid-connect-core-1_0.html#AuthError) · [RFC 6749 §4.1.2.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.1.2.1)

```text
浏览器回调  error + state + iss
用户拒绝  access_denied，换码请求 0 次
```

## 闭卷复习

1. 收到授权码时，报销系统已经知道用户是谁了吗？沿实验 1 的最后三行指出可以读取用户标识的时刻。
2. 只看浏览器的回调查询串，你能找到 `state`、`nonce`、`code_verifier` 中的哪一个？在表格中找出其余两个值的校验位置。
3. 事务过期时能否继续登录？读 `relyingParty` 中 `tx.expires` 分支，定位返回 400 的位置，再判断此时有无换码请求。
