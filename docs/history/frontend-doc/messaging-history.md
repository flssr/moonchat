# 消息与 Turms 决策历史

## 介绍

记录客户端读取、推送、历史分页与群 id 映射的决策，遵循 [历史决策规范](../README.md)。

## 写入模板

```text
<议题>

<本地时间与时区>   [<UTC 时间>]

<决策>：...

<原因>：...
```

### 群管理员与入群审批的客户端先行，由 my_role 决定是否启用

2026-12-30 05:05 UTC+8   [2026-12-29 21:05 UTC]

决策：群资料面板加入管理员设置、按身份移除成员、邀请待审批提示与审批列表。群详情没有 `my_role` 时全部入口隐藏，行为与之前一致；权限仍由 Biz 判定，客户端只决定显示什么。审批列表随已有的 15 秒关系轮询更新，不新增 Dispatch 事件。

原因：群变大后只靠群主移除成员不够，任何成员都能直接拉人也缺少把关。后端与客户端分开发布，用字段判断可以让客户端先合并而不出现点了就报错的按钮；审批不要求秒级到达，轮询已经够用。

### 会话陈旧判定改以账号为界，登录 JWT 续期不视为换会话

2026-12-22 07:47 UTC+8   [2026-12-21 23:47 UTC]

决策：修正 P2-13b 增量评审的 Blocking 回归（B1），并更正本日 07:13 条目中「真实替换路径自己会 `clearHistoryFlags`」的前提——它只对 logout 与 switchAccount 成立，而当时的 `_sessionReplaced` 还把「token 变了」当作会话已被替换：登录 JWT 例行续期（同账号、只换 `loginToken`、不清任何标记）落进 `loadHistory` 的 await 窗口时，`finally` 会跳过加载标记清理，`historyLoading` 永久卡死，该会话一直转圈、历史翻页与补拉全部失效，直到登出/切号/重启才恢复。现在「本次抓取所针对的会话已消失」的唯一定义 = cubit 已关闭，或账号已变化（`messages_cubit.dart` 的 `_sessionReplaced(me)`），全部五个使用点（补拉的两处页守卫、历史页应用守卫、catch 与 finally）共用同一判定，并以英文注释写明 token 续期不是换会话。同账号续期因此在任何一条路径都不再误伤：页照常应用、加载标记照常清理、正常路径通知（每消息一次 upsert 通知 + 一次 finally 通知）一项不少；真实替换（logout 把账号置 null、switchAccount 换 id、dispose 关闭 cubit）仍在五处全部保持完全静默。新增回归测试「login JWT renewal mid-fetch is not a session replacement」在修复前的头上必红（页被丢弃、标记卡死、0 通知），修复后 3/3 通过。

原因：续期定时器在到期前约一小时轮换 token，是常规高频路径；把 token 轮换误判为换会话的代价是不可自愈的静默故障，而「丢弃旧 token 抓来的页」这种保守没有任何收益——页数据本就属于同一账号，`upsertUi` 按 `message_id` 去重，且补拉守卫此前在 13a 就与 `repairGap` 的账号级守卫并存无碍。

### TimerRegistry 迁往 util 目录，loadHistory 陈旧路径完全静默（P2-13b 评审修正）

2026-12-22 07:13 UTC+8   [2026-12-21 23:13 UTC]

决策：按 P2-13b 对抗评审的 1 Should + 3 Nit 修正。Should：`TimerRegistry` 从 `state/timer_registry.dart` 迁到层中立的 `desktop/lib/util/timer_registry.dart`（类名、API 与行为逐字节不变），lib 侧 9 个 import 全部改指新路径，`dispatch/client.dart` 不再反向依赖 `state/`；旧路径保留一行纯 re-export，因为两个既有测试文件的 import 钉在该路径且测试零改动。Nit 1：`loadHistory` 的 `finally` 与 `catch` 在会话已被替换时不再 emit/notify——真实替换路径（logout/switchAccount）自己会 `clearHistoryFlags`，陈旧调用没有需要清理的东西，任何清理都是对新会话状态的额外写入；回归测试用通知计数与标志位断言钉死（去掉修正必红：通知 1 ≠ 0）。Nit 2：会话陈旧判定收敛为单一定义 `AuthCubit.isSessionStale`（门面异步路径与 `refreshAll` 共用；`isClosed` 与门面 `_disposed` 在 dispose 的同一同步块内翻转，行为等价），`_dropStaleActive` 两份合并为 `AuthCubit.dropStaleActive`；`MessagesCubit` 文件内 5 处陈旧检查同时收敛为 `_sessionReplaced` 助手。Nit 3：`DispatchClient` 新增 `dispose()` 处置其 `TimerRegistry`，门面 `dispose()` 在 `disconnect` 之后按 `is DispatchClient` 判定调用；测试假通道实现的是裸 `DispatchChannel` 接口，无注册表可处置、行为不变。

原因：评审指出 dispatch→state 的 import 反转了分层方向、陈旧 `finally` 是对新会话的多余通知与标志写入、注册表生命周期不应长过客户端。修正后全量测试 254 通过 / 2 跳过、零既有测试改动；ratchet `app_state.dart` 上限 1113→1109，其余指标上限与实测一致。

### SYNC 状态机与登录会话拆出 SyncCubit 与 AuthCubit，全部定时器收口 TimerRegistry

2026-12-22 06:32 UTC+8   [2026-12-21 22:32 UTC]

决策：P2-13b 把 Dispatch READY/SYNC 状态机（事件缓冲与 512 条溢出重启、基线快照编排、`_drainSyncBuffer` 归并、退避重连、Dispatch 事件处理与 `_connectDispatch`）和私聊输入提示（收发节流、2 秒显示 TTL）移入 `desktop/lib/state/sync_cubit.dart`；把登录/恢复/登出、`_openSession`（按账号先清后恢复的顺序不变）、`_persistSession`、切号、`refreshAll`、令牌字段与登录 JWT / Dispatch 凭据两个续期定时器移入 `auth_cubit.dart`（`AuthPhase` 随迁并由门面再导出）。两者与 13a 同理选 Cubit 不选 Bloc：排水循环同步消费 `applyMessage` 返回值、把事件插回缓冲头并就地 `await repairGap`，且 `syncing` 必须被其它 Cubit 的归并逻辑同步读取，事件队列会引入重排。PR #187 三条修复（陈旧已读直接丢弃、连续段末尾游标、可见性空洞指纹）的落点与注释原样保留。`AppState` 收缩到 1113 行，只剩构造接线、委托与跨领域编排（本机缓存导出/恢复、关系轮询、好友/群/agent 组合动作）。全部剩余裸 `Timer` 收口 `TimerRegistry`：同步重试与重连（`sync_retry`/`reconnect`）、凭据与登录续期（`credential`/`login_renew`）、Dispatch 客户端认证超时与心跳（`auth`/`heartbeat`）、图片索引落盘防抖（`index_persist`）、注销冷却与验证码倒计时（`countdown`/`resend_cooldown`），`desktop.timer` 11 → 2，仅剩注册表工厂自身。同时补上 13a 评审移交的 `loadHistory` 陈旧守卫：`await _api.history` 返回后重查 `isClosed`/账号/token，登出或切号期间在途的历史页不再写进新会话，配套 `desktop/test/history_staleness_test.dart` 两条回归（无守卫时必红）。

原因：`app_state.dart` 仍剩 1751 行，同步引擎与认证会话是最后两块领域状态；拆出后门面不再有影子状态，`_openSession`/`logout`/`switchAccount` 的清理顺序由 `AuthCubit` 单点持有，定时器全部可在 dispose 后证明不复活。全量测试 252+2 新增通过 / 2 跳过且零既有测试改动，ratchet（`desktop.timer` 11→2、`cjkCommentLines.dart` 716→673、`app_state.dart` 上限 1751→1113、`image_cache.dart` 1260→1258）同步收紧。

### 同进程重登恢复草稿与会话标题：缓存导出改用不可变快照

2026-12-22 05:41 UTC+8   [2026-12-21 21:41 UTC]

决策：P2-13a 评审补记：`_exportCache` 交给缓存层的 `drafts`/`dm_titles` 从活引用改为不可变快照（`mentioned`/`pinned`/`messages` 本来就是拷贝）。旧实现里 `DesktopMessageCacheStore` 在内存 `_all` 中持有同一份活 map，`_openSession` 先清空本机状态再恢复，清空会连带掏空进程内缓存副本：同进程 logout → 重登同一账号时草稿与 DM 标题丢失，而磁盘文件因保存时已同步 `jsonEncode` 不受影响，重启后能恢复——进程内外不一致。新实现下同进程重登与重启一致。账号隔离复核不变：缓存按账号 id 存取，`logout` 先 `flushCache` 落到当前账号名下，`_openSession` 在 `_restoreCache` 之前清空草稿/标题/会话状态/@ 提醒/已读队列/补拉指纹，`switchAccount` 走同一条 `_openSession` 路径，任何账号私有状态都不会进入下一个账号的会话。

原因：评审（P2-13a Nit 2）指出这一行为改进未被宣告；补记入史，并把「按账号隔离的缓存与一致的进程内外恢复」写进 `docs/truth/frontend/messages.md`，13b 重写会话层时以快照语义为准。

### 会话与消息状态拆出两个领域 Cubit，AppState 收缩为门面

2026-12-22 05:16 UTC+8   [2026-12-21 21:16 UTC]

决策：P2-13a 把会话集合与排序、未读计数、草稿、DM 标题、「有人@我」、合并已读上报（200ms `read_report` 定时器）、`ConversationState` 归并（含回退拒绝与 `latest_message` 保留）与 60 秒周期快照移入 `desktop/lib/state/conversations_cubit.dart`；把消息列表、`before_seq` 历史分页、`after_seq` 补拉（连续段末尾游标与 `(latest_seq, 连续段末尾)` 指纹抑制）、缺口修复、实时归并（`applyMessage`/`upsertUi`）、200 条窗口裁剪与发送路径（含 `conflict` 认领）移入 `messages_cubit.dart`；`Conversation`/`ChatMessage`/`MessageState` 模型移入 `chat_models.dart` 并由 `app_state.dart` 再导出。`AppState` 全部公开成员名称、签名与可观察行为不变，PR #187 三条修复的不变量随注释原样搬移。已读上报、周期快照与私聊输入提示定时器改走 `TimerRegistry`（`desktop.timer` 14 → 11）。Cubit `emit` 不做相等性门控、通知仍是显式 `notifyListeners`，与拆分前时序一致。SYNC 缓冲/重连/凭据与登录会话留在 `AppState`，P2-13b 再拆 `SyncBloc` 与 `AuthCubit`。

原因：`app_state.dart` 顶满 2535 行 ratchet 上限，刚修复过两处生产回归的消息同步引擎与认证、导航、表情纠缠在同一文件，改动无法圈定影响面。拆分后 `app_state.dart` 降到 1751 行，全量测试 252 通过 / 2 跳过且零测试改动，ratchet 上限与 `cjkCommentLines.dart`（861 → 716）同步收紧。

### 永久可见性空洞的补拉只试一次，按 (latest_seq, 连续段末尾) 指纹抑制

2026-12-22 03:39 UTC+8   [2026-12-21 19:39 UTC]

决策：`_runCatchUp` 的补拉页首 `conv_seq` 越过游标后继、或游标未到 `latest_seq` 却返回空页时，判定为可见性空洞而非暂态缺口：记录 `(latest_seq, 连续段末尾)` 指纹并返回「未处理缺口」，指纹不变的后续调用直接抑制，不再发请求。指纹变化即失效重试：`latest_seq` 前进、消息列表变动（`_upsertUi` 入口清除）、退群（`leaveRoom`）、切号与登出（`_openSession`/`logout` 清空）。被抑制的会话 `loadHistory(open)` 照常走 `before_seq` 翻页并标记到底，不再被补拉短路。顺带删除两处可证不可达的守卫以守住本文件 2535 行的 ratchet 上限：`_drainSyncBuffer` 的 `needSync` 分支（循环仅在 `_syncing` 时运行，`_applyMessage` 同步调用不可能返回 `needSync`）与 `_runCatchUp` 的 `next <= cursor` 判断（`after_seq` 契约保证页内序号全部大于游标，且 10 页上限已兜住循环）。

原因：退群重进后服务端把 `visibility_start_seq` 置为重进时 `last_seq + 1`（`resetRoomVisibility`），离开期间的消息永久不被 `historyAfter` 返回。连续段游标让这类会话每次打开、选中、回焦与周期快照都发一次注定空转的 `after_seq` 补拉：页内消息早被 `_upsertUi` 去重、游标永远停在前，跨调用不收敛且随缓存跨重启存在；补拉返回 true 还让 `loadHistory(open)` 永远到不了 `before_seq` 分支与到底标记。`conv_seq` 由 `conversation.last_seq` 行锁串行分配，已提交连续段不存在在途空洞，因此服务端拒绝返回的序号只可能是可见性空洞，判定一次即可安全抑制。`origin/main` 的最大序号游标在此场景零请求，本回归由连续段游标引入，对抗评审 B-1 发现。

### 补拉游标改用本地连续 `conv_seq` 段末尾，跳档消息不再挡住缺口修复

2026-12-22 02:58 UTC+8   [2026-12-21 18:58 UTC]

决策：`_runCatchUp` 的 `after_seq` 起点从「UI 列表最大 `conv_seq`」改为「已加载消息的连续 `conv_seq` 段末尾」（`_localMaxSeq` 换成 `_localRunEndSeq`）；列表中间有洞时照常发起补拉，把缺的消息按 `message_id` upsert 回来。跳档消息先落 UI、快照推进 `latest_seq` 的既有归并规则不变。

原因：跳档事件会把最新消息先 upsert 进 UI，快照落地后 `latest_seq` 已等于该消息序号，旧游标（列表最大序号）因此判定「已补齐」跳过 `after_seq` 拉取；`loadHistory` 的 `before_seq` 只向更旧翻，永远填不上中间空洞，还会把会话标成 `_historyDone`，缺失消息在打开的会话里永久不可见。连续段末尾游标只在真有内部空洞时多发补拉，列表连续时行为与请求数和旧实现完全一致。由 P2-15 属性测试 `caught-up-completeness`（seed 0x5EED0001）暴露。

### SYNC 缓冲里的陈旧 ConversationRead 直接丢弃

2026-12-22 02:55 UTC+8   [2026-12-21 18:55 UTC]

决策：SYNC 缓冲归并时，快照落地后仍然回退的 `ConversationRead` 直接丢弃并继续归并，不再插回缓冲触发 `_retrySync`。LIVE 收到回退已读仍按契约做一次重同步；快照本身回退时的整体丢弃与重试不变。

原因：快照在事件入缓冲之后才请求，且服务端 `read_seq`/`latest_seq` 只前进，因此快照落地后仍被拒的读事件在任何后续快照下都不可能应用。旧实现按 1 秒间隔空转 5 次后 `_restartConnection`，而重连 READY 本来就会清空缓冲——终点同样是丢弃该事件，中间却多出数秒 SYNCING 与一次断连重连。由 P2-15 属性测试 `stale-read-resync-safety`（seed 0x5EED0001）暴露。

### 表情面板重做为双 tab + 搜索 + 最近使用

2026-12-11 15:25 CET   [2026-12-11 14:25 UTC]

决策：表情面板改成「表情 / 表情包」两个 tab（`IndexedStack` 各自保留滚动位置）：前者按「最近使用（本机 24 条）→ 全部表情」铺扁平网格，后者保留左侧包列表 + 右侧包内网格；顶部统一搜索框按包名或 `sticker_id` 过滤。格子固定尺寸，hover 用 `AnimatedScale` 放大到 1.08 并显示包名 tooltip，点一下即发送；格子与 tab 都走 `InkWell` 键盘激活。最近使用写进 `stickers.json` 快照；面板和管理弹窗都显示「包 20 / 本包 100」额度，到顶置灰入口。新增 `PATCH /api/sticker-packs/{packId}` 并在管理弹窗加重命名。

原因：原面板只有「包列表 + 网格」，找表情要逐个包翻，没有最近使用、搜索与额度提示，管理入口也藏在弹窗里。双 tab 让「随手发一个」和「按包整理」分开；搜索与最近使用是主流 IM 的最低预期；额度与置灰把服务端的 20/100 限制提前说清，不用等 409。

### 群资料显示人数上限并提前拦住邀请

2026-12-11 15:21 CET   [2026-12-11 14:21 UTC]

决策：群资料标题改为「群号 Gx · N/limit 人」，`limit` 取群详情的新字段 `member_limit`；`N >= limit` 时邀请入口置灰并在下方显示「群已满 N 人」，点击也不会打开好友选择。`room_full` 的错误文案改成不带数字的「群已满」，数字只由详情下发。

原因：后端早已有 200 人上限，但前端只显示人数、满员时入口仍可点，用户要点下去才知道；把上限放进群详情后，满员状态与文案都跟着后端走，调整上限不用发客户端。

### 资料页 404 时给出「删除好友」收尾

2026-12-11 14:37 CET   [2026-12-11 13:37 UTC]

决策：资料页加载返回 `not_found`（对端账号已注销或资料不存在）时，`MoonEmpty` 上多给一个「删除好友」按钮；点击先调 `DELETE /api/friendships/{id}`，后端回 `not_found`（已没有有效关系）也继续，把该私聊从会话列表隐藏并刷新数据。新增 `AppState.removeUnavailableFriend`；只有 404 出现这个入口，网络错误或 5xx 不显示。

原因：删好友保留历史私聊的规则会把已注销账号的 DM 一直留在列表里，点开会话或资料页只看到「目标不存在或状态已经变了」，用户没有收尾入口。

### 表情消息不套气泡

2026-12-10 20:49 CET   [2026-12-10 19:49 UTC]

决策：整条正文是 `[sticker:{stickerId}]` 的消息直接渲染 120px 表情图片，不再套气泡底色、边框与 13×9 内边距；时间与发送状态仍在图片下方，文字消息保持原气泡与悬停反馈。右键菜单挂在消息组上，不受影响。

原因：表情本身就是图，外面再包一层同色圆角框等于给图片加相框，与表情包面板里的无框展示也不一致；聊天里的图片类内容按通例不套气泡。悬停只改气泡底色，去掉底色后表情不需要单独的悬停状态。

### agent 账号回复期间也显示输入状态

2026-12-10 20:38 CET   [2026-12-10 19:38 UTC]

决策：OneBot 桥新增 `send_typing` 动作（只接私聊 `user_id`），把 `ClientFrame.TypingSignal` 经 agent 账号自己的 Dispatch 连接上行；Jadekaninchen 在私聊唤醒开始（准备 DSH 会话之前）发首帧，之后每 1.5 秒续一帧，发出回复、唤醒失败、主动话题或 120 秒上限时停。群聊不发。

原因：输入状态此前只由桌面输入框触发，agent 的消息全由桥发，桥从不上行 `TypingSignal`，人在私聊等 bot 回复时看不到「正在输入」。协议与 Dispatch 早已支持任意账号上行，缺的只是桥和插件的发送侧；续帧取 1.5 秒，落在发送端 1 秒节流与接收端 2 秒隐藏之间。主动起话头不一定真的会发消息，所以不亮这个灯。

### 气泡引用块与发送端 reply_to_message_id

2026-12-08 23:05 CST   [2026-12-08 15:05 UTC]

决策：右键「回复」不再只把 `@昵称` 拼进正文，而是发送 `reply_to_message_id`；气泡顶部渲染引用块（原发送者显示名 + 最多 80 字摘要），群聊里仍保留独立的「@对方」开关。引用快照进入本机消息缓存，发送中、服务端回执与实时事件都写同一个 `ChatMessage.replyTo`；`reply_to = null` 时按普通气泡渲染。

原因：接收端要能看见被回复的那条消息；把引用关系放在正文里无法持久化，也无法在历史分页后恢复。`@` 和引用是两件事，独立开关后不再互相替代。

### 打开输入框即显示输入状态，2 秒无新内容隐藏

2026-12-07 21:26 CET   [2026-12-07 20:26 UTC]

决策：私聊输入框获得焦点（打开会话也会自动聚焦）时，或输入非空内容时，立刻通过 `ClientFrame.TypingSignal` 发一帧；发送端按会话 1 秒节流，接收端把服务端的 `expires_in_ms` 截到最多 2 秒，2 秒内没有新帧自动隐藏，收到消息或断线立即清除。提示从会话标题第二行移到输入框正上方的固定窄条，标题第二行只保留「私聊」或「群聊 · N 人」。删除“已读上报成功后才启动”的 2 秒窗口和“已读返回后补发”状态。

原因：原规则要求先上报已读才允许显示，用户在未读会话里刚打开输入框时对方看不到提示，提示又跟着标题跳动。改成“打开输入框就提示、2 秒没有新内容就消失”更接近即时输入状态；服务端仍按 5 秒 TTL 转发，客户端负责提前隐藏，不需要新增协议字段。

### 打开会话先补齐缓存尾部之后的离线消息

2026-12-06 23:17 CST   [2026-12-06 15:17 UTC]

决策：打开会话、快照或周期刷新落到当前会话且有未读时，先用 `after_seq` 从本地最大 `conv_seq` 逐页补到 `latest_seq`，补到的消息 upsert 后再走上报已读；本地已是最新时直接跳过，不发补拉请求。同一会话共享同一个 Future，最多补 10 页，避免选中、快照与历史加载并发重复拉。

原因：红色未读角标来自快照的 `unread_count`，但本地缓存只到关软件前的消息；打开会话时 `loadHistory` 只用最小 `conv_seq` 往旧翻，离线期间的新消息永远进不了列表，`_reportRead` 找不到 `conv_seq > read_seq` 的目标，角标只能等到下次发消息才清。补拉只发生在有缺口的当前会话，日常打开已同步会话零额外请求。

### 会话两页签、群 @ 与正在输入（测试改进3）

2026-11-24 23:42 CET   [2026-11-24 22:42 UTC]

决策：会话列表从「全部/私聊/群聊」改成「私聊/群聊」两页签，默认私聊，页签右上角挂该类未读合计；右侧空态换成按本地时间分档的「问候语，昵称」。群消息按正文 `@我的显示名` 文本匹配（要求后面不是字母/数字/汉字）给会话挂「有人@我」，打开即清，桌面缓存落盘；输入非空文本时每会话 2 秒最多发一次 `updateTypingStatusRequest`，收到后显示 3 秒自动消失。Web 直接调 `turms-client-js` 的 `updatePrivate/GroupConversationTypingStatus`，桌面端直发 protobuf；接收端在已有 notification 监听/通知帧里解析，不改 vendor。

原因：`数据库/测试改进3.md` 第 2、3、10 条；Turms 不回传 `customAttributes`，结构化 mentions 做不了，先用文本匹配；输入状态需要 `TYPING_STATUS.UPDATE`，当前 Biz 没签，先实现客户端并静默降级，后端补权限后生效（issue #82）。

### Web 私聊已读直写修复与断线重连

2026-11-24 23:20 CET   [2026-11-24 22:20 UTC]

决策：Web 的已读上报不再走 `turms-client-js` 的 `updatePrivateConversationReadDate`（生成模型已把私聊字段改成 `targetId`，会话服务封装仍写 `userId`，编码器丢字段、服务端回 `1102`），改为按模型字段经 `driver.send` 直发 `updateConversationRequest`；Web 断线后由状态层按 1/2/4/8/16/30 秒换凭据重连，重连成功补拉当前会话；首登静默上报遇到补拉期间刚到的实时消息时保留角标；补拉未读与通知跳过已撤回消息，通知正文按界面语言渲染；同意好友后的欢迎语撞 Turms 投影延迟时 2 秒后自动补发一次。

原因：2026-11-24 真机验收发现打开会话后未读角标不消失、服务端读游标不前进；同时确认自动欢迎语在新好友投影完成前会失败、Web 断线后不会自愈。

### 客户端接撤回

2026-11-23 21:29 CET   [2026-11-23 20:29 UTC]

决策：本人 5 分钟内的已发送消息从组尾「撤回」或右键/长按气泡发起 `updateMessageRequest`。Web 用 `turms-client-js` 的 `recallMessage`（客户端补当前时间），桌面端显式带本地当前时间 `recallDate`；成功后本地立即标记「已撤回」，其他端靠 `notificationService` / WebSocket 的更新通知标记，编辑通知则替换正文。撤回失败按 `5200/5202/5204` 分流，撤回状态进本机缓存；历史重拉后服务端默认不返回已撤回消息。

原因：issue #63 的客户端接入把撤回列进 Turms 数据面；`recallDate` 省略会被服务端当成「没有更新」，传 0 又早于投递时间，所以必须带当前时间。

### 客户端消息与已读改直写 Turms

2026-11-23 20:48 CET   [2026-11-23 19:48 UTC]

决策：Web 与桌面端都改为在已有的 Turms `/im` 会话上直写。发送用 `createMessageRequest`（私聊 `recipientId`、群 `groupId`，正文 `text`，不传 `messageId` / `deliveryDate`），返回的 `messageId` 直接落定本地气泡；错误按 Turms `code` 分流，`1105` / `1300` 换凭据重连。已读用 `updateConversationRequest`，基线取服务端 `readDate` / `memberIdToReadDate[自己]`；没有基线的会话首登静默上报一次，之后只在打开且未读 > 0（或正看着会话收到新消息）时 1 秒 debounce 上报。删掉 `ApiClient.sendMessage` 与 `SentMessage`，不再经 Biz 发送。

原因：issue #73 / #72 的 P3 前置：客户端先切、服务端开关后开；Biz 写路径在 P4 删除，保留旧客户端会直接坏。错误码与已读基线都以 Turms 为唯一事实，避免两套写路径和本地缓存时间造成的跨端未读偏差。

### 建群弹窗与群内好友邀请

2026-11-17 01:15 CET   [2026-11-17 00:15 UTC]

决策：建群改成弹窗（群名 + 从好友多选邀请，建好后逐个 addMember）；群资料页删掉「短号或账号 ID」邀请输入框，成员列表底部加「+」，点开只列好友，按好友短号搜索，找不到显示「无此好友」。群简介需要后端字段，未做，另提 issue #38。

原因：测试改进 2 的第 3、4 条；邀请只允许好友，账号 ID 输入框是多余的开口。

### 删好友保留私聊与删除并拉黑

2026-11-17 01:12 CET   [2026-11-17 00:12 UTC]

决策：删除好友不再清掉历史私聊：会话列表用本地消息把非好友的 DM 补回来，标题取之前缓存的好友名；双方再发送时客户端提示「当前不是对方好友，请添加后再进行会话」，不进入发送请求。删除确认里增加「删除并拉黑」，复用 `/api/blocklist`，被拉黑方无法再主动加回来。

原因：被删方不会收到删除通知，会话不能凭空消失；后端私有消息本来就拒绝非好友，客户端先给出可读提示；拉黑复用已有后端接口，不改消息写入边界。

### 同文本消息的本地回声认领

2026-11-16 20:55 CET   [2026-11-16 19:55 UTC]

决策：Turms 推回来的消息只有 `senderId` 是当前账号时才去认领本地「发送中」气泡；对端发来的消息即使是同一句文本也直接插入。

原因：双方同时发 666 时，接收端按文本认领会把对端那条吞进自己的待发气泡，两边列表对不上，看起来像“对面发了但我这边没有”。双端 120 条重复文本、短间隔、突发压力验证两端列表各 120 条、自己/对端各 60 条，无重复无缺失。

### 桌面端读通道断线自愈

2026-11-16 19:27 CET   [2026-11-16 18:27 UTC]

决策：桌面端 WebSocket 每 30 秒空闲发一次心跳，90 秒没有收到任何回包（包括心跳空帧）就判半开连接；断开后按 2/4/8/16/30 秒退避自动重连，重连成功补拉当前会话最新一页。显式登出或切号才停止。

原因：两个客户端同时在线、挂机久了会出现半开连接或会话被关，UI 仍显示“实时”，新消息不再到达；Turms 不会给断线期间的会话补推，只能靠重连后的历史查询补回来。只加重连不补历史，用户仍会看到“对面发了我却没收到”。

### 桌面端 Turms 传输

2026-11-16 17:16 CET   [2026-11-16 16:16 UTC]

决策：Windows 客户端不复用官方的 `turms-client-dart`（它只实现 TCP 11510），而是在 `desktop/lib/realtime.dart` 里按 `turms-client-js` 的线上格式直连 `/im`（10510）：一帧一个 protobuf，请求/响应按 `requestId` 配对，空帧做心跳，用 `DeviceType.DESKTOP` 登录。读通道只做登录、查历史与收推送，写仍然只走 Biz。

原因：生产与本地编排只把 Turms 的 WebSocket 端口暴露给反代（`/im`），TCP 11510 不出容器网络；为桌面端单独开 TCP 端口要动反代与 TLS，成本与风险都高于在客户端补一层已经固定的线上协议。proto 类直接依赖仓库固定提交里的 `turms-client-dart`，字段编号不手写。

### 输入框回车

2026-11-15 13:13 CET   [2026-11-15 12:13 UTC]

决策：Enter 发送、Shift+Enter 换行；输入法组词中的 Enter 不拦截，留给候选上屏。

原因：多行输入框默认把 Enter 当换行。在按键阶段吃下这个事件还能让 Web 引擎阻止浏览器把换行插进输入元素；组词中拦截则会把半截中文当成消息发出去（issue #24）。

### 群 id 映射

2026-11-11 20:34 CET   [2026-11-11 19:34 UTC]

决策：客户端按 `turms_group_id` 识别群推送和历史，再映射回业务 `roomId`。

原因：Turms 推送使用自己的群 id；不做映射会把群消息落到错误会话。

### 历史分页

2026-11-10 22:32 CET   [2026-11-10 21:32 UTC]

决策：历史使用 `deliveryDate` 往回翻，下一页游标取当前最早一条减一毫秒。

原因：Turms 不提供每会话序号或消息 id 范围分页；闭区间边界需要排除重复消息。

### 实时读取

2026-11-10 22:10 CET   [2026-11-10 21:10 UTC]

决策：Web 端通过 `dart:js_interop` 使用仓库内置的 `turms-client-js` 收推送和查历史。

原因：官方 Dart 客户端使用 TCP，浏览器不可用；固定子模块构建的 JS 客户端与服务端 proto 对齐。
