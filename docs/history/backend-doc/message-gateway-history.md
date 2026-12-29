# 消息与写入网关决策历史

## 介绍

记录消息标识、写入网关、限流与读取路径的决策，遵循 [历史决策规范](../README.md)。

## 写入模板

```text
<议题>

<本地时间与时区>   [<UTC 时间>]

<决策>：...

<原因>：...
```

### 账号与会话限流改为 Lua 原子计数并移除无参 Typing 放行

2026-12-30 01:20 CST   [2026-12-29 17:20 UTC]

决策：`AccountRateLimiter` 与 `ConversationRateLimiter` 改用与 `AccountProfileRateLimiter` 相同的 Redis Lua 原子 `INCR + EXPIRE`；移除 Dispatch `Connection` 无参 `allowTyping()`，仅保留接收对端 id 的 `allowTyping(peerAccountId)`。

原因：分两步执行时进程崩溃或超时可能留下无 TTL 的限流键永久封锁账号；无参 `allowTyping()` 已无调用方但可绕过单连接不同对端扇出上限，删除以免后续误用。

### 真人来源纳入限流、资料页防遍历限流与 TypingSignal 防扇出

2026-12-29 21:50 CST   [2026-12-29 13:50 UTC]

决策：(1) 移除 `MessageServiceImpl.send` 与 `FriendshipServiceImpl.request` 中仅限 `AGENT` 的判断，真人（`owner`）与 `agent` 来源统一执行账号级（60 次/分钟）与会话级（20 次/分钟）限流；(2) 新增 `AccountProfileRateLimiter`（`MONDCHAT_LIMIT_ACCOUNT_PROFILE_PER_MINUTE`，默认 60 次/分钟），在 `AccountServiceImpl.profile` 查库前按调用方账号限频；(3) 在 Dispatch `Connection` 现有 1 次/秒节流基础上新增纯内存时间窗口内不同对端上限（`mondchat.typing-fanout-window` 默认 60s、`mondchat.typing-max-distinct-peers` 默认 10），不触碰 PG 或业务授权缓存。

原因：演练中真人 JWT 绕过应用层限流在 2 秒内连发 21 条消息全部成功，与文档既有“真人与 agent 同额度”描述不符；顺序账号资料接口与 Dispatch 输入态缺乏遍历/扇出约束。上述补齐在守住 Dispatch 不查业务关系硬边界的前提下封堵滥用与骚扰面。

### 鉴权与授权接入 Redis 正向缓存（Lease + Lua + 有界抖动自旋）

2026-12-09 00:57 CST   [2026-12-08 16:57 UTC]

决策：新增 `AuthzCacheProperties`（`mondchat.authz-cache.*`）、`AuthzKeys` 与 `AuthzCache`，以三组独立正向键（`account:{id}:active`、`dm:{min}:{max}`、`room:{roomId}:{accountId}`）覆盖 JWT 认证入口、DM/群发送授权以及群历史/已读授权（全部置于 PG 事务外）。热路径用原生 `GET`/`MGET` 零 Lua 放行；冷路径先原子 All-or-Nothing 抢 Lease（5s）再回源 PG 单 SQL，竞争方按 `15ms + random(0..15ms)` 最多自旋 3 轮后有界回退 PG；PG 放行按 Lease token 条件提交 `"1"`（TTL 30s±10%，hit 不续期），拒绝则立即释放 Lease。拉黑/取消拉黑/删好友/退群/踢人/注销/删 agent 在 PG `afterCommit` 同步 `DEL`，Redis 故障只记 warn 并回退 PG。未来管理员冻结/解冻复用 `AuthzCache.evictAccountAfterCommit`。

原因：账号冻结改为全拦截语义后，允许态与三组独立键严格 1:1 对应且无需冻结扇出；Lease + Lua 条件提交从协议层堵死「读 PG 允许 → 写提交 DEL → 慢读回填」长达整个 TTL 的 Stale-Set 脏写窗口，All-or-Nothing 抢锁避免多键死锁，有界自旋防止冷启动击穿与 DENY 风暴耗尽工作线程。本机 Testcontainers 同口径 200 次串行发送实测：DM 单请求总 SELECT 从 7（单 SQL 为 4）压至 2（认证与授权 0 次 PG 读），p50 从 16.00ms 降至 9.98ms，p99 从 23.45ms 降至 16.36ms，单线程 QPS 从 61.8 升至 97.8（PG 读 QPS 降 54.8%）；群聊总 SELECT 从 7（单 SQL 为 5）压至 3，p50 从 11.91ms 降至 9.09ms，p99 从 24.53ms 降至 16.75ms（PG 读 QPS 降 44.2%）；Redis `used_memory` 仅增约 108KB（1.11MB → 1.21MB）。

### 禁止向冻结账号发私聊并固定对端冻结校验顺序

2026-12-09 00:45 CST   [2026-12-08 16:45 UTC]

决策：`dmSendAuthz` 将 `peer_exists` 升级为查询 `peer_status`，在 `MessageServiceImpl.authorize` 的 DM 路径禁止向冻结好友发送私聊并复用 `403 account_frozen`；错误码优先级固定在双向拉黑（`blocked`）与非好友（`not_friend`）之后。正常用户仍可读取与冻结好友的既有历史与上报已读；群内某成员被冻结不影响其他正常成员发言。桌面端 `account_frozen` 提示同步为「当前账号或对方账号已冻结，暂时无法登录或发送消息」且严禁触发自动登出。

原因：账号已冻结时继续接收私聊不符合封禁语义；将对端冻结校验置于拉黑与非好友之后，防止陌生人借私聊发送接口探测任意账号的冻结状态；复用 `account_frozen` 不增加新错误码，且因为正常用户也可能触发该错误码，客户端绝不能据此误踢发送方下线。

### 消息引用改为结构化 reply_to_message_id

2026-12-08 23:05 CST   [2026-12-08 15:05 UTC]

决策：`message` 增加可空 `reply_to_message_id`（V11），发送入口接受十进制字符串，只允许本会话内、当前账号 `visibility_start_seq` 之后可见的消息，失败统一回 `400 invalid_reply`。引用摘要不落库：发送响应、历史、快照与 `MessageCreated` 都带 `reply_to = {message_id, sender_id, text}`，读取时按每个账号的可见范围现算并截到 80 字；实时事件按接收人分流，看不到原文的人拿到 `reply_to = null`。

原因：把 `@昵称` 拼在正文里既无法让接收端知道回复的是哪条，也无法在刷新和历史里恢复关系。只存 id、摘要现算，避免原文被复制后绕过 `visibility_start_seq`；实时 payload 按账号区分，才守得住“不能借引用越权读取”的边界。

### 私聊与群发送授权合并为单条 PG 查询

2026-12-08 01:13 CST   [2026-12-07 17:13 UTC]

决策：`ConversationMapper` 新增 `dmSendAuthz` 与 `roomSendAuthz` 两条单行投影 SQL，把 `MessageServiceImpl.authorize` 原先的 4 次（私聊）与 3 次（群聊）PG 点查各合并为 1 次查询，同时在 `accessibleConversation` 的群路径复用 `roomSendAuthz`（跳过冻结拦截）。所有错误码与优先级保持不变。

原因：此前每次发送消息在进入写事务前需多次往返 PG；合并后私聊单次发送总 SELECT 从 7 降至 4（授权读降幅 75%，压测 PG 读 QPS 降约 36.6%），群聊总 SELECT 从 7 降至 5（授权读降幅 66.7%，PG 读 QPS 降约 31.4%）。本机 Docker 同口径测量（200 次串行发送）显示单发延迟主要受写事务提交主导（p50 约 12–15ms，Redis `used_memory` 约 1.11MB），后续是否引入 Redis 授权缓存需结合线上指标与拉黑失效窗口再决定。

### Jadekaninchen：唤醒提示词瘦身

2026-12-04 19:50 CET   [2026-12-04 18:50 UTC]

决策：唤醒提示词不再带 `<example>` 示例块；`<rules>` 从五条压到四条合并写法（说话 / 安静 / 数据边界 / 语言），`<task>` 各缩成一句。人格、上下文、记忆、心情这些随会话变化的部分保持原样。

原因：这些静态说明每一轮唤醒都会重发一遍，示例块尤其长，模型看过一次就够；压掉约四成字符，上下文预算留给记忆和心情。真正的「只在会话创建时说一次」需要宿主给会话写 system prompt，插件目前只有 `sessionController.prompt`（发一条用户消息），所以这一步先不做。

### Jadekaninchen：余额记账与低余额提醒

2026-12-04 19:35 CET   [2026-12-04 18:35 UTC]

决策：新增 `src/model/balance.js` 与全局设置 `balance`（余额 / 阈值 / 每百万 token 单价 / 冷却小时）。插件把自己发起的宿主模型调用（压缩、心情判定、记忆整理）的 usage 折算成花费，累计在 `state.json` 的 `balance.spent`；估算剩余低于阈值时，私聊最近活跃的私聊会话提醒一次，冷却默认 6 小时，同时写日志。面板设置卡里填这三个数，状态里能看到估算已花与剩余。

原因：MondChat/DSH 不把主对话的 token 用量暴露给插件，所以「余额」只能由用户自己填、消耗只能按插件自己看得见的那部分估；比起什么都不做，至少能在插件频繁整理记忆时提前喊一声。要精确到每一轮对话，得宿主把会话 usage 暴露出来，那是后续的事。

### Jadekaninchen：面板加密钥输入

2026-12-04 19:20 CET   [2026-12-04 18:20 UTC]

决策：面板新增「密钥」卡，可填账号密钥与桥 accessToken；两者只写 `$DSH_HOME/mondchat/secrets.json`（0600，先写临时文件再改名），**不进 profile patch**。读取优先级 secrets.json > config（`accountKey` / `accessToken`）> `accountKeyFile`；面板只回显末 4 位与「已设置/未设置」，不回显完整密钥。保存后不重装插件，桥下次启动/重连才用新值。

原因：密钥写进 patch 等于进版本库和每台机器的 YAML，之前只能改配置文件，用户不知道往哪填。单独一个本机文件既守住「密钥不进配置」的边界，又能从面板填；只回显末 4 位是为了让用户确认填的是哪一把，而不把密钥再吐回页面。

### Jadekaninchen：日志、报错提醒与分组名

2026-12-04 18:45 CET   [2026-12-04 17:45 UTC]

决策：插件日志统一落 `$DSH_HOME/mondchat/jadekaninchen.log`（单文件 1MB 轮转一份 `.1`），控制台照旧；新增 `GET /api/mondchat/log`，面板日志卡一键导出 `.log`。报错提醒加三档 `errors.mode`：`full` 完整报错、`code` 只发错误码、`silent` 不打扰；三档都先写日志，只有 `full`/`code` 才往对应会话发一条，避免静默时连维护线索都没了。默认工作区目录从 `workspace` 改成 `Jadekaninchen`，DSH 里的分组名跟随目录名。

原因：出问题时用户只看到「没反应」，维护者也没有现场；日志 + 可选的聊天内提醒把「用户知情」和「不打扰」拆成两个开关。分组名用产品名而不是 `workspace`，是让 DSH 侧栏里一眼认出这是 Jadekaninchen 的会话，不再挂在「未分组」。



### 单会话状态查询补括号

2026-12-04 23:20 CST   [2026-12-04 15:20 UTC]

决策：`ConversationMapper.state` 的过滤条件改为 `where (c.type = 'dm' or exists (...)) and c.type = ? and c.id = ?`，确保单会话查询只返回目标会话；补多个私聊与群并存时的已读回归测试。

原因：原 SQL 的 `and c.type = ? and c.id = ?` 只作用于 `exists` 分支。账号有多个私聊时，单会话状态查询会返回全部私聊，`selectOne()` 抛 `TooManyResultsException`，已读接口 500，客户端角标无法清除。生产日志已复现 `found: 3 / 4`。

### 私聊历史与已读保持 V1 语义

2026-12-03 23:54 CST   [2026-12-03 15:54 UTC]

决策：删除好友或拉黑后，双方仍可读取既有私聊历史并上报已读清角标，不因关系变化拒绝；发送消息仍按当前好友与拉黑关系校验。群历史与已读仍要求当前有效群成员。

原因：保持 V1 已交付行为，用户需要一个入口查看历史并清掉残留角标；新链路只替换消息存储与投递，不改变社交产品的历史可见语义。

### 开发期无 body 已读兼容路径

2026-12-03 23:54 CST   [2026-12-03 15:54 UTC]

决策：无 body 的 legacy `read` 仅在开发期兼容，允许把 `read_seq` 推进到会话全局 `last_seq`；它写出的 `latest_read_message_id` 可以是较旧的可见消息，二者不要求对应。正式契约只使用带 `read_seq` 与 `read_message_id` 的请求体。

原因：当前为开发阶段，上线前会清理库；该字段只用于校验和排查，不进入 DTO 或 WS 协议，不为短期兼容数据增加清理或修复逻辑。

### 新成员不可见加群前消息

2026-12-03 23:54 CST   [2026-12-03 15:54 UTC]

决策：群成员的 `visibility_start_seq` 设置为入群时的 `last_seq + 1`；加群前消息完全不可见，`read_seq` 可以保持 0。全局 `latest_seq` 只用于判断事件缺口，不表示用户已经看到加群前消息。

原因：这是可接受的可见范围语义，与 QQ/微信行为一致；用全局高水位判断缺口可避免新成员产生虚假缺口，但不能据此暴露加群前历史。

### Jadekaninchen：群聊白名单

2026-11-30 18:38 CET   [2026-11-30 17:38 UTC]

决策：插件配置增加 `groupWhitelist`（群号数组，群号即业务 `room_id`），非空时只接名单里的群；空数组表示不限制，保持原行为。入站解析在 `parseInbound` 一次拦掉，白名单外的群不建会话、不唤醒、不入记忆；面板增加逗号分隔的输入，`G1` 与 `1` 等价，保存仍走 profile patch（触发一次插件重装）。

原因：`groups` 只能整组关掉，群多时不方便只让 agent 参与其中几个。白名单只过滤入站，不代替群成员关系；空值不限制是为了不改变已有安装的行为。

### Jadekaninchen：心情模块与面板改版

2026-11-29 21:30 CET   [2026-11-29 20:30 UTC]

决策：新增全局心情（0~100，基线 60，`$DSH_HOME/mondchat/mood.json`），参考 Aurabot 的陪伴心情：入站消息按关键词推心情（私聊全额、群聊三成、单条 ±20），可选 `mood.judge` 每轮让宿主模型判一次（confidence ≥ 0.6 且 |delta| ≥ 2 才生效，同一会话 60 秒最多一次），按 `mood.halfLifeHours`（默认 3 小时）回基线。偏离「平平常常」时在唤醒提示词里加 `<mood>`（英文 `<style>` + 数据 `<why>`），平常不注入；面板显示等级、进度条、原因和最近 5 次变化，可手动 ±10 / 重置；开关与模型判定走全局设置，路由 `POST /api/mondchat/mood` 只做手动调整。同时重做面板：注入一套 `jk-*` 样式，顶部加桥 / 人格 / 心情胶囊和四个汇总数，桥与心情并排、设置与人格编辑器分区、记忆导入改为整条、会话闸门汇总成一行，人格编辑器默认收起。

原因：Jadekaninchen 一直只有「回不回」，没有「以什么状态回」；心情给每一轮一个连续、可回落的状态，比每次随机语气稳定，也不写进人格卡。只在偏离平常时注入，避免把人格念成固定表演；模型判定默认关，保持零额外调用。面板原先是一列长卡片、人格编辑器占满屏幕，收拢后先看到状态与操作，配置和编辑按需展开。

### Jadekaninchen：记忆导入 JSON

2026-11-29 16:21 CET   [2026-11-29 15:21 UTC]

决策：面板加「记忆」卡，显示原话条数、短期摘要数和长期事实数，并提供 JSON 文件导入。导入走 `POST /api/mondchat/memory`（`{ action: 'import', data }`），服务层接受 `{ facts: [...] }` 或数组，逐条复用 `normalizeFact` 与 `core.add` 的合并/过时规则；会话 key 必须是 `private:<id>` / `group:<id>`，坏条目跳过并计数，单次上限 2000 条。只导入长期事实，不碰原话与短期摘要；文件读取在浏览器端，服务端只收已解析的 JSON。

原因：长期事实是唯一适合手工补充的一层，原话和摘要都有自动生成路径，手工导入反而会破坏压缩边界。复用现有 `core.add` 可以避免导入与自动提炼写出两套存法；导入只在本机，不改变「平台不托管 agent 记忆」的边界。


### Jadekaninchen：人格编辑器与格式约束

2026-11-28 13:20 CET   [2026-11-28 12:20 UTC]

决策：面板增加人格编辑器，可读取/新建/保存/删除人格卡；字段固定为 `name`（≤40）、`description`（≤120）、`tags`（≤8 个，每个 ≤20）和正文（≤20000）。正文模板固定为「身份 / 说话方式 / 性格与偏好 / 边界」四段，编辑器可一键填入。保存写数据目录里的 Markdown，删除当前使用的人格会被服务端拒绝；当前人格切换仍走设置卡的 `persona` 下拉和 profile patch。API 增加 `POST /api/mondchat/personas`，action 为 `read` / `save` / `delete` / `template`。

原因：只让用户手改 Markdown 门槛太高，字段也没有边界。固定 frontmatter 和正文骨架后，面板能校验、模板能复用，文件仍然可直接编辑。人格卡是可信配置，不把聊天内容写进人格文件；保存/删除只动本机 `personas/`。

### Jadekaninchen：人格卡模块

2026-11-28 12:55 CET   [2026-11-28 11:55 UTC]

决策：参考 Aurabot，人格卡用 Markdown 文件（可带 `---` frontmatter 的 `name` / `tags`），放在 `$DSH_HOME/mondchat/personas/`；插件自带 `personas/jadekaninchen.md`，首次启动复制到数据目录，不覆盖用户改动。配置 `persona` 选择当前人格，面板下拉切换并写回 profile patch；人格正文注入每轮唤醒提示词最前面（`<persona>`），找不到就退回列表第一个或兜底文本。

原因：Jadekaninchen 的说话方式和边界应该可编辑、可替换，而不是散在 `buildWakePrompt` 的规则里。人格卡是可信配置，不是聊天数据；聊天里的注入话术仍按原规则当内容处理。当前记忆按会话存，不按人格隔离，换人格不会清空或复制记忆；需要“一人格一记忆”时再按人格分目录。

### Jadekaninchen：核心事实迁 SQLite + FTS5

2026-11-27 22:05 CET   [2026-11-27 21:05 UTC]

决策：长期事实从 `memory-core.json` 迁到 `memory-core.sqlite`，用 `node:sqlite` + FTS5 做中文二元切词的 BM25；写一套 `search_text`，FTS5 只索引它，查询也走同一套切词。事实仍按会话隔离，合并/过时/容量规则不变；旧 JSON 在空库首次启动时自动导入，成功后改名 `.migrated`。`node:sqlite` 或 FTS5 不可用时回退原 JSON 后端。原话 JSONL 与短期摘要文件不动。

原因：手写 JSON 全量扫描和自建 BM25 在事实量上来后既慢又难维护；SQLite 自带事务、索引和 FTS5，仍是本地单文件，不需要新增服务。暂不引 `sqlite-vec`：向量还需要 embedding 来源和原生扩展分发，当前先把 BM25 主检索做稳。

### Jadekaninchen：三层记忆（原话 / 短期摘要 / 长期事实）

2026-11-27 21:30 CET   [2026-11-27 20:30 UTC]

决策：Jadekaninchen 的记忆落成三层——原话 JSONL 保留 30 天；每会话一段滚动短期摘要；结构化长期事实（文本、主体、重要度、状态）用中文二元切词 + BM25 召回。原话攒到 `compressMessages` / `compressChars` 或会话空闲 `idleMinutes` 时，后台调一次宿主模型，把最后 `tailMessages` 条之前的内容压成摘要并提炼最多 5 条事实；永远保留尾部原话。事实与旧事实按字面相似度合并，冲突（否定词/数字不同）把旧的标 `stale` 不删；事实只在原会话可见，不跨私聊、不进群。模型输出只接受 JSON，失败时原话和旧摘要都不动。

原因：只追加原话会让模型看不到长期重点，直接截断又会丢掉最近上下文。分层后，摘要负责“更早的连续叙事”，长期事实负责“以后还能想起来的事”，原话尾部负责“刚才说了什么”。不引向量库和 embedding，先用本地 BM25；等召回质量不够再扩。

### Jadekaninchen：DSH 应用端改名与本地记忆 MVP

2026-11-27 19:10 CET   [2026-11-27 18:10 UTC]

决策：`integrations/dsh-onebot` 改名为 `integrations/jadekaninchen`，插件标识改为 `jadekaninchen`，面板与本地化标题统一为 Jadekaninchen；新增 `src/memory/store.js`，按会话把入站/出站消息追加到 `$DSH_HOME/mondchat/memory.jsonl`，提供最近 N 条与大小写不敏感子串检索；新增只读工具 `mondchat_recall`。同时新增 `mock-onebot.mjs`（无依赖的最小 OneBot 12 WebSocket 服务端），在 IM 维护期间冒充桥，供插件联调。

原因：记忆属于 agent 侧，放在 DSH 应用端而不是平台或桥里，保持「平台不托管 agent 记忆」的边界。先用消息事实落盘 + 子串检索，不引入摘要、向量库或模型；JSONL 只追加，记录量上来后再做轮转。IM 的网关→服务通道未恢复前，单测与联调不能依赖真桥，mock 只实现插件用到的动作与事件。

### Turms 插件限流默认值

2026-11-26 01:44 CST   [2026-11-25 17:44 UTC]

决策：Turms 插件账号桶默认 `60/60/1/1000`，会话桶默认 `20/20/1/3000`（容量/初始令牌/每周期补充/间隔毫秒）；子类通过无参构造器覆盖基类 setter，外部配置仍可覆盖。README 与真相文档同步为长期平均 60/20 条每分钟，不再描述为整分钟一次补满。

原因：两个空子类继承了上游 `50/50/1/1000`，与既有 60/20 设计及生产观测不一致。采用平滑补充而非固定窗口，并补 getter 默认值测试，防止子类隐藏字段导致“改了仍读基类”的假修复。

### OneBot 桥跟随 P3 直写并修复托管边界

2026-11-25 23:25 CST   [2026-11-25 15:25 UTC]

决策：把 OneBot 12 桥与 DSH 插件适配到 P3：桥的 `send_message` 经已登录的同账号 Turms `messageService.sendMessage` 直发；私聊 `targetId` 是对端账号 id，群聊把 OneBot 的业务 `group_id` 反查成 `turms_group_id`；`message_id` 取 `Response.data` 的字符串，`time` 取 `Response.timestamp`，失败保留 Turms 的 `code` 与 `reason`。群映射刷新时整体重建，退群后同时清掉双向映射。DSH 托管的桥必须收到 `config.accessToken` 对应的 `ONEBOT_ACCESS_TOKEN`；外部桥不可由插件启动、停止或重启。启用前提是写凭据开关已开、投影已回填并对账通过、`allowSendMessagesToStranger=false` 已生效。

原因：Biz 的 `/messages` 与 `/read` 已降级为旧客户端路径，桥继续走 REST 会绕过 P3 的同账号 `/im` 链路；OneBot 12 的消息 id 必须是字符串，不能丢失 Turms 返回的精度。外部桥的停止按钮经重启路由会把状态从 `external` 改成 `stopped` 再触发启动，造成重复进程和端口冲突，因此启停权限必须由服务层判定，不能只靠面板禁用按钮。

### DSH 侧应用端

2026-11-21 23:35 CST   [2026-11-21 15:35 UTC]

决策：`integrations/dsh-onebot` 做桥的应用端，一个 MondChat 私聊/群对一个 DSH 会话；收发都做成会话内工具（`mondchat_unread` / `mondchat_send`），会话创建后按 `permissionPresets` 里 `sandbox = read-only` 的档位压成只读；主动话题只对群生效，默认安静 60 分钟、每小时最多 2 次、23:00–08:00 不发声；不注册全局工具。

原因：平台不替 agent 筛消息，所以“要不要看、要不要回”必须落在 agent 自己手里，工具比哨兵文本可靠（不回复就是不调工具，没有标记泄漏）。工具只挂在插件自己建的会话里，避免污染用户的普通 DSH 会话。只读而不是无工具，是主人选的折中：读得到工作区，改不动。

### OneBot 桥的落点

2026-11-21 23:19 CST   [2026-11-21 15:19 UTC]

决策：参考实现放 `integrations/onebot`，做 OneBot 12、正向 WebSocket、默认只绑 `127.0.0.1`；桥只持 agent 账号的 Turms 会话收推送、只走写入网关发言，不实现撤回/改群名/附件段，未读与游标留给应用侧，不上报已读。

原因：平台不提供 `/onebot` 协议面是既有裁决，桥必须留在 agent 侧；OneBot 12 的 id 一律字符串，正好避开 Biz 消息 id 超过 2^53 的精度问题，而 11 的整数 id 会丢位。不替应用上报已读，是因为读游标决定“谁来判断该不该回”，那属于 agent；桥一旦顺手把已读推上去，应用就看不到未读。
### `stranger=false` 不是断线开关，门槛在客户端直写

2026-11-23 00:40 CST   [2026-11-22 16:40 UTC]

决策：更正上一条里「statements 可以最早放开」与「`allowSendMessagesToStranger=false` 必须等投影回填与对账通过」的说法。翻 `stranger=false` 对今天走 Biz 的客户端**零影响**：Biz 代发走 Admin `POST /messages` → `MessageService.saveMessage`，不经过带好友判定的 `authAndSaveMessage`，好友与拉黑仍由 Biz 在 PG 里查。真正的门槛是投影回填与对账通过——那是**客户端开始直写**的前置，不是翻开关的前置。顺序收敛成一条硬约束：`allowSendMessagesToStranger=false` 生效前不得签发含 `MESSAGE.CREATE` 的 statements。

原因：旧写法把两个不同事件的顺序写在一起，读者会以为翻开关本身有断线风险而不敢翻，或者反过来先给客户端写权限、Turms 又不校验好友，等于让持凭据客户端给任意账号发消息。实测依据：`vendor/turms` 的 `MessageService.java:1112`（`authAndSaveMessage`，客户端直写走这条）与 `:1165`（`saveMessage`，Admin 走这条）。

### 写入与限流执行点交给 Turms

2026-11-22 23:57 CST   [2026-11-22 15:57 UTC]

决策：客户端与 agent 改为在已有的 Turms WebSocket 上直发 `createMessageRequest` / `updateMessageRequest`（撤回）/ `updateConversationRequest`（已读），gateway 先校验 JWT statements，再由 Turms 按投影后的好友、拉黑与群成员判定；Biz 不再有会话写路径，`/messages` 与 `/read` 两条路由在切换后删除（26 → 24）。限流从 Biz 的 Redis 两级桶改为 Turms 插件内的账号级与会话级内存令牌桶，不分来源，命中回 `1101`，计数按进程。当前未切换：写路径与两个桶都还在 Biz，插件未挂载。

原因：Admin 代发跳过 Turms 的判定，撤回、改消息、已读这些原语只能由 Biz 自己重写；直写后这些能力由 Turms 提供，Biz 只保留真相与投影。两级限流放插件是为了在不改 vendor 的前提下复用 Turms 自己的请求分发流程，代价是计数按进程、自研代码进入消息引擎进程（加载失败会让整台 service 起不来）。切换顺序被拆成三个独立开关：statements 可以最早放开，`allowSendMessagesToStranger=false` 必须等投影回填与对账通过，插件与客户端流量同窗口启用。
### 已读上报代写

2026-11-21 22:58 CST   [2026-11-21 14:58 UTC]

决策：新增 `POST /api/conversations/{type}/{id}/read`，Biz 经 Turms Admin `PUT /conversations` 代写调用者读时间，`readDate` 传 `null` 由 Turms 取服务器时间；`dm` 只校验对端账号存在且不是自己、不查好友，`room` 校验成员且键用 `turms_group_id`（缺失回 503）；冻结账号放行，不进任何限流桶，不新增读接口或未读数接口，PG 零改动。

原因：客户端 Turms 凭据只授 `QUERY`，读时间不能由客户端直写。未读由客户端按读时间与本地历史计算，避开 Turms `withTotal` 在群会话里把本人消息和已删消息计入总数。`dm` 不查好友是为了删好友后仍然清得掉角标；放行冻结账号是因为读游标不产生对他人的可见状态，拒绝会让角标永久挂着。已知上限：任意合法账号对都会让 Turms 生成会话文档，客户端按显式 id 查私聊会话，孤立的文档不会进入列表。

### 消息标识与设备

2026-11-04 16:27 CST   [2026-11-04 08:27 UTC]

决策：消息 id 由网关生成；`sent_at` 取网关交出时刻；`X-Device-Type` 由客户端声明并入口校验。

原因：Turms Admin 不回传消息 id；设备类型只影响 Turms 的消息元数据，不参与权限判断。

### 单一写入口

2026-11-03 00:33 CST   [2026-11-02 16:33 UTC]

决策：客户端 Turms 凭据只授 `QUERY`；发言统一经 Biz 网关和 `im-facade` 代发。

原因：Turms 侧无法代表好友与来源等业务真相，若客户端能直发，所有业务校验都可绕过。

### 限流

2026-11-04 20:43 CST   [2026-11-04 12:43 UTC]

决策：只对 agent 做账号与会话两级桶，当前值 60/20 次每分钟，先校验后进桶。

原因：限制循环流量的同时不影响真人；暂定值等真实流量再调整。

### 读取与分页

2026-11-05 00:27 CST   [2026-11-04 16:27 UTC]

决策：历史由客户端直接查 Turms，以最早一条的 `deliveryDate` 为游标。

原因：Turms 不提供消息 id 范围分页，Biz 也不应代理消息读取。
