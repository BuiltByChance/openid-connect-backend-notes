# 05 · 令牌过期、刷新与退出登录

用户上午登录网站，半分钟后 API 的 Access Token 过期。此时能否继续浏览网页、后台能否刷新令牌、重新访问 OP 是否还要输入密码，分别取决于 RP 会话、授权记录、OP 会话。

在仓库根目录安装依赖后运行以下命令。脚本用内存保存三份状态，用逻辑时钟推进 30 秒，直接调用函数模拟 Token Endpoint 和注销端点。签名的 ID Token、刷新表单、注销 URL 和一次性 `state` 都在进程内生成。脚本不需要浏览器或远端账号。[配套代码](../labs/lifecycle.mjs)

```sh
npm run lab:lifecycle
```

## 用户离线时，谁还能取资料

Web 后端需要在用户离开后继续获取 UserInfo 时，可以在授权请求里加入 `scope=openid offline_access`。OP 需要取得离线访问的同意，授权方式还须返回授权码。通常应带 `prompt=consent`，除非已有允许处理这种离线请求的其他条件。该参数要求展示同意交互，实际同意来自用户选择或符合条件的既有依据。Refresh Token 是否签发由 OP 决定，其他场景也可能收到 Refresh Token。[Core §11](https://openid.net/specs/openid-connect-core-1_0.html#OfflineAccess)

**动手观察**　`[offline]` 的四个断言分别给出仅请求 `openid`、不返回授权码、用户未同意、用户同意且返回授权码时的结果。本实验的 OP 只支持单一的授权码流程，且始终要求用户明确同意。最后一种情况输出 `eligible`，实验选择签发 Refresh Token。

## 让时钟走到第 30 秒

| 时刻与操作 | 观察 | 谁负责这次决定 |
| --- | --- | --- |
| 第 0 秒，完成登录 | 第一个 Access Token 有效，RP、OP 两个会话都存在 | 资源服务器、RP、OP 各自保存状态 |
| 第 30 秒，刚好达到 `expires_in=30` | `[clock]` 显示 Access Token 过期，两个会话都有效 | 资源检查自己的令牌有效期 |
| 第 30 秒，向 Token Endpoint 刷新 | `[refresh]` 显示新 Access Token 生效，Refresh Token 轮换，没有新 ID Token | OP 校验客户端和已有授权，RP 接收新凭据 |
| 检查第 600 秒的边界值 | `[expiry]` 显示当前 Refresh Token 也达到本实验的有效期限 | OP 制定 Refresh Token 生命周期 |

RP 用本地会话标识处理网站请求，本例在服务端会话表中查找浏览器标识。需要调用 API 时，后端才检查 Access Token 的生命期。`expires_in` 的单位是秒，应用可根据收到响应的时间估算刷新时机，最终由资源服务器决定是否接受令牌。[RFC 6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.1) · [RFC 6749 §7](https://www.rfc-editor.org/rfc/rfc6749.html#section-7)

刷新时向 Token Endpoint 发送表单。机密客户端使用注册时约定的认证方式。授权服务器校验 Refresh Token，并确认它属于当前客户端。`refresh(form, authenticatedClientId)` 接收前一步已认证的客户端标识，另一客户端会得到 `invalid_grant`。表单中的可选 `scope` 可以请求原授权的子集。本实验对额外申请的 `admin` 返回 `invalid_scope`。[Core §12.1](https://openid.net/specs/openid-connect-core-1_0.html#RefreshingAccessToken) · [RFC 6749 §6](https://www.rfc-editor.org/rfc/rfc6749.html#section-6)

```http
POST /token HTTP/1.1
Host: issuer.example
Authorization: Basic <已注册机密客户端的凭据>
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&refresh_token=<当前的刷新令牌>&scope=openid
```

**跟着一次范围收窄。** 测试用户最初同意 `openid email offline_access`。上面的刷新只请求 `openid`，响应的 `scope` 为 `openid`。模拟资源服务器允许该 Access Token 访问基本身份资料，拒绝读取需要 `email` 的字段。轮换后的 Refresh Token 继承原 Refresh Token 的授权范围。下一次使用它刷新时省略 `scope`，本例按原授权签发 Access Token，又能读取邮箱。运行后可以核对这一行。[RFC 6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.1) · [RFC 6749 §6](https://www.rfc-editor.org/rfc/rfc6749.html#section-6)

```text
[refresh scope] openid only -> email unavailable | omit scope on next refresh -> email available
```

**怎样更新后端记录？** 成功响应可能没有 `id_token`。若返回新的 Refresh Token，必须用新值替换旧值。若未返回新值，保留当前有效的 Refresh Token。实验先轮换并立即停用旧值，再切换 OP 策略，生成一份没有新 Refresh Token 的响应。观察 `[refresh options]`，后端保留的刷新令牌仍然有效。多实例后端可对同一授权串行刷新并原子保存新令牌，避免两个请求交错写回。RFC 9700 对公共客户端要求采用发送方约束或可检测重用的轮换机制，本章练习机密客户端消费轮换响应的分支。[Core §12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) · [RFC 6749 §6](https://www.rfc-editor.org/rfc/rfc6749.html#section-6) · [RFC 9700 §4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)

**如果刷新响应带了 ID Token。** RP 照常验签和校验声明，还要核对 `iss`、`sub`、`aud` 与最初认证时的值一致。`iat` 表示新令牌签发时刻，若含 `auth_time`，它必须表示最初认证的时刻。即使原 ID Token 含有 `nonce`，规范也建议新 ID Token 省略这个字段（SHOULD NOT）。如果出现，其值必须与原值一致。使用引入 `azp` 的扩展时，还需核对扩展规定的规则。实验的 `[refresh identity]` 行对应一份晚 30 秒签发的 RS256 令牌，`auth_time` 仍为第 0 秒。代码也分别拒绝了主体变更、认证时间被改成刷新时刻、`nonce` 不一致的已签名样本。[Core §12.2](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) · [Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)

## 用户点击“退出”以后

1. **结束 RP 会话。** RP 销毁本地会话。这一步执行完，实验的 `[local logout]` 显示 `RP session closed | OP session active`。此时尝试重新登录，OP 仍可能根据已有会话完成单点登录。
2. **请求 OP 结束会话。** 支持 RP-Initiated Logout 的 OP 在元数据中提供 `end_session_endpoint`。RP 将浏览器引导到这个地址。实验附带先前签发的 `id_token_hint` 以帮助 OP 关联会话，还附带 `post_logout_redirect_uri` 和单独生成的 `state`。携带 `id_token_hint` 是规范建议，OP 可根据实际情况要求用户确认。[RP-Initiated Logout §2](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RPLogout)
3. **核对注销回调。** OP 只重定向到与预注册值精确匹配的返回 URI，本例对尾部多一个 `/` 的 URI 拒绝回跳。完成 OP 注销后，OP 原样回传请求里的 `state`。RP 使用绑定当前浏览器的独立注销事务核对并一次性消费它，所以 RP 已关闭登录会话后仍能处理回调。第二次提交同一回调在断言中被拒绝。[RP-Initiated Logout §3](https://openid.net/specs/openid-connect-rpinitiated-1_0.html#RedirectionAfterLogout)
4. **处理后台授权。** `[OP logout]` 显示 OP 会话已经关闭，而本例的离线授权仍有效。若产品还需要“断开连接”，可由后端调用授权服务器提供的撤销端点。撤销对相关令牌的影响取决于服务端策略。本实验最后直接设置授权已撤销来模拟撤销成功后的状态，同一授权的 Access Token 停用，再刷新得到 `invalid_grant`，应重新取得授权。[RFC 7009 §2](https://www.rfc-editor.org/rfc/rfc7009.html#section-2) · [RFC 6749 §5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2)

## 合上笔记自测

| 问题 | 用哪个观察验证答案 |
| --- | --- |
| API 的令牌到期，网页用户会自动掉线吗？ | `[clock]` 同时打印过期令牌和两个仍然活动的会话 |
| 每次刷新都要用新 ID Token 重建登录吗？ | `[refresh]` 的响应省略了 `id_token`，新 Access Token 仍然有效 |
| 用户仅在本应用退出，谁还可能记得登录状态？ | 在 `[local logout]` 和 `[OP logout]` 之间查看 OP 会话 |
| 用户要求停止后台离线访问，怎样知道操作奏效？ | `[revoke]` 验证旧授权不能继续刷新，本例还停用了同一授权下的 Access Token |
