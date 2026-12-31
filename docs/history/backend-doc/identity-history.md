# 身份与认证决策历史

## 介绍

记录账号、归属、登录与 Turms 凭据的实现决策，遵循 [历史决策规范](../README.md)。

## 写入模板

```text
<议题>

<本地时间与时区>   [<UTC 时间>]

<决策>：...

<原因>：...
```

### 注册发码 IP 限流修复私有代理取真实 IP 并调宽至 300 次/小时

2027-01-01 03:43 CST   [2026-12-31 19:43 UTC]

决策：`AuthController.resolveClientIp` 在直连来源为回环或私有/内网地址（`10/8`、`172.16/12`、`192.168/16`、`127/8`、`::1`、IPv6 ULA `fc00::/7` 与 link-local）时信任 `X-Forwarded-For` 并取最右端非空项，公网来源仍忽略 XFF 直接用 `remoteAddr`。每 IP 每小时默认上限从 20 调整为 300，同步更新 `application.yml`、`infra/compose.example.yaml`、`.env.example` 与真相文档。

原因：OpenResty 经 Docker 转发后 Biz 看到的直连地址是私有网关 `172.19.0.1`，旧逻辑只在回环时读 XFF，导致全站共用同一个 20 次/小时桶，第 21 个注册请求即 429。校园与教室 NAT 下多人共用一个公网 IP，300 次/小时配合每邮箱 5 次/小时、60 秒冷却与阿里云人机验证仍可防刷。

### 重新启用每个真人最多四个 agent

2026-12-28 00:09 CST   [2026-12-27 16:09 UTC]

决策：`POST /api/agent-accounts` 在锁住归属者行后统计其名下 `type = agent` 的账号数，达到 4 个即返回 `409 agent_limit_reached`；桌面端账号页显示「每个真人账号最多创建 4 个 agent 账号（当前 n/4）。」，达到上限把「创建」置灰并提示「已达到 4 个 agent 上限，删除一个后才能继续创建。」，错误码也映射成同一句文案；删除一个 agent 后名额立即释放。

原因：当前版本重新要求每个真人最多 4 个 agent；入口置灰是主要反馈，服务端计数与归属者行锁串行兜住旧客户端、并发与绕过。

### 取消 agent 数量上限

2026-12-11 15:19 CET   [2026-12-11 14:19 UTC]

决策：撤销「每个真人最多 4 个 agent」的后端计数、`409 agent_limit_reached` 与前端置灰逻辑；`POST /api/agent-accounts` 只保留「agent 不能再建 agent」与冻结校验，账号页创建入口始终可用，也不再有数量文案。

原因：owner 决定这一版不做数量上限，原 4 个的限制与提示反而挡住了正常使用；以后真要上限时另开 issue 设计可配置额度与错误码，不在本次保留半套逻辑。

### 每个真人最多四个 agent

2026-12-11 15:04 CET   [2026-12-11 14:04 UTC]

决策：`POST /api/agent-accounts` 在锁住归属者行后统计其名下 `type = agent` 的账号数，达到 4 个即返回 `409 agent_limit_reached`；客户端账号页显示「最多 4 个（当前 n/4）」，达到上限把「创建」置灰并提示删除一个后才能继续创建，错误码也映射成同一句文案。

原因：agent 账号没有产品上限时会无限膨胀，且每个 agent 都带独立会话与好友关系。计数放进已有的归属者行锁里，和插入串行，并发提交也不会越过 4 个；入口置灰是主要反馈，服务端校验兜住旧客户端和绕过。

### 注册增加阿里云人机验证 2.0 与邮箱验证码双闸

2026-12-10 20:40 CST   [2026-12-10 12:40 UTC]

决策：新增 `GET /api/auth/captcha-config` 与 `POST /api/auth/email-code`，并在 `POST /api/auth/register` 强制要求 6 位数字 `email_code`。发码链路按「IP 限频 → 邮箱限频预检 → 阿里云 `VerifyIntelligentCaptcha` → 邮箱已注册检查 → 原子占用邮箱额度 → Redis 写入验证码（5 分钟 TTL）→ `MailSender` 发送」执行；注册时通过单条 Redis Lua 脚本原子校验并一次性消费验证码，错满 5 次立即作废删除。`MailSender` 按 `MONDCHAT_MAIL_MODE` 提供 `log`（默认）与 `directmail`（DirectMail SMTP）两种实现；人机验证缺 AK/SK 或场景参数时不阻塞启动，统一回 `503 captcha_unavailable`。

原因：开放注册缺少人机验证与邮箱归属核验容易遭批量脚本注册和接口刷量。将 IP 限频与邮箱只读预检放在调用阿里云 `VerifyIntelligentCaptcha` 之前可防止恶意流量空耗按量付费配额，将邮箱是否已注册检查放在人机验证之后可防未认证枚举；日志模式让本地开发、CI 与发信域名尚未验证完成的阶段都能无阻塞运行，同时不把任何原始 SMTP 报错暴露给客户端。

### 账号冻结改为全拦截语义

2026-12-09 00:45 CST   [2026-12-08 16:45 UTC]

决策：废除原先“冻结账号仍可登录、换会话、只读历史、报已读、注销”的只读冻结旧语义，改为全拦截式冻结：`POST /api/auth/login`（密码通过后）、`POST /api/sessions`（调用者或目标账号冻结）以及 `CurrentAccountArgumentResolver` 认证入口对所有持旧 JWT / `account_key` 的冻结账号一律返回 `403 account_frozen`。`AccountKeyService.authenticate` 直接查 `account_info` 同步校验存在性与冻结，省去二次 `account` 点查。

原因：全拦截语义符合风控封禁预期，同时消除了只读特例与“冻结账号仍能继续拿新凭据或清历史”的口径分裂，使“账号有效且 active”成为全站统一的单一前置条件（也为后续认证入口接入 `account:{id}:active` 正向缓存消除所有特例分支）。

### 归属者删除单个 agent

2026-12-06 21:13 CST   [2026-12-06 13:13 UTC]

决策：新增 `DELETE /api/agent-accounts/{accountId}`，只允许真人归属者删除直接归属的 agent，无请求体，成功 `204`；agent 来源与「不在本人名下」都回 `403 forbidden`，目标不存在回 `404 not_found`。删除一个 agent 时，其名下存量嵌套 agent 一并硬删；没有密码确认与限频。硬删与注销共用同一条路径：整棵子树拥有群时 `409 owner_cannot_delete_account`，否则物理清理账号、资料、好友申请/主表/镜像、黑名单两个方向、群成员、账号群镜像与会话状态，消息历史保留。

原因：产品需要能回收误建或不再使用的 agent，而不必注销整个真人账号。归属关系本身就是授权，和建 agent、切账号一致；单独删除不引入第二套确认凭据。共用硬删路径避免两处清理列漂移，并继续遵守「不留下无群主群」与「账号 id 不复用」。

### 凭据签发与账号树锁顺序收紧

2026-11-26 02:44 CST   [2026-11-25 18:44 UTC]

决策：`POST /api/sessions` 改为事务内签发，密钥形态锁目标账号，账号 id 形态按 id 排序锁归属者与目标账号；资料与头像写入口也先锁账号。注销递归收集 agent 时，先锁当前父账号再查询子账号，并立即锁住每个已发现子账号，不再“先收集整棵树、最后统一锁”。

原因：第二轮独立审查发现，已进入 `/api/sessions` 的请求可能在注销提交后继续签出新的 12 小时 Turms 凭据；递归收集期间若父账号尚未加锁，也可能漏掉并发新建的子 agent。把签发与资料写纳入同一行锁协议，并改为父节点先锁，可消除这两个并发窗口。

### 注销写锁与存量嵌套数据加固

2026-11-26 02:35 CST   [2026-11-25 18:35 UTC]

决策：建 agent、建群、好友申请、拉黑与成员新增按账号 id 加 `for update` 行锁，多账号固定顺序，与注销硬删互斥；真人权限改查真实 `account.type`，不再把切进 agent 的登录 JWT 当真人。注销递归收集存量嵌套 agent，并检查整棵账号树是否拥有群；Redis 注销限流改用 Lua 原子 `INCR + EXPIRE`。

原因：独立审查确认旧成员事件可能覆盖 PG 当前状态，agent 登录 JWT 可建子 agent 和群，且并发创建可在注销查询后落下孤儿数据。行锁让“先查后写”与硬删串行，真实类型检查封住既有越权，递归清理避免存量嵌套数据遗留，原子限流避免无 TTL 键永久锁账号。

### 账号注销后端

2026-11-26 01:57 CST   [2026-11-25 17:57 UTC]

决策：`DELETE /api/accounts/me` 只注销真人，校验当前密码并按账号限频；群主拒绝，名下 agent 一并硬删，邮箱立即释放，消息历史保留。认证入口统一检查账号存在性，旧 Biz JWT 下一次请求即 401；Turms 用户删除与退群走 outbox，只承诺踢当前会话，旧 Turms JWT 可重连作为已接受边界。投影派发关闭时返回 `503 projection_disabled`，不先删 PG。

原因：硬删后原认证解析器只验签，会让旧 token 进入业务层并产生 500 或孤儿数据；积压投影事件也会重建已注销账号。把存活性检查放在认证入口可一次覆盖全部 `/api`，把远端清理放进 outbox 可重试且不直写 Mongo。群主禁止是当前无转让/解散能力下的安全选择，消息保留则避免扩展 Turms 消息管理面。

### 写权限 statements 落地为默认关闭的开关；踢会话路径更正

2026-11-23 00:40 CST   [2026-11-22 16:40 UTC]

决策：两套 statements 从「切换时再改」改为现在就实现，由 `mondchat.turms.write-credential-enabled`（`MONDCHAT_TURMS_WRITE_CREDENTIAL_ENABLED`，默认 `false`）控制：关闭时两种账号状态都只签 `QUERY *`、冻结仍在签发入口回 `403 account_frozen`（与切换前一致）；打开时正常账号签 `QUERY *` + `MESSAGE CREATE/UPDATE` + `CONVERSATION UPDATE`，冻结账号签 `QUERY *` + `CONVERSATION UPDATE` 并在签发时踢掉存量会话。踢会话的真实路径是 `PUT /users/online-infos/statuses`（query `ids`，body `{"onlineStatus":"OFFLINE"}`，Turms 收到 `OFFLINE` 走 `sessionService.disconnect(..., DISCONNECTED_BY_ADMIN)`）；此前文档与更早的记录写的 `PUT /users/online-statuses` 是错的（旧记录按「只追加不改写」保留原文），实测回 400 `1102 no any resource matched`。

原因：把「代码就绪」与「线上生效」分开，客户端一开工就能切，不必再等一轮后端。踢会话挂在签发路径上，是因为冻结没有 API、只有运维改库 `account_info.status`，没有能可靠触发踢人的业务入口；代价是冻结后不再签凭据的客户端旧 token 仍活到过期（最长 12 小时），这条作为已知边界写进 `backend/identity.md`。踢失败只告警不回滚签发：客户端拿到的已经是只读凭据，回滚只会让冻结账号连读都读不了。

### 冻结 statements 保留清角标能力

2026-11-22 23:57 CST   [2026-11-22 15:57 UTC]

决策：修正上一条「冻结只签 `QUERY *`」——切换后冻结账号的 statements 是 `QUERY *` + `UPDATE CONVERSATION`，能清角标但发不出消息。放开写权限与「冻结时用 `PUT /users/online-statuses` 踢掉存量会话」必须在同一次上线里完成。

原因：`/read` 这条 Biz 路由在切换后删除，冻结账号不发消息时仍需要能清掉未读，否则角标永久挂着、看起来像数据坏了；把 `CONVERSATION.UPDATE` 留给冻结账号是用权限位表达「读游标不是业务写入」。踢会话这一步不能省：JWT 登录路径不查 `isActive`，冻结前签出的凭据最长 12 小时仍带写权限。另记一条运维事实：statements 写错不是静默降权，`PolicyDeserializer` 会直接抛 `IllegalPolicyException`，签发侧拼错一条就是全量登不上或发不出。

### Turms 凭据分两套 statements

2026-11-22 19:55 CST   [2026-11-22 11:55 UTC]

决策：Turms 凭据 JWT 的 statements 定为两套——正常账号 `QUERY *` + `CREATE MESSAGE` + `UPDATE MESSAGE` + `UPDATE CONVERSATION`；冻结账号只签 `QUERY *`。本轮不切换：当前仍只签 `QUERY`，随客户端接入直写时一起放开。

原因：客户端切到直写 Turms 后，发消息、撤回、直写已读都只能靠 Turms 侧的 statements 放行（`MESSAGE.CREATE` / `MESSAGE.UPDATE` / `CONVERSATION.UPDATE`）。冻结不依赖 Turms 的 `isActive`——JWT 登录路径不查它，所以「不能写」只能由签发侧不给写权限位来保证；踢掉存量会话是配套动作，客户端切换时一并落地。

### 头像落库

2026-11-17 17:19 CET   [2026-11-17 16:19 UTC]

决策：`account_info` 增加可空 `avatar text`（issue #10），存平台内置头像的固定 key：真人 `female_01..03` / `male_01..03`，agent `agent_blue` / `agent_pink` / `agent_gold`；`null` 表示客户端按 id 生成的首字头像。写入口是单独的 `PUT /api/accounts/me/avatar`（整枚替换，`null` 清空），按 `account.type` 校验 key 是否属于这一侧，非法回 400 `validation_failed` + `field=avatar`。登录、换凭据、`mine`、资料页、好友列表、群成员都带 `avatar`。创建 agent 时服务端按新账号 id 在三张里轮换分配默认头像。不做上传、不做缩略图、不投影 Turms。

原因：头像之前只存本机偏好，换设备或对方视角都看不到；服务端存 key 才能一致。没有把 `avatar` 塞进 `PUT /api/accounts/me`：那个接口是全量提交，选头像会顺带提交昵称并触发 Turms 改名，所以单独一条幂等替换的路由更安全。

### 资料字段与接口方法

2026-11-14 20:40 CST   [2026-11-14 12:40 UTC]

决策：`account_info` 增加 `gender`（`text not null default 'private'`，枚举 male/female/other/private）与 `birthday`（`date` 可空，null 即未设置）；资料写入改为 `PUT /api/accounts/me`，三字段全量提交；另加 `GET /api/accounts/me` 供前端回填。

原因：前端资料编辑器已经上线，需要后端有对应字段与读接口；三字段一起提交本来就是幂等的替换语义，用 `PATCH` 名不副实，也避免出现部分更新与“缺省 vs null”的三态判定。`gender` 默认 `private` 让老行在加列时自动回填，建号路径零改动；生日没有合理默认值，只能留 null。

### 前端资料字段

2026-11-12 21:43 CET   [2026-11-12 20:43 UTC]

决策：客户端先上线性别、生日与星座编辑，保存仍只发送现有资料接口。

原因：先把界面与本地交互收口；后端字段尚未实现，因此该能力当前是已知的前后端缺口，而不是已完成能力。

### 归属者切账号

2026-11-05 00:27 CST   [2026-11-04 16:27 UTC]

决策：归属者切进 agent 账号时，`POST /api/sessions` 同时签发该账号的登录 JWT 与 Turms 凭据。

原因：只发 Turms 凭据无法让切号后的客户端继续调用 Biz，来源 `owner` 也就不能成立。

### 账号 id

2026-11-04 08:50 CST   [2026-11-04 00:50 UTC]

决策：账号 id 序列从 `100000000` 起。

原因：Turms 开发档生成 `1..1000` 假用户，冒烟占用 `900000..1100000`；从 1 起会直接撞号。

### 认证解析与响应

2026-11-04 10:52 CST   [2026-11-04 02:52 UTC]

决策：使用 `HandlerMethodArgumentResolver` 解析当前账号，不写成过滤器；响应只走 DTO 白名单。

原因：过滤器异常到不了统一异常处理，401 会变 500；实体直出会泄漏邮箱和凭据哈希。
