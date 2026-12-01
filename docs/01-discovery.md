# 01 · 后端如何认出提供方，提供方如何认出后端？

假设书店要接入统一登录。用户在身份提供方完成认证，书店后端根据验证过的身份结果建立自己的会话，订单 API 则单独判断一次业务请求有没有权限。接入前先准备两份资料：从可信配置取得身份提供方的 issuer，向提供方注册书店这个客户端。[Core §1.2–1.3](https://openid.net/specs/openid-connect-core-1_0.html#Terminology) · [OAuth 2.0 §1.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-1.1)

## 先做一次发现

从仓库根目录运行下列命令。[实验源码](../labs/discovery.mjs)

```sh
npm run lab:discovery
```

本章给 `openid-client` 提供固定的 HTTPS 元数据响应，SDK 会自行构造发现请求、解析响应、检查 issuer，再生成授权 URL。域名使用保留的 `.test`，运行时无需 DNS。下一章会把固定响应替换成实际监听本机端口的 OP。[授权码端到端实验](02-code-flow.md)

| 角色 | 书店里的实例 | 可观察的协议行为 |
| --- | --- | --- |
| End-User（最终用户）与浏览器 | 顾客、跟随重定向的用户代理 | 第 2 章可看到用户代理去 OP 再回到注册的回调地址 |
| OP（OpenID Provider） | 登录服务 | 发布 `issuer`、端点和公钥位置，认证用户并签发 ID Token |
| RP（Relying Party，也就是这里的 OAuth Client） | 书店后端 | 持有 `client_id` 和注册信息，发起授权请求，换码并校验 ID Token |
| RS（资源服务器） | UserInfo 或订单 API | 接收 Access Token，判断调用方能读取哪些数据；可在第 4、7 章观察 |

### 1. 从 issuer 到端点

预期第一行是 `Discovery GET /tenants/bookshop/.well-known/openid-configuration`。给定 `https://login.example.test/tenants/bookshop`，OIDC Discovery 把 `/.well-known/openid-configuration` 接在租户路径后面。发现文档里的 `issuer` 要与预期标识逐字一致。代码把返回的租户改为 `bookshop/other`，可以看到 `issuer mismatch → rejected`。以部署配置中信任的 issuer 为起点；若接入多个租户，给每个租户保留独立的 issuer、客户端注册和登录事务。[Discovery §4.1、§4.3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfig)

输出 `OP endpoints` 中的四个路径各有用途。浏览器访问 `authorization_endpoint` 发起认证，后端访问 `token_endpoint` 换码，从 `jwks_uri` 取验签公钥，按需带 Access Token 访问 `userinfo_endpoint`。实际部署从元数据取完整 URL；这些端点可分布在不同主机。还可用能力字段确认双方支持的签名算法、响应类型和 S256。[Discovery §3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderMetadata) · [RFC 9700 §2.1.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)

### 2. 从客户端注册到授权请求

示例预先注册 `bookshop-backend`，回调是 `https://bookshop.example.test/auth/callback`，换码认证方式是 `client_secret_basic`。脚本检查实际授权 URL 里包含 `client_id` 和完整回调地址，也检查密钥只保留在后端。对照实验把回调末尾加一个 `/`，这两个字符串无法匹配。本例是能保存凭据的机密 Web 客户端。公共客户端（如安装在用户设备上的应用）无法靠内置共享密钥证明自身身份。静态预配置和动态注册都能建立客户端记录，本例选择前者。[Registration §2](https://openid.net/specs/openid-connect-registration-1_0.html#ClientMetadata) · [RFC 6749 §2](https://www.rfc-editor.org/rfc/rfc6749.html#section-2) · [RFC 9700 §2.1](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1)

### 3. 从请求参数识别流程

先在 `scope` 中找独立的 `openid` 值，随后看 `response_type`。只请求 `orders.read` 的 OAuth 授权码请求，表达的是对订单资源的授权。加入 `openid` 后，客户端会按 OIDC 约定取得并校验登录结果。实验最后八行输入覆盖下表中的组合，`unsupported` 表示该组合未定义为 OIDC Core 的登录流程。[Core §3](https://openid.net/specs/openid-connect-core-1_0.html#Authentication)

| OIDC 流程 | `response_type` | 浏览器带回的成功结果（省略 `state` 等参数） |
| --- | --- | --- |
| Authorization Code | `code` | 授权码。后端换取 ID Token 和 Access Token |
| Implicit | `id_token` 或 `id_token token` | ID Token，后一种还带 Access Token |
| Hybrid | `code id_token`、`code token`、`code id_token token` | 授权码，加上参数中指定的令牌 |
| 仅 OAuth 的输入示例 | `token` | 单独的 `token` 没有对应的 OIDC 登录流程 |

新建书店后端采用 `code` + PKCE S256，使令牌通过后端换码响应交付。阅读旧接入时，尤其要识别**直接经浏览器传回 Access Token** 的组合。RFC 9700 建议避免这一类响应，并明确举出 `code id_token` 作为另一种在令牌端点签发 Access Token 的选择。[RFC 9700 §2.1.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.2)

## 合上笔记自测

1. 两个租户共用登录域名，但路径不同。哪项比较能发现接错租户？
2. 哪两个配置值分别让 OP 认出书店、让书店认出 OP？
3. `scope=orders.read&response_type=code` 能给书店一个可验证的 OIDC 登录结果吗？

<details><summary>核对答案</summary>

1. 将发现文档的 `issuer` 与预先信任的完整 issuer 比较，之后对 ID Token 的 `iss` 再做相同绑定。
2. `client_id` 标识在该 OP 注册的书店客户端。`issuer` 标识书店信任的 OP；后端可按注册约定另行证明持有客户端凭据。
3. 这里请求的是订单访问授权。书店发起 OIDC 登录时要在 `scope` 中包含 `openid`。

</details>
