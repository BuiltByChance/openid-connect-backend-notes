# OpenID Connect 后端复习笔记

**一次“使用公司账号登录”何时才算成功？** 浏览器把授权码带回应用时，后端只拿到了兑换凭证。等它用这次登录保存的参数换码，验证 ID Token 的签发方、接收方、签名和 `nonce`，才能把 `(iss, sub)` 映射到本地账户。用户能否读取一笔订单，则要在资源服务器上另做授权判断。这七章沿着这两个决定展开。[OpenID Connect Core §3.1](https://openid.net/specs/openid-connect-core-1_0.html#CodeFlowAuth) · [RFC 9700 §2.3](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.3)

## 先跑通一次登录

准备 **Node.js 24 和 npm**，在仓库根目录执行。首次安装依赖需要联网。实验使用临时密钥、测试用户和本机回环端口，无需申请客户端凭据或启动容器。

```sh
npm ci
npm run lab:code
```

看到 `登录完成  JWKS 验签  sub=learner-42`，表示 RP 已经从实际的本机 OP 换得令牌，读取其公钥并验证了身份结果。接着试一次用户拒绝授权的情况，最后一行应为 `用户拒绝  access_denied，换码请求 0 次`。

```sh
npm run lab:code -- --deny
```

**运行整套实验**用 `npm test`。它按章节执行七个实验入口，其中授权码实验分别运行成功和拒绝两个分支。每个例子都有断言，任意一处结果与预期不同都会使进程以非零状态退出。文中的 HTTP 报文会用占位符省略秘密值。

## 按问题复习

| 章 | 要能独立回答的问题 | 运行命令 | 观察结果 |
| --- | --- | --- | --- |
| [01 · 角色、注册与 Discovery](docs/01-discovery.md) | 配好 issuer 后如何找到端点？哪里能看出请求采用哪种流程？ | `npm run lab:discovery` | 带租户路径的发现地址，issuer 不匹配时拒绝，八组请求参数分类 |
| [02 · 授权码与 PKCE](docs/02-code-flow.md) | 谁保存 `state`、`nonce`、verifier？收到授权码后谁来换令牌？ | `npm run lab:code` | 浏览器跟随重定向，后端换码一次并用 JWKS 验签 |
| [03 · ID Token 与身份键](docs/03-id-token.md) | 签名正确的令牌为何还会被拒绝？旧缓存如何处理新密钥？ | `npm run lab:id-token` | 比较受众、登录事务、时间边界、账户映射和轮换前后的验证结果 |
| [04 · UserInfo 与资料披露](docs/04-userinfo.md) | 登录后能取得哪些信息？如何避免把资料写进错误的账户？ | `npm run lab:userinfo` | 实际发送 Bearer 请求，核对 `sub`，观察资料访问和订单权限 |
| [05 · 刷新、会话与注销](docs/05-lifecycle.md) | Access Token 到期时谁仍在线？退出网站后谁还能刷新？ | `npm run lab:lifecycle` | 推进时钟，检查刷新轮换、本地退出、OP 注销及撤销后的状态 |
| [06 · 重新认证与敏感操作](docs/06-reauth.md) | 用户半小时前认证、令牌一秒前签发，可以改收款账户吗？ | `npm run lab:reauth` | 对照 `auth_time` 与 `iat`，核对 `acr`，预测静默登录的三个结果 |
| [07 · 业务 API 验收 Access Token](docs/07-resource-api.md) | API 应接受哪种令牌？内省返回有效后还要检查什么？ | `npm run lab:api` | 验证 JWT Access Token，对不透明令牌做内省，区分 200、401 与 403 |

**第一遍**跟着第 1、2 章把协议走通，在纸上画出浏览器、RP 和 OP，标出每次请求的发起方。**第二遍**先预测第 3–7 章表格里的结果，再用命令核对。之后遇到认证或授权故障，可直接从下面的现象回到相应实验。

## 从现象定位到哪一跳

| 现象 | 先检查什么 | 可重复的对照实验 |
| --- | --- | --- |
| 配置了正确域名，发现仍失败 | 核对完整 issuer，包括租户路径和尾部斜杠 | 第 1 章 `issuer mismatch` |
| 回调里有 `error=access_denied` | 先关联当前事务，再结束登录，观察是否发生换码 | 第 2 章 `--deny` |
| 登录昨天正常，今天报未知 `kid` | 从这个 issuer 的受信 JWKS 更新公钥，再检查签名 | 第 3 章 `PASS rotation` |
| UserInfo 返回 200，却不能更新昵称 | 核对 UserInfo 与已验证 ID Token 的 `sub` | 第 4 章的两个不同主体样本 |
| 退出网站后再次访问，OP 直接认出了用户 | 区分 RP 会话、OP 会话和后台授权的生命周期 | 第 5 章 `[local logout]`、`[OP logout]` |
| 刚签发的令牌未通过敏感操作检查 | 核对 `auth_time` 与所需 `acr` | 第 6 章的 1,800 秒样本 |
| API 返回 401 或 403 | 区分无效令牌、权限不足和内省服务认证失败 | 第 7 章两组 `PASS introspection` / `PASS service identity` |

## 规范与实验边界

笔记沿用 OpenID Foundation 发布的 Core 1.0、Discovery 1.0 的 Errata Set 2，并结合 OAuth 安全最佳实践选取后端登录流程。每章在具体结论旁给出规范章节；`MUST` 表示规范要求，`SHOULD` 表示建议。表中采用的五分钟窗口、测试账户和业务 scope 均属于实验配置。[OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) · [OIDC Discovery](https://openid.net/specs/openid-connect-discovery-1_0.html) · [OAuth Security BCP / RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html)

第 2 章用 `openid-client` 和 `oidc-provider` 通过真实 HTTP 传输，测试驱动代替用户点击登录与同意。第 4 章的 UserInfo 同样使用本机 HTTP。其余实验用进程内样本和受控时钟复现边界情况。`.test` 域名只用于示例；部署时为 OP、RP 回调和资源端点配置 HTTPS，并使用所选 OP 的注册数据。[openid-client](https://github.com/panva/openid-client) · [oidc-provider](https://github.com/panva/node-oidc-provider) · [jose](https://github.com/panva/jose)
