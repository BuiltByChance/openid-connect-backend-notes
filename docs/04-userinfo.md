# 04 · 从 UserInfo 到本地账户

订单服务已经知道用户登录成功。现在它需要显示昵称、识别下次登录的同一个账户，并判断该用户能否读订单。这三个决定需要不同的证据。

从仓库根目录运行下面的命令。脚本在回环地址的随机端口启动 HTTP 服务，使用真实的 Bearer 请求头，运行四组断言后自动关闭。授权阶段用内存中的几份授权结果代替，`verifiedIdentity` 表示前两章已经验证的 ID Token 声明。实际对接使用受信 Discovery 文档里的 `userinfo_endpoint` 和 HTTPS。[配套代码](../labs/userinfo.mjs) · [Core §5.3](https://openid.net/specs/openid-connect-core-1_0.html#UserInfo)

```sh
npm run lab:userinfo
```

## 根据需求请求字段

Claim 是关于主体的一项陈述，例如 `email_verified=true`。Scope 是请求的访问范围。`openid` 标识 OIDC 请求。`profile` 和 `email` 分别请求一组标准资料。在带 Access Token 的授权码流程里，可以在 UserInfo 读取这些资料。除必须返回的 `sub` 外，OP 可能因用户选择、数据缺失或披露策略省略字段。[Core §5.1](https://openid.net/specs/openid-connect-core-1_0.html#StandardClaims) · [Core §5.3.2](https://openid.net/specs/openid-connect-core-1_0.html#UserInfoResponse) · [Core §5.4](https://openid.net/specs/openid-connect-core-1_0.html#ScopeClaims)

| 实验中的请求 | 输出中可核对的字段 | 业务含义 |
| --- | --- | --- |
| `openid` | `sub` | 这个 OP 的最小披露策略只给出主体标识 |
| `openid profile email` | `sub,name,email,email_verified` | 该用户提供了显示名和已验证邮箱。应用要能处理其他用户缺少这些字段的情况 |
| `openid` 加下方 `claims` 参数 | `sub,preferred_username` | 在支持该可选参数的 OP 上，RP 可只请求页面真正需要的字段 |

授权请求中的 `claims` 取值是序列化后的 JSON。下例请求在 UserInfo 返回 `preferred_username`。`null` 表示按默认方式请求一个自愿披露的字段。发现元数据里的 `claims_parameter_supported` 指示 OP 对此参数的支持。对照实验的 `[scope]` 与 `[claims]` 两行，可看到按组请求和按字段请求的差别。[Core §5.5–5.5.1](https://openid.net/specs/openid-connect-core-1_0.html#ClaimsParameter)

```json
{"userinfo":{"preferred_username":null}}
```

## 先确认主体，再存资料

后端用本次授权得到的 Access Token 请求 UserInfo。以下是脚本中 `get('/userinfo', full)` 发出的请求形状，示意值已替换。

```http
GET /userinfo HTTP/1.1
Host: <本机地址与随机端口>
Authorization: Bearer <access_token>
```

收到 JSON 后，RP 必须先把 `userinfo.sub` 与本次已验证的 `id_token.sub` 作区分大小写的精确比较。相同才可使用返回的资料。实验先保存 `u-42`，再向同一个保存函数传入 `u-84` 的资料，断言后者被拒绝，数据库里的原资料仍属于 `u-42`。[Core §5.3.1–5.3.2](https://openid.net/specs/openid-connect-core-1_0.html#UserInfoRequest)

把 `(iss, sub)` 作为外部身份的复合唯一键，两个值都取自已验证的 ID Token。实验让第二个发行者也签发 `u-42`，两个用户还恰好登记了同一邮箱，最终得到 `2 accounts`。`email_verified` 为真只说明 OP 曾验证过邮箱控制权。邮箱、显示名、用户名都可以变化，同一人不同账号之间的关联应由应用单独确认。[Core §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability) · [Core §5.1](https://openid.net/specs/openid-connect-core-1_0.html#StandardClaims)

## 令牌应送到哪里

| 凭据 | 接收方和用途 | 追踪一个例子 |
| --- | --- | --- |
| ID Token | RP 验证身份并建立本地会话 | 本章 `saveProfile` 使用经过验证的 `sub`。实际签名校验见 [ID Token 实验](03-id-token.md) |
| Access Token | 预定资源服务器检查目标资源和权限，本例用不透明随机值查授权记录 | `[api]` 中发给 UserInfo 的令牌可读资料，传给订单 API 得到 `401` |
| Refresh Token | RP 在 Token Endpoint 请求新的 Access Token，后端负责保管 | 运行 `npm run lab:lifecycle`，在 `[refresh]` 行看到新 Access Token 生效 |

订单 API 独立检查资源和范围。缺少凭据时返回 `401` 并给出 Bearer challenge。用于其他资源的令牌返回 `401 invalid_token`。能用于订单 API 的有效令牌如果只有 `orders:summary`，访问要求 `orders:read` 的接口会得到 `403 insufficient_scope`。满足要求得到 `200`。这些是本例定义的业务 scope。应用还可结合本地订单归属作更细的授权。[RFC 6750 §2.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1) · [RFC 6750 §3.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-3.1) · [RFC 9700 §2.3](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.3)

## 合上笔记自测

1. 用户授权 `profile email` 后没有返回 `email`，登录是否一定失败？先按 ID Token 验证登录。若业务确实依赖邮箱，再单独补全。对照 `[scope]` 与 `userInfo()` 的字段披露逻辑。
2. UserInfo 返回 `sub=u-84`，登录凭据中的 `sub=u-42`，可否只保留对方的头像？整份 UserInfo 响应都应丢弃。对照 `saveProfile` 的写入顺序。
3. 拿到 `email_verified=true` 可以读订单吗？检查订单 API 的 Access Token 和业务授权。对照 `[api]` 的 `403` 与 `200` 两个结果。
