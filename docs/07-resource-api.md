# 07 · 业务 API 怎样验收 Access Token

用户通过 `ledger-web` 登录后，客户端带着 Bearer Access Token 调用 `GET /ledger`。现在作决定的是资源服务器（RS），它要验证授权服务器（AS）是否给**这个 API** 授予了**这项操作**。本例给账本 API 分配资源标识 `https://api.example.test/ledger`，读取操作要求 `ledger:read`。[RFC 6750 §2.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-2.1) · [RFC 9068 §4](https://www.rfc-editor.org/rfc/rfc9068.html#section-4)

在仓库根目录安装依赖后运行以下命令。可以先猜猜，如果一份签名正确的令牌把 `aud` 写成前端的 `client_id=ledger-web`，账本 API 会返回什么？[配套代码](../labs/resource-api.mjs)

```sh
npm run lab:api
```

实验执行两种事先配置好的接入方式。第一种现场生成密钥、签发并验证真实 JWT。第二种构造 HTTP `Request` 和 `Response`，由内存函数扮演固定的内省端点。账本处理函数返回状态码和错误名，便于直接断言。实验全程在本机进程中运行。

## 由 API 在本地验证 JWT

AS 与账本 API 约定采用 RFC 9068，签名算法为 RS256。API 从受信任配置取得 AS 公钥，下表每次只改一个条件，再调用同一个读取函数。实际接入可通过该 AS 的元数据与 JWKS 分发密钥。[RFC 9068 §2](https://www.rfc-editor.org/rfc/rfc9068.html#section-2) · [RFC 9068 §4](https://www.rfc-editor.org/rfc/rfc9068.html#section-4)

| 核验的问题 | 脚本中的输入 | 账本结果 |
| --- | --- | --- |
| 是否采用约定的 Access Token 类型？ | `typ=at+jwt` 和 `typ=application/at+jwt` 均有效。对照样本只改为通用的 `JWT` | 前两种 200，后一种 401 |
| 来源及接收方是否正确？ | 分别用另一把密钥签发、给 `iss` 添加末尾斜杠、把 `aud` 换为客户端 ID | 三个样本各自得到 401 |
| 能否在当前时刻使用？ | 固定时钟，设置 `exp=now`，容差为 0 | 401，已到过期边界 |
| 是否满足令牌格式契约？ | RFC 9068 必需声明有 `iss`、`exp`、`aud`、`sub`、`client_id`、`iat`、`jti`。样本移除 `jti` | 401 |
| 是否允许当前操作？ | 有效令牌只含 `ledger:read-all`。API 将空格分隔的 scope 拆为独立值，再查找 `ledger:read` | 403。权限名必须完整匹配 |

第一、二行 `PASS` 对应这张表。即使 ID Token 和 Access Token 由同一个 OP 签发，业务 API 也要按自己的令牌类型、受众及权限契约验收。这里的 `client_id` 说明哪个客户端取得授权，`aud` 才指向预期资源。[RFC 9068 §2.2](https://www.rfc-editor.org/rfc/rfc9068.html#section-2.2) · [RFC 9068 §5](https://www.rfc-editor.org/rfc/rfc9068.html#section-5)

## 由 API 向授权服务器查询不透明令牌

不透明令牌只是一个句柄。实验中的账本 API 向预配置的内省端点提交表单，正文的 `token` 是客户交来的句柄，Authorization 头带账本服务自己的内省凭据。这个服务凭据由实验临时生成。实际通信使用 HTTPS 并验证服务端证书，凭据及内省端点由 API 与 AS 事先约定。[RFC 7662 §2.1](https://www.rfc-editor.org/rfc/rfc7662.html#section-2.1) · [RFC 7662 §4](https://www.rfc-editor.org/rfc/rfc7662.html#section-4)

```http
POST /introspect HTTP/1.1
Host: auth.example.test
Authorization: Bearer <账本服务的内省凭据>
Content-Type: application/x-www-form-urlencoded

token=<调用者交来的句柄>&token_type_hint=access_token
```

协议要求内省响应包含布尔值 `active`。此实验的 AS 仅对授权给账本 API 的 Access Token 提供有效记录，双方进一步约定有效记录必须带有 `aud` 和 `exp`。资源服务器逐项核对，再按当前操作检查 `scope`。`token_type_hint` 只帮助 AS 查找记录，实际接受哪些令牌由端点与资源服务器的契约决定。[RFC 7662 §2.1–2.2](https://www.rfc-editor.org/rfc/rfc7662.html#section-2.1)

| 第三、四行 `PASS` 的样本 | 内省端点 | 账本 API 如何处理 |
| --- | --- | --- |
| 有效句柄，受众匹配，尚未到期，含读取权限 | 200，`active=true` 并带约定的字段 | 200 |
| 查不到句柄 | 200，`{"active":false}` | 401，`invalid_token` |
| 内省返回 `active=true`，但给出的受众或过期时刻与有效记录契约不符 | 200，测试替身返回有意构造的不一致记录 | 401，`invalid_token` |
| 有效句柄只授予汇总权限 | 200，`scope=ledger:summary` | 403，`insufficient_scope` |
| 账本服务自己的内省凭据错误 | 401，内省调用失败 | 拒绝放行，向调用栈报告上游错误 |

## 复习时先定位错误发生在哪一跳

1. **账本接口返回 401。** 实验的错误名是 `invalid_token`。先定位类型、签名、issuer、资源受众、有效期或内省状态。开头那份令牌在资源受众这一步失败。
2. **账本接口返回 403。** 实验的错误名是 `insufficient_scope`。凭据已验证，可以比较实际授予的 scope 与路由要求。真正的 HTTP Bearer 接口按 RFC 6750 返回相应的 `WWW-Authenticate` 质询。[RFC 6750 §3–3.1](https://www.rfc-editor.org/rfc/rfc6750.html#section-3)
3. **内省端点返回 401。** 先查账本服务自己的认证信息。实验中原本可返回 200 的用户句柄保持相同，只改服务凭据即可重现此错误。[RFC 7662 §2.3](https://www.rfc-editor.org/rfc/rfc7662.html#section-2.3)
