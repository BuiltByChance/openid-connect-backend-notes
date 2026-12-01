# ID Token 验证与本地账户映射

账本后端 `ledger-web` 收到换码响应，要决定是否给请求发起者建立本地会话。ID Token 是 OP 对一次用户认证出具的 JWT。后端要确认签发的 OP、接收的客户端、本次登录事务和用户主体。[OIDC Core §2](https://openid.net/specs/openid-connect-core-1_0.html#IDToken)

在仓库根目录执行以下命令。脚本现场生成临时密钥，在内存中签发和验证样本。验证时钟固定为 2030-01-01 00:00:00 UTC，今天或明天运行都会得到相同的边界结果。[实验源码](../labs/id-token.mjs)

```sh
npm ci
npm run lab:id-token
```

运行结果有五行 `PASS`，分别对应下面五组问题。代码用 `assert.rejects` 检查每个预期拒绝的样本及具体原因。若实际接受了它，进程会以错误退出。

## 1. 谁签的？先确定可信的公钥来源

本实验的 ID Token 采用 JWS 紧凑表示，三段分别是经 base64url 编码的受保护头部、载荷和签名。前两段可以直接读取。只有在签名、接收方和登录事务均验证通过后，RP 才使用其中的身份信息。[RFC 7515 §3.1](https://www.rfc-editor.org/rfc/rfc7515.html#section-3.1)

后端从自己配置的 issuer 出发，经 Discovery 验证元数据，再从该 OP 的 `jwks_uri` 获取公钥集合。JWK 描述一把密钥，JWKS 的 `keys` 数组可同时包含多把。头部的 `kid` 帮助后端在这个集合中选候选公钥。可接受的 `alg` 由客户端配置决定。此处固定 `RS256` 并执行签名验证。[Discovery §4.3](https://openid.net/specs/openid-connect-discovery-1_0.html#ProviderConfigurationValidation) · [RFC 7517 §4.5](https://www.rfc-editor.org/rfc/rfc7517.html#section-4.5) · [RFC 8725 §3.1](https://www.rfc-editor.org/rfc/rfc8725.html#section-3.1)

**观察 `PASS signature`。** `key-1` 对应公钥时，验签成功。代码保留同一个 `kid`，换成另一把测试公钥后，再验证同一份签名，得到 `ERR_JWS_SIGNATURE_VERIFICATION_FAILED`。另一个使用 ES256 正常签发的样本触发 `ERR_JOSE_ALG_NOT_ALLOWED`。这两个结果分别检验了密钥材料和算法约定。

## 2. 签给谁？把 iss、aud、azp 分开判断

| 字段 | 账本后端如何判断 | `PASS recipient` 中的样本 |
| --- | --- | --- |
| `iss`，签发者 | 与本次登录预先选定的 issuer 字符串精确相等 | 给同一地址添加末尾的 `/` 即拒绝 |
| `aud`，接收方 | 单值或数组必须包含 `ledger-web`，每个额外接收方也必须受 RP 信任 | 单值 `another-client` 被拒绝。数组同时包含本客户端和未信任客户端也被拒绝 |
| `azp`，获授权的一方 | 本实验的注册约定要求多受众时提供 `azp`，出现时必须等于 `ledger-web` | 多受众且 `azp=ledger-web` 通过。缺少约定的 `azp` 或值不匹配均拒绝 |

**版本细节。** Core 1.0 Errata Set 2 的 §3.1.3.7 第 3 步明确要求核对所有受众。第 4、5 步把 `azp` 的处理与所用扩展联系起来。上表的多受众约定是本实验的显式策略，接入其他 OP 时应核对双方约定。[OIDC Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)

## 3. 是这一次登录吗？检查 nonce 和三种时间

`iss`、`sub`、`aud`、`exp`、`iat` 是 ID Token 的必需声明。本实验总是发送 `nonce`，因此必须把响应中的 `nonce` 与服务器保存的本次登录事务值精确比较。实验单独调用验证函数以便对照不同样本。实际回调还应一次性消费登录事务。[OIDC Core §2](https://openid.net/specs/openid-connect-core-1_0.html#IDToken) · [OIDC Core §3.1.3.7](https://openid.net/specs/openid-connect-core-1_0.html#IDTokenValidation)

| 输入 | 含义 | `PASS transaction and time` 中的结果 |
| --- | --- | --- |
| 缺少 `sub`，或 `sub=42` | 主体标识是区分大小写的字符串 | 均拒绝 |
| 缺少 `nonce`，或带另一事务的值 | 将 ID Token 绑定到本次请求 | 均拒绝 |
| `exp=now` | `exp` 是这个 Token 的过期时刻，用 Unix 秒表示 | 已到边界，拒绝。本实验的时钟容差为 0 |
| `iat=now+1` 或 `now-601` | `iat` 是本次签发时间 | 本实验只接受过去 600 秒内签发的样本，两个输入均拒绝 |
| 请求 `max_age=60`，`iat=now-10` | `auth_time` 记录用户实际完成认证的时刻 | `auth_time=now-60` 通过，`now-61` 或缺失均拒绝 |

例如，用户在半小时前输入过密码，OP 十秒前才签发这份 ID Token。此时 `iat` 很新，要求最近一分钟内完成认证的操作仍须检查 `auth_time`。客户端选择的签发时间窗口、允许的时钟偏差，应与用户认证新鲜度分别配置。[OIDC Core §3.1.2.1](https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest)

## 4. 该登录哪个本地账户？

将验证后的 `(iss, sub)` 保存为外部身份的联合唯一键，按区分大小写的方式比较。邮箱属于可更新的资料。邮箱变更后仍能定位同一个外部身份。两个 issuer 恰好都签发 `sub=user-42` 时，对应两条外部身份记录。[OIDC Core §5.7](https://openid.net/specs/openid-connect-core-1_0.html#ClaimStability)

**观察 `PASS account`。** 脚本先验证邮箱从 `before@example.test` 改为 `after@example.test` 的两个样本，再验证另一个 issuer 用自己独立的密钥签发、同样含 `sub=user-42` 的样本。可以预测三个样本只产生两个外部身份键，然后看断言结果。

同一 OP 还可以按客户端注册的主体标识类型决定返回哪个 `sub`。选用 `public` 时，同一个用户在各客户端收到相同的标识。选用 `pairwise` 时，OP 按 sector（客户端所属的标识域）为该用户分配稳定值。共享 sector 的客户端可以看到相同值，另一个 sector 会得到不同值。RP 直接保存验证后的 `(iss, sub)`，标识的分配与计算由 OP 负责。[OIDC Core §8–8.1](https://openid.net/specs/openid-connect-core-1_0.html#SubjectIDTypes)

`PASS account` 的后半段使用同一 OP 为一个用户预置的记录。两个注册了 `subject_type=public` 的客户端均收到 `user-42`。另外三个客户端注册了 `subject_type=pairwise`。其中 `ledger-web` 和 `ledger-reports` 共享 `ledger.example.test`，均收到 `pw-71bb`。`supplier-web` 属于另一个 sector，收到 `pw-3fd0`。每个客户端都验证了签给自己的 Token，三个 pairwise 样本最终产生两个外部身份键。这里的 `subject_type` 描述用户标识的分配方式；客户端能否保管凭据由第 1 章的客户端类型描述。

## 5. 为什么昨天能验签，今天的 token 却找不到 kid？

OP 可以在同一个 JWKS 地址发布新公钥，再开始使用相应私钥签发。RP 遇到缓存中没有的 `kid` 时，可从已信任的原地址重新取得 JWKS 并重新验签。轮换过渡期保留旧公钥，便于处理仍有效的旧签名。若刷新后仍无匹配项，此次验证失败。[OIDC Core §10.1.1](https://openid.net/specs/openid-connect-core-1_0.html#RotateSigKeys)

**观察 `PASS rotation`。** 实验用同一 issuer 的两份内存快照代替网络缓存。旧快照只含 `key-1`，验证 `key-3` 签发的 Token 时得到 `ERR_JWKS_NO_MATCHING_KEY`。换用包含 `key-1` 和 `key-3` 的快照后，新旧两份 Token 各自验签成功。对照第一组即可区分两类错误，一类在验签时出现，另一类在选择候选公钥时出现。

## 合上笔记自测

1. OP 的签名通过，`aud=["ledger-web","external"]`，`azp="ledger-web"`。后端只信任同一账本系统的受众，能建立会话吗？
2. `max_age=60`，用户五分钟前认证，Token 两秒前签发。哪个时间决定需要重新认证？
3. 两个 OP 返回相同的 `sub` 和邮箱，应该怎样写外部身份的唯一约束？

<details>
<summary>核对答案</summary>

1. 拒绝。`external` 是未受信任的额外接收方，`azp` 匹配无法使它获得信任。对照 `PASS recipient`。
2. 使用 `auth_time`。300 秒超过 60 秒，本次登录需要更新的用户认证。对照 `PASS transaction and time`。
3. 使用区分大小写的 `UNIQUE (issuer, subject)`。同一用户主动绑定多个外部身份时，可将多条记录关联到同一个本地账户。对照 `PASS account`。

</details>
