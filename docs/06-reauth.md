# 06 · 改收款账户前，要不要让用户重新认证？

用户打开了设置页，后端收到一份刚签发的 ID Token。要修改收款账户，业务要求用户在最近五分钟内主动认证，并达到双方约定的认证级别。先预测一个结果：三十分钟前输入过密码、刚通过单点登录取得新 Token 的用户，能直接提交吗？

在仓库根目录运行实验。输入是**假定已通过签名及协议校验**的声明，专门用于测试后端的业务判断。时钟固定，因此可以反复观察 300 秒的边界。真实的签名和事务校验在第 2、3 章。[实验源码](../labs/reauth.mjs) · [ID Token 验证实验](03-id-token.md)

```sh
npm run lab:reauth
```

## 认证发生在什么时候？

在新的授权请求中发送 `max_age=300`。如果距离上次主动认证超过这个时间，OP 必须尝试重新认证。使用 `max_age` 时，返回的 ID Token 必须含 `auth_time`，RP 应据此判断。`iat` 是这份令牌的签发时间，`exp` 是这份令牌的到期时间。刷新令牌和更新认证时间是两件不同的操作。[Core §3.1.2.1](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest) · [Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation) · [Core §12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse)

| `iat` 距现在 | `auth_time` 距现在 | 实验输出 | 后端动作 |
| --- | --- | --- | --- |
| 1 秒 | 180 秒 | `allow` | 认证级别也满足，本次操作可继续 |
| 1 秒 | 1,800 秒 | `reauthenticate` | 暂停敏感操作，引导用户进行交互式认证 |
| 1 秒 | 恰好 300 秒 | `allow` | 本例接受包含端点的五分钟窗口，时钟容差为零 |
| 1 秒 | 缺失 | `missing_auth_time` | 无法满足带 `max_age` 的请求，停止使用该结果 |

## 认证达到了什么要求？

`acr` 表示认证满足的上下文类别，具体含义由参与方约定。`amr` 描述执行过的方法，例如 `pwd` 和 `otp`。请求里的 `acr_values` 可按偏好排列，本身属于自愿声明请求；业务若依赖特定级别，还需检查 OP **实际返回**的 `acr`。实验把 `urn:bookshop:staff:strong` 作为书店与该 OP 的本地约定，这个字符串仅在约定范围内有意义。[Core §2](https://openid.net/specs/openid-connect-core-1_0.html#IDToken) · [Core §5.5.1.1](https://openid.net/specs/openid-connect-core-1_0.html#acrSemantics) · [RFC 8176 §2–3](https://www.rfc-editor.org/rfc/rfc8176.html#section-3)

**观察**　同一份方法列表仍在，只把 `acr` 换为 `basic` 对应的 URI，输出变为 `step_up`。恢复约定的 `acr` 并省略可选的 `amr`，在这份业务策略下仍得到 `allow`。实际完成重新认证后，后端应对新返回的结果重复相同检查。

## 已有 OP 会话时，能静默登录吗？

`prompt=none` 要求 OP 在无交互条件下处理请求。用户需登录或同意时，OP 会在授权响应中返回错误。RP 核对这次回调的事务，再决定是否发起一次允许用户交互的新请求。反复重试同一个静默请求无法补齐同意记录。[Core §3.1.2.1、§3.1.2.6](https://openid.net/specs/openid-connect-core-1_0.html#AuthError)

最后三行用函数和固定输入演示 OP 的决策；这里列出的是常见响应，具体错误还可能是 `interaction_required` 等。可以单独运行第 2 章的 `npm run lab:code -- --deny`，观察真实 HTTP 错误回调和零次换码。

```text
prompt=none | session=false | consent=false → login_required
prompt=none | session=true | consent=false → consent_required
prompt=none | session=true | consent=true → code
```

## 合上笔记自测

1. 一份尚有一小时才过期的 ID Token 能证明用户在最近五分钟输入过凭据吗？
2. 如果 ID Token 中有 `amr=["pwd","otp"]` 但缺少双方约定的 `acr`，本例会如何处理？
3. 用户尚未同意，产品又要求静默登录成功。后端能靠哪些参数解决？

<details><summary>核对答案</summary>

1. 检查有可信来源的 `auth_time`。`exp` 只描述 Token 自身的有效期。
2. 返回 `step_up`。这项操作的策略检查约定的 `acr`，两种方法的出现无法代替该约定。
3. 需要用户交互时，OP 会返回错误。RP 可以暂停流程或引导用户进入允许交互的授权请求。

</details>
