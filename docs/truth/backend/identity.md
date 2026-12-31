# 账号与认证

真人与 agent 共用 `account` 与 `account_info`。`account.id` 由 Biz 生成，是消息与 Dispatch 连接的唯一账号身份；agent 的 `owner_account_id` 唯一、不可转移。登录 JWT 由 Biz 签发，issuer 为 `mondchat`、audience 为 `mondchat-client`，供 REST 与 Dispatch 首帧共用。

## 建号与注册验证

注册真人或创建 agent 时，Biz 只写 PG；账号 id 序列从 `100000000` 开始。`account.id` 是唯一身份，不创建第二套身份。

真人注册必须通过两道验证：**阿里云验证码 2.0 人机验证**与**6 位数字邮箱验证码**（Redis 存储，键为 `mondchat:verify:email:register:{normalized_email}`，默认 5 分钟 TTL、一次性消费、错误累计 5 次即作废）。邮箱在入口统一 `trim + lowercase` 归一化并做基本格式校验（`^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$`）。

### 注册验证接口

| 接口 | 说明 | 成功响应 |
| --- | --- | --- |
| `GET /api/auth/captcha-config` | 返回阿里云验证码 2.0 客户端公开初始化参数（`prefix`、`scene_id`、`region`），绝不下发 `ekey` 与 AK/SK | `200` `{prefix, scene_id, region}` |
| `POST /api/auth/email-code` | 入参 `{email, captcha_verify_param}`；按顺序执行 IP 限频 → 邮箱限频预检 → 阿里云 `VerifyIntelligentCaptcha` → 邮箱已注册检查 → 原子占用邮箱额度 → 生成 6 位码写 Redis 并经 `MailSender` 发送 | `200` `{ttl_seconds, cooldown_seconds}` |
| `POST /api/auth/register` | 入参 `{email, password, display_name, email_code}`；先经 Redis Lua 原子校验并一次性消费验证码，再在同一 PG 事务写 `account` 与 `account_info` | `201` `{account_id, display_name, type}` |

### 限频与验证码参数

| 参数 | 默认值 | 环境变量 | 说明 |
| --- | --- | --- | --- |
| 同邮箱重发冷却 | `60` 秒 | `MONDCHAT_LIMIT_EMAIL_CODE_COOLDOWN_SECONDS` | 发信失败时自动释放冷却，方便立即重试 |
| 同邮箱每小时上限 | `5` 次 | `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_EMAIL` | 固定 1 小时窗口 |
| 同 IP 每小时上限 | `300` 次 | `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_IP` | 直连来源为回环或私有/内网（含 Docker 网关与 IPv6 ULA/link-local）时取 `X-Forwarded-For` 最右端，防客户端伪造首项绕过；公网来源忽略 XFF 直接用 `remoteAddr` |
| 验证码有效期 | `5m` | `MONDCHAT_MAIL_CODE_TTL` | 写入 Redis 即带 TTL |
| 最大错误尝试次数 | `5` 次 | `MONDCHAT_MAIL_CODE_MAX_ATTEMPTS` | 累计错满 5 次立即删除 Redis 键并作废，需重新发码 |

### 邮件发送与降级

- `MailSender` 按 `MONDCHAT_MAIL_MODE` 切换：`log`（默认，仅把验证码写到服务端日志，不连外部 SMTP，用于本地开发、测试与发信域名验证前）与 `directmail`（阿里云邮件推送 DirectMail SMTP，UTF-8 中文模板，包含验证码、有效期与「不是你本人操作请忽略」提示）。
- 发信失败在服务端记录详细错误日志（不含密码与验证码），向客户端统一返回 `503 mail_send_failed`，绝不透传原始 SMTP 报错；同时清理未送达的验证码并释放 60 秒冷却。
- 阿里云验证码 2.0 的 AK/SK、身份标或场景 ID 缺失时不阻塞应用启动，调用 `/api/auth/captcha-config` 或 `/api/auth/email-code` 时返回 `503 captcha_unavailable`。

### 注册验证错误码

| HTTP | `code` | 含义 |
| --- | --- | --- |
| `400` | `validation_failed` | 邮箱格式、`captcha_verify_param`、`email_code`（非 6 位数字）、密码或名字不合法（带 `field`） |
| `400` | `captcha_failed` | 阿里云人机验证未通过或参数已失效 |
| `400` | `invalid_email_code` | 邮箱验证码不存在、已过期、已使用或错误未满上限 |
| `400` | `email_code_too_many_attempts` | 邮箱验证码连续错误达到上限并已作废，需重新获取 |
| `409` | `conflict` | 邮箱已被注册 |
| `429` | `rate_limited` | 命中同邮箱 60 秒冷却、同邮箱每小时上限或同 IP 每小时上限 |
| `503` | `captcha_unavailable` | 人机验证未配置 AK/SK/场景参数，或调用阿里云接口失败 |
| `503` | `mail_send_failed` | SMTP 未配置或邮件发送失败 |

### 注册验证环境变量

| 变量 | 必需 | 默认值 | 用途 |
| --- | --- | --- | --- |
| `MONDCHAT_CAPTCHA_PREFIX` | 启用人机验证时必需 | 空 | 阿里云验证码 2.0 身份标 prefix |
| `MONDCHAT_CAPTCHA_EKEY` | 可选 | 空 | 阿里云验证码 2.0 密钥（仅服务端保留，不下发、不写日志） |
| `MONDCHAT_CAPTCHA_SCENE_ID` | 启用人机验证时必需 | 空 | 阿里云验证码 2.0 注册场景 ID |
| `MONDCHAT_CAPTCHA_AK_ID` / `MONDCHAT_CAPTCHA_AK_SECRET` | 启用人机验证时必需 | 空 | 服务端调用 `VerifyIntelligentCaptcha` 的 RAM AccessKey（需 `AliyunYundunAFSFullAccess` 或仅授予 `yundun-afs:VerifyIntelligentCaptcha` 的最小权限策略） |
| `MONDCHAT_CAPTCHA_REGION` / `MONDCHAT_CAPTCHA_ENDPOINT` | 可选 | `cn` / `captcha.cn-shanghai.aliyuncs.com` | 客户端地域与服务端 OpenAPI 接入点 |
| `MONDCHAT_MAIL_MODE` | 可选 | `log` | `log` 或 `directmail` |
| `MONDCHAT_MAIL_HOST` / `MONDCHAT_MAIL_PORT` | `directmail` 时必需 | 空 / `465` | DirectMail SMTP 主机与端口（465 默认隐式 SSL，587 强制 STARTTLS） |
| `MONDCHAT_MAIL_USERNAME` / `MONDCHAT_MAIL_PASSWORD` / `MONDCHAT_MAIL_FROM` | `directmail` 时必需 | 空 | SMTP 发信账号、密码与发件人地址 |

agent 明文的 UUIDv4 密钥只在创建响应出现一次；数据库存带算法前缀的 HMAC-SHA256 哈希，pepper 由部署配置提供且没有默认值。

创建 agent 时还会同时建立归属者与该 agent 的 accepted 好友关系，规则见 [`friendship.md`](friendship.md)。

每个真人账号最多拥有 4 个 agent；超过时创建返回 `409 agent_limit_reached`。创建前锁归属者行，计数与插入串行，并发也不会超过 4 个。

## 登录与会话

| 入口 | 输入 | 结果 |
| --- | --- | --- |
| 登录 | 邮箱与密码 | 7 天登录 JWT 与当前账号资料 |
| 切账号 | 登录 JWT + `account_id` | 该 agent 的登录 JWT 与 Dispatch 接入信息 |
| agent 接入 | `account_key` | 同一类登录 JWT、Dispatch 接入信息与账号资料 |

当前账号由 `HandlerMethodArgumentResolver` 解析。请求头中的 JWT 产生 `owner` 来源，账号密钥产生 `agent` 来源。登录 JWT 使用 HMAC256，claims 含 `sub=account_id`、`iss=mondchat`、`aud=mondchat-client`、`exp`；REST 与 Dispatch 首帧共用同一验签配置。

`POST /api/sessions` 返回 `dispatch.gateway_url` 与 `dispatch.credential`。客户端连接 `/im` 后首帧发送 `Authenticate { jwt }`，收到 READY 才进入实时同步。

**账号冻结采用全拦截语义**：
- `POST /api/auth/login` 在密码校验通过后拒绝冻结账号，返回 `403 account_frozen`（密码错误仍回 `401 unauthenticated`，不泄露冻结状态）。
- `POST /api/sessions` 在调用者或目标账号冻结时均返回 `403 account_frozen`（`account_id` 与 `account_key` 两种形态一致）。
- 认证入口（`CurrentAccountArgumentResolver`）对任意持旧 JWT 或 `account_key` 的冻结账号统一返回 `403 account_frozen`，不再放行只读、上报已读或注销。JWT 形态先查 Redis 正向缓存 `mondchat:authz:v1:account:{accountId}:active`（命中 `"1"` 即 0 次 PG 读放行，miss 经 Lease + Lua 回源 PG `account_info`）；`agent_key` 形态不缓存密钥哈希，直接查 `account_info` 一次完成存在性与冻结校验。
- 未来管理员冻结/解冻接口落地时，必须在 PG 提交后同步复用 `AuthzCache.evictAccountAfterCommit` 失效目标账号的 `account:{id}:active` 键。

## 注销

`DELETE /api/accounts/me` 只允许正常真人账号，请求体为 `{"password":"当前密码"}`；冻结账号在认证入口即被拦截并返回 `403 account_frozen`，agent 密钥或切进 agent 后签的登录 JWT 都返回 `403 forbidden`。密码错误返回独立的 `401 invalid_password`，不会触发前端“凭据失效”登出。注销确认按账号限频，默认 `5` 次/分钟，失败尝试也计数；日志只记账号 id 与清理范围，不记密码、邮箱或凭据。

`DELETE /api/agent-accounts/{accountId}` 只允许真人归属者删除直接归属的 agent，无请求体，成功 `204`；agent 来源返回 `403 forbidden`，非本人名下返回 `403 forbidden`，目标不存在返回 `404 not_found`。删除一个 agent 时，其名下存量嵌套 agent 一并硬删；没有密码确认与限频，归属关系本身就是授权。

注销与删除 agent 共用同一套硬删语义：

- 群主返回 `409 owner_cannot_delete_account`。V1 没有转让或解散能力，禁止留下无群主群。
- 真人与其名下 agent（含存量嵌套 agent）一并硬删 `account` / `account_info`，邮箱立即释放并可重新注册，账号 id 不复用。建 agent、建群、好友申请、拉黑、成员新增、入群审批、凭据签发与资料写入口按账号 id 加行锁，与硬删串行。
- 好友申请、好友主表与镜像、黑名单两个方向、群成员与账号群镜像全部物理清理；涉及被删账号的待审批入群申请关闭为 `rejected`，已处理历史行保留；消息历史保留。
- 认证入口每次确认账号存在且未冻结（JWT 经 `account:{id}:active` 正向缓存 + 注销提交后同步失效整棵 `accountIds` 树），因此旧 Biz JWT 在注销后的下一次 `/api` 请求即 `401 unauthenticated`（重复调用同回 401），在冻结并失效缓存后的下一次 `/api` 请求即 `403 account_frozen`。
- 清理只涉及 PG 业务行。旧登录 JWT 在下一次 REST 请求时因账号不存在返回 401；Dispatch 已建立连接按租约/心跳收敛，不在删除时直连消息面。

前端历史入口见[登录、会话与切账号](../frontend/auth-and-account.md)。

## 资料

后端保存名字、状态、性别、生日、头像与认证哈希。资料页（`GET /api/accounts/{accountId}`）向其他登录账号返回名字、账号 id、头像与是否好友，不返回邮箱、类型、归属者、性别或生日；该接口对所有来源按调用方账号施加登录内读限流（`MONDCHAT_LIMIT_ACCOUNT_PROFILE_PER_MINUTE`，默认 `60` 次/分钟，先于查库生效以防止顺序号段遍历枚举，超限返回 `429 rate_limited`）。

- `GET /api/accounts/me` 返回本人完整资料：`account_id`、`display_name`、`gender`、`birthday`、`avatar`、`updated_at`。登录、切账号与 `GET /api/accounts/mine` 都只回鉴权与列表字段，不回资料；前端编辑页用这个接口回填。
- `PUT /api/accounts/me` 是**全量提交**：`display_name`、`gender`、`birthday` 三个字段都必传，不是部分更新。响应与 `GET` 同形。
- `gender` 取 `male` / `female` / `other` / `private`，默认 `private`。默认值由 `account_info.gender not null default 'private'` 提供，建号路径不写这一列；`private` 同时表示“没选”与“选了保密”，这是有意的，不另设标记。
- `birthday` 可空，`YYYY-MM-DD`；`null` 就是未设置，默认值也是 `null`，不捏造日期。传 `null` 会把已设置的生日清空。
- `avatar` 存在 `account_info.avatar`，可空；值是平台内置头像的对象 key（真人 `avatars/builtin/human-1..6.webp`，agent `avatars/builtin/agent-1..3.webp`；兼容旧短名输入并自动归一化）或本人上传的内容寻址对象 key（`avatars/{accountId}/{sha256}.{ext}`）。`null` 表示客户端按账号 id 生成首字头像。
- 头像写入口是 `PUT /api/accounts/me/avatar`（整枚替换，`null` 清回生成的头像，响应回显 `avatar`）：选择平台内置头像时按 `account.type` 在应用层校验，真人只能用真人那 6 个 key、agent 只能用 agent 那 3 个，跨表或非法 key 回 400 `validation_failed` 且 `field=avatar`；真人与 agent 账号都可以走上传流程使用本人上传的自定义头像。
- 上传头像先调 `POST /api/accounts/me/avatar/upload-ticket`（带 `content_sha256`）拿一次性预签名 PUT 或去重复用，再调上面的 `PUT` 确认落库；内置与上传头像读取统一走 `GET /api/accounts/{accountId}/avatar`。类型、大小、限流、去重与按引用清理见[图片与表情](media.md)。
- 创建 agent 时服务端按新账号 id 在三张 agent 头像里轮换分配一枚默认头像，所以新 agent 不会停在首字头像上。
- 带 `avatar` 的读接口：登录 #2、换会话凭据 #3、`GET /api/accounts/mine` #4、资料页 #7、好友列表 #8、群成员 #15。
- 资料写入口只写 PG，不调用外部消息服务。
- 校验失败一律 400 且带 `field`：名字空白或超过 20、枚举外性别、生日格式不对、日历上不存在或晚于今天、头像 key 形状非法或上传 key 不属于本人或内置头像跨类型。多个字段同时违规时只报其中一条，顺序不保证。

