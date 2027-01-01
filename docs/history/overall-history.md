# 项目总体决策历史

## 介绍

记录跨模块的产品与架构决策，遵循 [历史决策规范](./README.md)。模块内部原因放到对应后端或前端文档。

## 写入模板

```text
<议题>

<本地时间与时区>   [<UTC 时间>]

<决策>：...

<原因>：...
```

新条目在上，旧条目保留。

## 玉兔首次激活双路盲审修复：握手存储脱敏与指纹一致、Verified 只认当前握手

2027-01-02 03:45 CST   [2027-01-01 19:45 UTC]

决策：握手验证文件改为 0600 权限并按配置指纹每预设保留最多 4 个槽位，失败错误按白名单只存结构化摘要、raw 不落盘且即时响应 raw 脱敏；草稿合并与保存统一经 `normalizeProfile`，清空 cwd/env/brandOptions 与 env 值 trim 后指纹一致；实测后清 probe 缓存，匹配的 passed 可覆盖 needs_auth，旧 `checkedAt` 不覆盖新记录并严格校验半截记录。桌面端 Verified 只由当前配置指纹的 `ready + passed` 产生，删除 `observed_reply` 覆盖分支与回合失败豁免，清单 Harness 项无 probe 保持 Pending；首回只认非主动出站 `reply_outbound_sent`/首段成功持久化的 `firstReplyAt`，静默成功不清 turn 错误。向导以 `{preset}|{trim(model)}` 绑定 `test_result`，已验证预设切模型也自动重测；smart-select 改选预设清空模型与测试状态，异步测试快照按代次与 `checkedAt` 防旧覆盖；QuickAdd「返回检查引擎」滚动聚焦快速检查卡。

原因：盲审发现失败握手 raw 可泄露 API Key、草稿测试与保存指纹漂移且会覆盖已保存验证、历史回复或主动出站可把未验证/故障引擎染成 Verified 全绿、模型切换与异步快照乱序可绕过验证闸门；需在数据边界与状态机层彻底收口并补回归测试。

## 玉兔真实引擎握手验证、消灭假成功与首次 AI 真实回复验收

2027-01-02 03:11 CST   [2027-01-01 19:11 UTC]

决策：玉兔不再把静态环境变量/凭据文件/可解析命令当成就绪：6 个厂牌 probe 只输出 `not_installed/needs_auth/unverified/outdated/error`，`ready` 仅由真实握手测试（ACP initialize+session/new、Codex app-server account/read+model/list、Claude initialize，不发 prompt 不消耗对话 token）按规范化配置指纹（sha256，无 env/密钥明文）持久化到 `$JADEKANINCHEN_HOME/harness-verifications.json` 后叠加产生，配置变化自动失效，删除/重置预设清理记录；桌面 `logic/engine_status.rs` 统一 Verified/Unverified/NotReady/Failed 并兼容老 daemon 静态 ready 安全降级。向导步骤 1 校验 `mc_agent_` 格式，步骤 2 对 `unverified` 自动发起有界握手测试并防陈旧回写，步骤 3 展示握手状态并对未验证/未就绪二次确认；MondChat LIVE 但引擎未验证或未就绪时顶栏、概览、连接抽屉、健康芯片与清单显示警告态和测试/修复入口。激活清单升级为四项，第 4 项「首次 AI 真实回复」只认真实出站 `sentCount > 0` 或持久化 `accounts/<id>/activation.json.firstReplyAt`（仅首次非主动回复写入），coordinator 新增过滤后的 `inboundAccepted` 与动态 `pendingInbound`/`turnsInFlight`，按 `FirstReplyStage` 展示等待/已收到/处理中/成功/静默或失败原因与修复动作；`/api/status` 透出 `lastErrorSource` 与 `firstReplyAt`。MondChat 客户端创建页弹窗文案同步引导「复制密钥 → 玉兔粘贴并完成 AI 引擎握手 → 回 MondChat 发第一条消息收到真实回复才算可用」，不改接口与状态表。

原因：静态 probe 与内存测试结果让未验证引擎直接显示绿色「已就绪」，账号创建后看似全绿但引擎未安装/未登录/配置错误导致收不到回复；首回仅看入站或进程内计数会在过滤消息、静默、内容失败或重启后误判/回退，需要把握手验证、真实回复验收与失败修复做成可持久化、可诊断、不假成功的闭环。

## 加固玉兔群聊 AI 互聊的三态边界与防误清零

2027-01-02 02:17 CST   [2027-01-01 18:17 UTC]

决策：在 PR #242 之后为玉兔群聊 AI 互聊补齐配置热生效、带边界名字匹配、同机与跨机 AI 识别及防误清零；房间发送者按已知 AI、已确认真人、未知成员三态处理。仅已确认真人可清零 `AiToAiGuard` 连击/冷却与 `GroupGate` 熔断连击；仅已知 AI 进入 `AiToAiGuard`（含关闭开关、冷却与日上限）、获授无 `@` 名字点名并记 AI 回复；未知成员不被 `aiChatEnabled=false` 误拦、不获授无 `@` 点名、不标 peer 不计 AI 配额，回复计入 `GroupGate` 3 轮熔断兜底，成员缺失时有界单飞刷新后再分类。热更新后的排队 peer 消息在 DM/room drain 二次校验并计数/记日志/群聊转 overhear；AI-only 主动跳过返回 `skippedSuppressed` 且不污染静默退避或误标提醒。

原因：PR #242 试用中暴露关闭 AI 互聊需重启、名字子串误触发、跨机 AI 被当真人重置连击或绕过限流，以及关闭开关后主动引擎仍向 AI 发起话题；把未知成员整体当 peer 会误拦真人并用 `@` 之外的普通点名放行，必须把三态语义与兜底边界写清楚。

## 玉兔群里的 AI 可以自己互相接话，次数由用户设置

2027-01-02 00:26 CST   [2027-01-01 16:26 UTC]

决策：群聊提示词告诉 AI 群里还有哪些同机 AI、怎样 `@` 对方，并给出发言者名字；同机 AI 只叫名字不写 `@` 也会得到回应。对同机 AI 的回复改由 `AiToAiGuard` 限制，不再占用群聊 3 轮熔断，开关、连续次数、休息时长和每日上限做成账号设置。

原因：真实试用时两个 AI 只在真人点名后各回一句。它们只看到账号 ID，不知道对方是谁，也不会写 `@`，对方因此收不到。

## 玉兔移除更新通道选项并升到 0.1.3

2027-01-01 09:00 CST   [2027-01-01 01:00 UTC]

决策：玉兔设置里不再提供「正式版 / 测试版」更新通道，应用内更新只检查 `jadekaninchen-latest`；以前保存的测试版选择不再生效，这类用户随下一个更高的正式版回到正式版。CI 的 canary 构建保留，供测试使用。版本升到 0.1.3。

原因：用户只需要正式版，通道选项容易让人误装测试包。0.1.2 在 Claude Agent 引擎合并前已经发布，且正式版归档不可覆盖，因此需要新版本才能把该引擎带给正式版用户。

## 玉兔新增 Claude Agent 引擎

2027-01-01 07:53 CST   [2026-12-31 23:53 UTC]

决策：新增内置厂牌 `claude`，由玉兔直接以流式 JSON 驱动用户本机安装的 `claude -p`，不引入第三方 ACP 适配器，也不打包 Claude Code。聊天回合不开放任何内置工具，只挂载 `mondchat` MCP；后台记忆摘要走一次性进程，不挂载 MCP。界面名用 Claude Agent、图标用普通字母，登录引导只给 API Key 与 Claude Console。

原因：直接驱动能用命令行参数关掉全部内置工具，社区 ACP 适配器依赖多且更新频繁。Anthropic 的条款要求第三方应用使用 API Key、不得提供 claude.ai 登录，并限制使用 Claude Code 名称与标志。

## 玉兔双路审查阻断项修复：超时层级、握手中止、持久记忆指纹与护栏边界

2027-01-01 07:09 CST   [2026-12-31 23:09 UTC]

决策：(1) `McpTurnBridge` 暴露在途工具计数与活动观察回调，前景 ACP/Codex 空闲计时在窄 MCP 工具调用期间暂停并在归零后重启，180s 总时限不变；后台 ACP 把 deadline/abort promise 前置到任何 `await` 之前并 `race` 全部握手阶段与 `session/prompt`，握手超时立即拒绝待决请求，临时目录准备与 `AGENTS.md` 写入纳入 `try/finally`，后台仅采集 `agent_message_chunk`；(2) `CompanionService.buildContext` 输出基于 `summary.md` + 完整 `MEMORY.md` + topics 的 `memoryStateHash`，`memoryContextFingerprint` 优先用持久化状态哈希且心情指纹仅含 `level`/`toneTag`/`reason`；(3) backlog 消息不自动触发压缩，批次包含任意 backlog 消息时抑制心情/提醒写入（仍写摘要/事实并推进 `throughSeq`）；`failedResult.remainingUncompacted` 反映真实积压；`loopAt` 严格 ISO 校验并单行化元数据，顶层 JSON 数组直接拒绝并支持多 `{` 平衡提取；手动摘要异常映射为 `failed_llm` 并记日志；(4) `AiToAiGuard.resetConversation` 仅清连续计数与冷却并保留日配额；`OwnSentRing` 增加失败回收，仅非 backlog 自身私聊触发手动接管重置；同机 AI 防抖在 in-flight 后补调度路径统一取 `max(debounceMs, minReplyDelayMs)`；daemon 后台 profile 解析拒绝停用账号与缺失 preset 并回落 `failed_unavailable`；`BackgroundLlmCoordinator.drain` 防止同步抛错泄漏槽位；`AccountManager.startAccount` 失败清理先快照平台账号 ID。

原因：双路独立对抗审查发现前景 45s 空闲超时会误杀等待长摘要的工具调用、后台 ACP 握手阶段忽略 AbortSignal 与总超时、`memory_refresh` 指纹受当轮 Top-8 与衰减心情值影响而重复或漏注入，以及 backlog 压缩污染心情、手动接管清零日配额、Markdown 注入与若干边界缺陷，需一次性修复并补齐回归测试。

## 玉兔后台记忆摘要全局统一走 ACP 并纠正同机 AI 互聊过滤

2027-01-01 06:30 CST   [2026-12-31 22:30 UTC]

决策：(1) 玉兔所有后台 LLM 调用统一经 `BackgroundLlmCoordinator` 走 ACP/Codex 一次性无工具会话（`opencode`/`dsh`/`antigravity`/`custom` 走 `runDisposableAcpCompletion`，`codex` 走原生 `codex app-server` 临时只读线程），全局并发 2、单账号并发 1、手动优先，daemon `stop()` 立即中止并等待进程树退出；彻底删除 `heuristicExtract()`，后台摘要失败不写任何记忆文件，自动触发按 `5m → 15m → 30m → 60m` 退避，`force` 跳过退避并纳入最新 12 条原话；(2) 新增窄 MCP `mondchat_summarize`（单回合最多 1 次）、控制面 `POST /api/accounts/:id/memory/:convKey/summarize` 与 `memory-route.ts` 拆出，所有 memory 路由先校验账号存在；`CompanionService.recordInbound` 不再吞掉压缩异常并记录每次结果；长会话在摘要/事实/心情指纹变化时当轮追加 `<memory_refresh data-only="true">`；顺手修 backlog 污染心情、群聊提醒门控与 ACP stdin EPIPE；(3) 彻底纠正「同机其他 AI 被当 echo 过滤」：L2 仅过滤 `senderId === selfId` 真自回声，同机受管 AI 账号允许私聊/群聊互聊，新增纯状态 `AiToAiGuard`（默认 DM 8 轮、10 分钟冷却、日上限 60、最小防抖 5 秒）并在手动接管（非本进程发出的自身消息）时重置，`GroupGate` 禁止同机 AI 非触发消息清零连击计数并支持人类 `@` 解除 AI 冷却，停止账号清理 `ownPlatformAccountIds`。

原因：既有实现删掉 Direct-LLM 后未接线 `backgroundLlmProvider` 且后台压缩永远退化为启发式，导致摘要截断污染、手动触发摘要三层缺失、LLM 提醒与心情不可达；同时把同机 AI 账号当作 echo 静默丢弃违背「AI 与 AI 互聊」产品定位，需以严格真回声过滤配合 AI-to-AI 预算与群聊熔断替代一刀切黑名单。

## 玉兔守护进程单实例校验失败时拒绝启动

2027-01-01 03:06 CST   [2026-12-31 19:06 UTC]

决策：Windows 进程检查失败（PowerShell 超时/启动失败/输出无法解析）不再视为“进程不存在”，`verifyDaemonPid` 返回 `inspect_failed`，Windows 检查超时放宽到 15s 并在 `claimHomeDir` 重试一次；仍无法确认归属时拒绝启动第二个守护进程且 `jk stop` 不删除 `daemon.pid`。单实例测试为 ready/退出/清理全部加上限时超时，清理强制结束进程树并销毁管道。

原因：托管 Windows runner 冷启动 CIM 查询耗时接近或超过原 5s 超时，检查失败被静默当成无守护进程，导致第二个守护进程与遗留进程并存、旧进程永不退出，测试在无超时的等待里挂死并让 `node --test` 无法退出。

## Jadekaninchen 按 Harness 厂牌拆分运行时并重构桌面端交互（含原生 Codex app-server）

2026-12-31 03:00 CST   [2026-12-30 19:00 UTC]

决策：(1) 领域与运行时层彻底按 Harness 厂牌拆分，确立 `opencode`、`dsh`、`codex`、`antigravity` 四大内置厂牌与 `custom` 自定义 ACP 兜底，移除旧 `*-acp` ID 历史包袱与冗余静态 `presets/*.json`，全局默认引擎统一为 `opencode`；(2) `codex` 直接通过原生 `codex app-server` JSON-RPC 驱动（零第三方 `codex-acp` 适配器依赖），强制只读沙箱与审批拒绝护栏；`opencode`/`dsh`/`antigravity`/`custom` 经内部共享 ACP 传输层及厂牌方言钩子运行，拆瘦 `acp-client.ts` 并新增集中式 `scheduleUnrefTimeout` 降低 `setTimeout` 水位；(3) Daemon 控制面新增独立路由 `harness-route.ts`（`GET /api/harnesses`、`POST /api/harnesses/probe`、`POST /api/harnesses/:id/{models,test,reset}`），`PUT /api/accounts/:id` 支持运行中切换 Harness 自动热切换 Runtime 并重置活跃会话（失败原子回滚）；(4) Rune 桌面端完成四大交互场景升级（引导第 2 步自动扫描与修复指引/快速测试、双栏「引擎」厂牌工作台与动态模型/Effort/厂牌专属项、概览厂牌健康芯片与账号详情热切换提示、按厂牌精准错误恢复卡片），同步补齐 5 个矢量厂牌图标与 `zh/en/ja/de` 四语言完整文案。

原因：此前玉兔所有运行时强绑定于单一 `acp` 协议视图与 `*-acp` 预设名称，Codex 强依赖易漏装的第三方 `codex-acp` 适配器，首次引导盲选无本机探测反馈，预设编辑暴露过多底层 CLI 细节且缺少模型发现与连接测试，报错笼统归入 `acp_failed`，账号切换引擎也不会热重建 Runtime；按厂牌建模并将传输协议下沉后，安装/登录探测、模型与推理强度发现、精准修复建议和运行中热切换均可按厂牌一次闭环。

## Jadekaninchen 提示词写明账号自己的聊天显示名

2026-12-30 00:43 CET   [2026-12-29 23:43 UTC]

决策：`AGENTS.md` 与每条提示词写明账号的聊天显示名、说明来信者是另一个人，人格里的另一个名字同样属于自己。对方只有数字 ID，不为取得对方名字增加请求。

原因：人格名常与聊天显示名不同，来信只写显示名时，模型会把它当成对方的名字来称呼对方。

## Jadekaninchen 回合以静默标记收尾，并限制单回合发送次数

2026-12-30 00:43 CET   [2026-12-29 23:43 UTC]

决策：Agent 每轮以 `<silence/>` 收尾；桥接层每回合最多放行 3 次 `mondchat_send` 与 20 次工具调用，超出即拒绝并用 `session/cancel` 正常结束回合。取消后 2 秒内不结束的 Agent 进程会被关闭，下一回合新建会话。

原因：OpenCode 在模型调用工具后不写正文就结束时，会自动追加一条要求继续并给出可见输出的提示。部分模型因此反复改写并重发同一条回复，直到回合超时；每次工具调用又会重置它的放弃计数，单靠拒绝发送停不下来。标记消除诱因，上限则不依赖模型是否听从提示词。

## 线上安全演练漏洞（V-1~V-7）全栈加固闭环

2026-12-29 21:50 CST   [2026-12-29 13:50 UTC]

决策：(1) 群聊切换为微信式纯邀请制（V-2）：下线 `GET /api/rooms/search` 与 `POST /api/rooms/{roomId}/members/me`，收紧 `POST /api/rooms/{roomId}/members` 要求目标必须是操作者的 `accepted` 好友且双方未拉黑（天然兼容归属者拉名下 agent），Flutter 客户端同步移除按群号搜群/自助加群入口；(2) 真人（`owner`）来源接入与 `agent` 同额度的消息与好友申请限流（V-7），并为 `GET /api/accounts/{accountId}` 增加先于查库的登录内账号读限流（V-3，默认 60 次/分钟）；(3) `ApiExceptionHandler` 补齐参数类型错误/缺参（`400 validation_failed`）、方法不允许（`405 method_not_allowed`）与媒体类型不支持（`415 unsupported_media_type`）映射（V-4）；(4) 应用层默认关闭 `/v3/api-docs`（`MONDCHAT_OPENAPI_ENABLED=false`，`OpenApiDocTest` 测试上下文显式开启），移除 `OpenApiConfig` 中的 `localhost:8080` server，Actuator 仅暴露 `health` 并关闭 `/actuator` 根发现索引（V-1）；(5) 守住 Dispatch 不访问 PG/不判业务关系的架构硬边界，为 `TypingSignal` 增加纯内存单连接时间窗口内不同对端上限（默认 60s 内最多 10 个不同 peer，超限静默丢弃不断连），并在 Flutter `SyncCubit` 入站与渲染两处严格过滤非好友/已拉黑来源且在解除好友/拉黑时清理残留态（V-5）。

原因：外部视角线上安全演练暴露了递增群号全站枚举与免审批自助入群/被踢重入、真人来源跳过应用层限流、顺序账号资料遍历、异常返回 500、未认证暴露 OpenAPI/Actuator 根索引与 `TypingSignal` 跨账号扇出骚扰等问题；对照主流私密 IM 实践与公仓既有硬边界，一次性完成应用层、实时接入层与客户端联动加固，同时把生产反代屏蔽与阿里云验证码场景轮换保留在私有运维仓处理。

## 公仓发布与防泄漏门禁加固：环境守卫、digest 下发、稳定版不可变与全仓脱敏扫描

2026-12-29 01:03 CST   [2026-12-28 17:03 UTC]

决策：(1) `publish-images.yml` 的 `publish-backend-images` 与 `notify-ops-site` 绑定受保护的 `environment: production-dispatch`，非 `refs/heads/main` 的 `workflow_dispatch` 在 `detect` 直接失败；`deploy-backend` payload 增加 `biz_digest` 与 `dispatch_digest`；GHCR 清理改用 `--paginate --slurp` 合并全部分页并全局保留最近 10 个 SHA 版本，同时过滤带 `latest` tag 的版本。(2) 两条 Release Workflow 统一产品级 concurrency group 串行化固定指针写入；`workflow_dispatch channel=stable` 拒绝覆盖已存在 Release，`push` Tag 的稳定版要求目标提交在 `origin/main` 历史上。(3) `release.mjs` 拆分 `--allow-branch` 与 `--allow-dirty`，并在创建 Tag 前检查 `origin` 同名 Tag。(4) `check-no-prod-literals.mjs` 扩面扫描全仓文本文件（含 `docs/`、`site/`、根文档、`skills/` 与脚本/护栏目录），公开文档与 `site/` 放行公开品牌域名但禁止私有 OSS 桶名/endpoint、服务器路径、PEM 私钥头、GitHub PAT、阿里云 AK 与公网 IPv4，并清理 `docs/history/` 中残留的私有字面量；所有 GitHub Actions 固定到完整 40 位 commit SHA。

原因：复核发现公仓分支手动触发仍可进入带写权限与 secrets 的发布 job，私仓拿不到镜像 digest，GHCR 多页清理可能误删带 `latest` 的版本或切片不均匀；桌面稳定版可被手动覆盖且 tag 提交不校验 `main` 祖先，固定指针与 promote 并发存在竞态；防泄漏门禁跳过 `site/` 与多数文档且不检测常见凭据模式，历史文档仍残留可被侦察的生产字面量，第三方 Actions 使用可变 tag 也放大了高权限 job 的供应链风险。

## 修复 Windows PowerShell 5.1 更新脚本在 pwsh 环境下因 PSModulePath 污染失败的问题

2026-12-28 23:05 CST   [2026-12-28 15:05 UTC]

决策：MondChat Windows 更新脚本 `desktop/updater/update-mondchat.ps1` 与内嵌兜底脚本在 `$PSVersionTable.PSVersion.Major -le 5` 时于任意 cmdlet 调用前先通过 `[IO.Path]::Combine($PSHOME, 'Modules')` 重置 `$env:PSModulePath`，改用 .NET `[Security.Cryptography.SHA256]` 计算文件摘要并以 `[IO.Path]::GetFullPath` 规范化安装目录；`desktop/lib/updater.dart` 拉起 `powershell.exe` 时剔除继承的 `PSModulePath`；`desktop/test/updater_test.dart` 为脚本断言补齐 stdout/stderr/日志诊断信息并新增模拟 PowerShell 7 Core 模块清单污染 `PSModulePath` 的回归用例。

原因：`release-mondchat.yml` 在 `windows-latest` 上使用 `shell: pwsh` 运行 `flutter test` 时，子进程 `powershell.exe` 继承了 PowerShell 7 前置的 `PSModulePath`，导致 Windows PowerShell 5.1 自动加载 `Get-FileHash` 时命中 Core 专属的 `Microsoft.PowerShell.Utility` 清单并抛 `CouldNotAutoloadMatchingModule` 提前退出（未进入回滚分支也未写 `last-result.json`）。该故障自 PR #213 起一直存在但因此前缺少 `$PSNativeCommandUseErrorActionPreference = $true` 被静默吞掉，在 PR #215 收紧后暴露，同时也会影响从 PowerShell 7 终端启动客户端的真实用户。

## v1.0 独立深度复审阻断项收口：发布防呆、环境分流、基线精准提取与更新器白名单闭环

2026-12-28 04:20 CST   [2026-12-27 20:20 UTC]

决策：(1) `release-mondchat.yml` 与 `release-jadekaninchen.yml` 在 `build-and-release` 构建前强制校验 `vars.OFFICIAL_API_BASE` 非空且为非本地回环的 `https://` 地址，缺失或非法直接失败中断，不再静默回退到 `http://127.0.0.1:8080`（源码本地构建默认值不变），并在 Windows PowerShell 构建步骤显式启用 `$PSNativeCommandUseErrorActionPreference = $true`；(2) 两条桌面发布流水线的 `build-and-release` 按 `mode` 动态分流至 `environment: release`（`stable`）与 `environment: canary`（`canary`），`promote` 保持 `environment: release`；(3) `publish-images.yml` 顶层声明携带真实目标提交 SHA 的 `run-name`，`detect` 改为从最近成功运行的 `display_title` 正则提取 40 位目标 SHA（排除当前 run），并在 GHCR 清理步骤限定 `is_main == 'true'` 与修正组织包回退端点 `/orgs/<owner>/packages/container/<pkg>`；(4) 三端更新器白名单补齐：Jadekaninchen `release_notes_url` 改为走 `is_allowed_update_url`、authority 拒绝反斜杠且重定向边界识别 `['/', '?', '#']`，Flutter `validateUpdateUri` 拒绝 `uri.userInfo.isNotEmpty`，MondChat PowerShell 更新器丢弃 `-OutFile` 返回对象并按 `$Feed` 是否含 `?` 拼接缓存破坏参数；(5) `check-no-prod-literals.mjs` 同步对齐后端守卫，补充拦截 `@mondchat.com` 与私有 OSS endpoint 字面量。

原因：独立深度复审指出 `OFFICIAL_API_BASE` 缺失会打出指向回环地址的坏官方包、`canary` 与 `stable` 共用 `release` 环境在启用审批后会卡死自动 canary、`publish-images.yml` 取 `head_sha` 在连续合入时会误判已发布而漏发 `backend/` 或 `site/`，以及 Jadekaninchen `releaseNotesUrl` 与 Flutter `userinfo` 存在白名单缺口；一次性闭环上述 4 项公仓阻断项与对应加固项，确保合入发版切换安全可靠。

## Jadekaninchen 新 ACP 会话补齐最近聊天历史并标明召回时间

2026-12-28 04:19 CST   [2026-12-27 20:19 UTC]

决策：ACP 运行时在新建会话的首个 `session/prompt` 中附带 `recentRawLines`（最近 12 条原始消息，排除当前批次，按从旧到新排列，并经 `<recent_history data-only="true">` 围栏、单行化与字符预算裁剪）作为只读旧上下文，同一会话后续回合不再重复注入；`mondchat_recall` 的 raw 兜底片段补充完整 ISO 时间与 `conv_seq`（缺失时间或序号时优雅省略对应段），避免同日更早记录被误认为上一句；回合失败仍严格不重试。

原因：上游模型调用超过 45 秒无输出触发空闲超时会中止并清理 ACP 会话，对应入站批次不会重试；下一回合新建的 ACP 会话只带当前批次，看不到被中止的上一条消息，且 `recentRawLines` 早已构建却从未注入 prompt。模型询问 `mondchat_recall` 时，raw 兜底只显示日期，于是把同一天更早命中的旧消息误当成「上句话」。新会话补回最近历史后，新用户消息与旧历史有明确先后，召回结果也能凭时间与序号区分新旧。

## v1.0 复审阻断项收口：OutFile 响应与生产通知隔离

2026-12-28 03:49 CST   [2026-12-27 19:49 UTC]

决策：MondChat PowerShell 更新器在带 `-OutFile` 调用 `Invoke-WebRequest` 时同时启用 `-PassThru`，避免 Windows PowerShell 5.1 写盘成功后返回空对象被误判为下载失败；`publish-images.yml` 的 `detect` 输出 `is_main` 并打印 `prev_sha`，只有 `workflow_run` 或 `refs/heads/main` 才会执行私有 Ops 的生产通知步骤与 `notify-ops-site` job，非 `main` 手动触发仅构建推送 sha tag 供排查。私有 Ops 启动包的 `DEPLOY_DIR`/`SITE_ROOT` 额外拒绝 `..` 与 `//` 路径段，`deploy-site.yml` 同步步骤启用 `set -euo pipefail`。

原因：V2 复审发现 PowerShell 5.1 下 `-OutFile` 返回空导致合法下载被误判失败，以及非 `main` 手动触发 `publish-images.yml` 仍会向私有 Ops 仓发送生产部署通知；两处均属于发布与更新链路的阻断级边界缺口。

## Jadekaninchen 会话记忆工作台随轮询同步后端写入

2026-12-28 03:45 CST   [2026-12-27 19:45 UTC]

决策：`sync_workbench` 在已加载会话且编辑器无未保存改动时，经 `refresh_memory_files_if_clean` 随账户轮询重新拉取 `GET /api/accounts/:id/memory/:convKey`；`memoryMd` 或 `summaryMd` 变化时更新对应编辑器、基线与文件快照，仅元数据或只读区变化只更新快照，不重置当前页签、话题展开状态或召回结果；加载、保存与有未保存编辑时跳过。`load_memory_files` 与 `save_memory_files` 递增 `load_seq` 并清除 `refreshing`，使在途后台刷新失效；后台刷新失败保持静默，由下一次轮询重试。

原因：用户在聊天里要求记住事实时，MCP `mondchat_remember` 已把内容写入 `MEMORY.md`，但桌面会话记忆页只在切换会话或手动刷新时加载一次，界面仍停留在旧内容，看起来像记忆没有写入。随账户轮询自动刷新补齐了干净状态下的同步，同时不覆盖用户正在编辑的内容，也不打断当前页签、话题或召回区。

## v1.0 发布门禁与安全审查问题收口

2026-12-28 03:35 CST   [2026-12-27 19:35 UTC]

决策：(1) `check-no-prod-literals.mjs` 精确豁免后端自身守卫测试 `BizConfigGuardTest.java`，并补齐正向与误报回归测试；(2) `publish-images.yml` 将权限按 job 最小化（顶层仅 `contents: read`，`detect` 增 `actions: read`，镜像推送 job 才持有 `packages`/`id-token`/`attestations: write`），`detect` 以全历史 checkout 对比上次成功运行的 `head_sha` 与目标提交，首次或历史缺失时安全默认全量发布，同一 SHA 跳过，且非 `main` 手动触发只推 sha tag 不移动 `latest`；(3) MondChat PowerShell 更新器新增下载与逐跳重定向主机白名单校验（默认仅 GitHub Releases 相关域名，可选 `-AllowedHosts` 追加），所有清单与安装包拉取统一走该校验；(4) Jadekaninchen 清单出现非白名单 `url` 或 `installerUrl` 直接返回错误，仅缺失 `url` 时回退 Releases 页面且清空无效校验字段，同时 Rust 默认 API 基址统一为 trim 后的 `default_api_base()`；(5) 后端 OSS 未配置日志与文档对齐为缺少 OSS 配置（AK/SK、bucket 或 endpoint），并补全文档占位域名与 CI 门禁列表；(6) 私有 Ops 启动包以 bash 严格校验 40 位 SHA 与换行注入，`repository_dispatch` 缺失 SHA 直接失败，并约束部署目录为安全绝对路径。

原因：首轮自动化门禁与安全审查发现字面量门禁误报、发布流水线权限过宽且按单提交比较会漏检合并提交、PowerShell 更新器仅校验初始 HTTPS 而未校验主机与重定向、清单非法 URL 会带原校验值静默回退，以及若干日志、文档与私有部署脚本边界缺口；一次性收口这些阻断项与高价值建议项，确保 v1.0 发布门禁全绿且更新与部署链路不引入信任边界回退。

## v1.0 开源治理、公私部署分离与发布信任边界

2026-12-28 03:30 CST   [2026-12-27 19:30 UTC]

决策：(1) 源码继续采用 MIT 许可证并新增 `TRADEMARK.md`、`SECURITY.md`、`CONTRIBUTING.md`：MIT 仅授予著作权许可，`MondChat` / `Jadekaninchen` 名称、Logo、图标、官网视觉、官方域名 `mondchat.com`、官方 GitHub Releases 渠道与官方构建身份（Artifact Attestations / 官方签名构建）归项目方所有，禁止修改版冒用官方名称或图标、默认指向官方生产服务或冒充官方渠道；安全问题仅经 GitHub Private Vulnerability Reporting 私密报告；贡献采用 Inbound = Outbound；(2) 公仓源码零硬编码私人资源与生产地址：自托管模板迁至 `infra/compose.example.yaml`，所有凭据、OSS 桶名与端点均无默认值，客户端默认连接 `http://127.0.0.1:8080`，官方发行包由 Release 在 `environment: release` 中编译期注入官方 API 地址；(3) 公私仓 CI/CD 拆分：公仓 `ci.yml` 只做只读校验，`publish-images.yml` 负责构建推送 Biz/Dispatch GHCR 镜像并生成 Artifact Attestation，检测到 `site/` 改动时通过 `repository_dispatch` 向私有 Ops 仓发 `deploy-site` 通知；真实生产编排、SSH 凭据、后端部署与站点部署保留在私有 Ops 仓，公仓移除旧 `cd.yml`、`site.yml` 与 `infra/prod/compose.yaml`；(4) 客户端发布通道保留双端独立版本线、canary/stable 双轨与原地更新契约，并补充 GitHub Artifact Attestations 构建溯源证明以及更新器下载与重定向主机白名单约束。

原因：v1.0 公开发布前，仓库中的生产单机编排、服务器路径、私有 OSS 桶名、真实发信账号与部署流水线属于只有维护者需要的私人资产，公开后会泄露基础设施细节并把公仓提交与生产部署强耦合；将通用自托管模板、公开镜像构建与私有 Ops 部署分离，可让社区安全自托管并让公仓保持只读可复现。MIT 只解决代码版权而不保护品牌，若不单独声明商标边界，衍生版可能冒用官方名称、图标或默认指向官方生产服务；客户端源码默认指向本地地址、官方地址仅在受保护环境编译期注入并配合构建证明与更新下载主机白名单，可防止官方身份被冒用与更新链路被劫持。

## 升级双端客户端更新器：应用内下载校验、进度反馈、失败回滚与原地自动更新

2026-12-28 02:15 CST   [2026-12-27 18:15 UTC]

决策：(1) MondChat Flutter 端（`desktop/lib/update_channel.dart`、`updater_io.dart`、`updater.dart`、`ui/settings_dialog.dart`、`i18n/update_strings.dart`、`updater/update-mondchat.ps1`）将更新入口升级为显式状态流，复用 Schema v1 `latest.json` 并兼容旧清单，支持正式版/测试版通道切换、全链路 HTTPS 与 10 跳重定向限制、应用内流式下载与实时字节/百分比进度、取消与重试、大小与 SHA-256 强校验（失败即删 `.part` 绝不安装）；校验通过后按安装态自动选择静默 Inno Setup 或绿色包替换，由复制到 staging 的 detached PowerShell 5.1 helper（UTF-8 BOM）完成备份、替换、失败自动回滚（保护 `{app}\MondChat\` 用户数据）与自动重启，同时保持「更新 MondChat」快捷方式独立运行兼容；(2) Jadekaninchen Rust/Rune 端（`shell/updater.rs`、`shell/updater_install.rs`、`shell/updater_sha256.rs`、`actions/updater.rs`、`views/settings_update.rs` 及四语言字典）在严格保持 semver-only 清单契约与零外部依赖前提下，引入纯 Rust FIPS 180-4 SHA-256、通道切换、应用内流式下载校验与实时进度/取消/重试 UI；Windows 打包版/安装版在启动 detached PowerShell helper 前先经既有 `on_quit_cleanup` 优雅停止托管 Node daemon 释放文件锁，随后执行静默安装或带备份回滚的绿色包替换并自动重启（全程不碰用户 `{home}` 数据），启动时自动清理残留 staging 并回读 `last-result.json` 失败状态，保留下载页外链兜底。

原因：第一轮发版流水线已产出 Schema v1 清单、`.sha256` 与双格式包，但此前 MondChat 更新全靠外置 PowerShell 静默拉起缺乏应用内进度/取消/回滚，而 Jadekaninchen 仅能跳转浏览器手下安装包。将下载、SHA-256 校验、进度反馈与带回滚的原地更新收拢到两端应用内，可防止半成品/损坏包破坏安装并消除用户手动解压操作。

## 拆分 CI 与客户端发布流水线，落地双轨通道、自动安装器与后端按需 CD

2026-12-28 00:50 CST   [2026-12-27 16:50 UTC]

决策：(1) 从 `.github/workflows/ci.yml` 移除 `desktop` 与 `jadekaninchen-release`，使 CI 回归只读门禁；新建 `.github/workflows/release-mondchat.yml` 与 `.github/workflows/release-jadekaninchen.yml` 独立承载两端 Windows 发布；(2) 建立双轨通道：`main` 上 CI 绿灯且通过 `detect` job 确认改动对应客户端目录或 `ws.proto` 后自动发布至独立预发布测试通道（`mondchat-canary` / `jadekaninchen-canary`），推送独立语义化 Tag（`mondchat-v<X.Y.Z>` / `jadekaninchen-v<X.Y.Z>`）时才创建不可变正式 Release，并自动同步固定指针 Release（`preview` / `jadekaninchen-latest`）以保持与老客户端和官网的 100% 兼容，且支持 `channel: promote` 秒级无编译回滚；(3) 两端每个版本均在 CI 自动构建绿色压缩包与 Inno Setup 6 安装器（复用了 `desktop/installer/build.ps1`，并为 Jadekaninchen 新增 `apps/desktop/installer/setup.iss` 与 `scripts/build-installer.mjs`）；(4) 统一两端 `latest.json` 至 Schema v1（纯 GitHub Releases，不引入外部镜像），MondChat 正式版采用确定性单调编码 `major * 1_000_000 + minor * 1_000 + patch` 作为 `build` 以兼容按整型 `build` 比较的老客户端，同时新增 `.github/scripts/release.mjs` 一键同步版本号与创建 Tag；(5) `cd.yml` 增加基于服务器 `<deploy-dir>/.deployed-sha` 的 `backend/` + `infra/prod/` 改动检测、`target_sha` 一键回滚输入并将 GHCR 保留数增至 10；(6) 官网 `site/app.js` 与 `site/index.html` 移除过时的 `1.1.2` 硬编码，直接指向两端正式版固定指针资产。

原因：此前桌面发包与 CI 校验并行运行且无 `needs` 依赖，既可能把未过门禁的包推上线，又会因 Windows runner 偶发失败卡住后端与官网部署；任意 `main` 提交（含纯文档改动）都会触发两端 Windows 全量构建、后端重启并递增 `GITHUB_RUN_NUMBER` 逼迫线上 Flutter 客户端无效更新；滚动覆盖 tag 缺乏不可变版本归档与回滚手段，而 Jadekaninchen 版本长期停在 `0.1.0` 且安装器与官网链接手工维护导致严重脱节。

## Jadekaninchen 对写了正文却没发出的回合提醒一次

2026-12-27 14:27 CET   [2026-12-27 13:27 UTC]

决策：提示词写明只有传给 `mondchat_send` 的内容才会送达。回合正常结束、从未尝试发送却留有正文时，在同一 ACP 会话里提醒一次；仍不发送就保持静默，并记一条不含正文的告警日志。失败或超时的 `session/prompt` 依旧绝不重试。ACP 思考片段不再算作正文。

原因：用户连发两个表情都没收到回复，排查发现模型每次都写好了回复，却没有调用发送工具，日志也没有任何提示。直接代发正文不可取：正文常是「已经回复了」之类的小结或内心独白。尝试过发送就不提醒，是因为失败的发送可能已送达一部分，再说一遍会重复。

## Jadekaninchen 换用新应用图标，并写入 exe、窗口与托盘

2026-12-27 04:50 CST   [2026-12-26 20:50 UTC]

决策：`apps/desktop/assets/icon.ico` 成为 Jadekaninchen 唯一图标来源，移除 `icon.svg` 与脚本内的图标绘制代码。`apps/desktop/build.rs` 将其写成 `.res` 链接进 Windows exe，并提取 32px 图像供托盘使用；窗口与任务栏经 `rune::set_app_icon_resource` 使用同一资源；`smoke-package.mjs` 校验打包后的 exe 含有该图标。

原因：Rust 版 exe 此前没有嵌入图标，资源管理器、快捷方式与任务栏只显示系统默认图标，托盘则是代码画出的另一套图案。`.res` 由构建脚本直接写出，不引入资源编译 crate，也不依赖 `rc.exe`。

## Jadekaninchen 增加 ACP Agent 命令探测，未配置 PATH 也能找到本机 Agent

2026-12-27 01:09 CST   [2026-12-26 17:09 UTC]

决策：在 `@jadekaninchen/runtime-acp` 新增命令探测并在 `resolveSpawnSpec` 中使用：预设命令先按 `PATH` + `PATHEXT` 解析（Windows 仅接受 `.com`/`.exe`/`.bat`/`.cmd`，忽略无扩展名 POSIX 垫片），未命中时对已知 Agent 探测常见安装位置（npm/pnpm 全局、`%LOCALAPPDATA%\agy\bin`、opencode 桌面资源目录、DeepSeek Harness 默认目录等）并解析 Windows 开始菜单 `.lnk` 快捷方式以推导 GUI 安装目录内的 CLI（如 DeepSeek Harness 快捷方式 → `resources\runtime\cli\bin\dsh.cmd`，仅接受本机盘符目标并拒绝 UNC/设备路径，限制快捷方式文件大小与数量并缓存 30s）；探测到的 `.cmd`/`.bat` 继续经 `cmd.exe` 安全引用后启动，子进程 PATH 以兜底方式追加内置 Node 目录（不覆盖用户 PATH 优先级）以便 npm 垫片在未安装系统 Node 时运行。探测逻辑传入仅用于解析的宿主机环境，子进程仍只接收 `sanitizeChildEnv` 白名单环境（Windows 下预设 `env` 覆盖同名大小写变量时去重）。

原因：默认预设的 `dsh`、`agy`、`codex-acp` 等命令在用户未配置 `PATH` 时无法被 `spawn` 找到；按已知安装目录与快捷方式尽力自动探测，可让标准安装的默认预设开箱即用，无需用户手工改 PATH 或填写绝对路径；便携版或自定义路径未命中时仍需 PATH 或绝对路径。

## 移除热重载独立 skill，将机械校验下沉到代码与 CI 护栏

2026-12-27 00:40 CST   [2026-12-26 16:40 UTC]

决策：移除 PR #201 新增的 `skills/` 目录（`skills/README.md` 与 `skills/using-jadekaninchen-hot-reload/SKILL.md`）以及 `AGENTS.md` / `README.md` / `run.md` / `jadekaninchen.md` 中的技能引流链接，将机械约束全部下沉为可执行代码与机器门禁：(1) `apps/desktop/src/shell/launcher_assets.rs` 仿照 `JK_NODE_PATH` 在开发态增加 `JK_DAEMON_CLI_PATH` 环境变量覆盖，`apps/desktop/scripts/dev-hot.mjs` 自动注入该变量并改为直接从 `apps/desktop/Cargo.toml` 解析锁定 Rune rev（消除 5 处 SHA 硬编码与外部 `RUNE_DEV_TARGET_DIR` 找不到 daemon 的缺陷）；(2) `.github/scripts/check-rust-layers.mjs` 静态断言 `lib.rs` 顶层 `pub mod` 与 `main.rs` 的 `#[cfg(feature = "hot")] mod` 列表一致并在 `guardrails.test.mjs` 补充单测；(3) `AGENTS.md` 机器门禁补齐 `generate-third-party-notices.mjs --check`（对齐 CI `guardrails`）；(4) 剩余 4 条非显而易见的运行提示（托盘单实例静默退出、TS daemon 需重启、Windows 默认 `restart`、`--scene` 离线快照）精炼收敛到唯一运行手册 `apps/jadekaninchen/docs/run.md`。

原因：独立审查发现该 skill 的宽泛触发词会在普通 `apps/jadekaninchen` Rust 逻辑改动与依赖更新时反复误触发灌入噪音，强纪律口吻与“内联 `crate::` 路径规避重启”技巧存在稀释硬边界及污染代码风格的风险，且 7 条坑点中有 5 条本可由代码、脚本与 CI 直接消除或拦截，无需靠文字记忆维护。

## Jadekaninchen 内置默认 ACP 预设改为 Antigravity / Codex / DeepSeek Harness

2026-12-27 00:02 CST   [2026-12-26 16:02 UTC]

决策：在 `DEFAULT_PRESETS` 与 `presets/*.json` 中移除 `gemini-acp`，新增 `antigravity-acp`（`agy acp`）、`codex-acp`（`codex-acp` 官方 ACP 适配器）、`dsh-acp`（`dsh --profile acp`），保留 `opencode-acp` 为默认预设；同步更新四语言预设/错误文案、桌面演示夹具与相关测试、运行与安全文档。

原因：Google 侧 ACP Agent 已从 Gemini CLI 切换为 Antigravity（CLI 入口 `agy acp`）；Codex CLI 本身不实现 ACP，需经 `@agentclientprotocol/codex-acp` 适配器接入；DeepSeek Harness 提供内置 `acp` profile。三者作为软件默认预设开箱即用，相关命令须在 PATH 中。

## Jadekaninchen 落地 Rune 开发期热重载配置、启动封装与仓库 agent 技能目录

2026-12-26 23:59 CST   [2026-12-26 15:59 UTC]

决策：在 `apps/jadekaninchen` 落地官方 `rune-cli` 开发期热重载配置与一键启动封装，并在仓库根新增 `skills/` 目录沉淀 `using-jadekaninchen-hot-reload` 技能：(1) 工作区根 `apps/jadekaninchen/Cargo.toml` 新增 `[profile.rune-hot]`，`apps/desktop/Cargo.toml` 新增 opt-in `[features] hot = ["rune/hot"]`，新增 `apps/desktop/rune.toml`（`patch = ["src/**/*.rs"]`、`bin = "jadekaninchen"`）；(2) `apps/desktop/src/main.rs` 在 `#[cfg(feature = "hot")]` 下直接编译模块树进 `jadekaninchen` binary tip crate（规避 `dx --hot-patch` 无法热替换 `rlib` 内 `views/*` 的限制），常规构建与发布仍沿用 `jadekaninchen_desktop::app::run()`；(3) 新增 `apps/desktop/scripts/dev-hot.mjs` 与 `package.json` 的 `dev` / `dev:hot` / `dev:restart` / `dev:doctor` / `dev:headless` 脚本，自动指定 `--manifest-path apps/desktop/Cargo.toml`、按需编译缺失的 `apps/daemon/dist/cli.js` 并在 `RUNE_DEV_TARGET_DIR` 逃逸工作区时告警；(4) 不启用 `--cdylib`（当前锁定 rev `c43facd` 的 `App` 未暴露 `HotViewSlot` 且桌面壳禁止 `unsafe`）；(5) 通过 `cargo fetch --locked` 拉齐 `rune/hot` 引入的 14 个外部 crate（全部为 MIT / Apache-2.0 / ISC / LLVM-exception 宽松许可，零 copyleft）并重新生成 `THIRD-PARTY-NOTICES.txt`（`rustExternal=161/162`、`notCachedRust=0`）；(6) 新增 `skills/README.md` 与 `skills/using-jadekaninchen-hot-reload/SKILL.md`，在 `AGENTS.md`、`README.md`、`apps/jadekaninchen/docs/run.md` 与 `docs/truth/frontend/jadekaninchen.md` 建立索引。

原因：此前每次修改 Jadekaninchen Rust 界面都需手工重新编译重启（增量约十余秒），且直接运行 `rune dev` 存在虚拟 workspace 报错、Windows `dx` 默认回退、`main.rs` 调 `rlib` 导致热补丁不生效、系统托盘 `single_instance` 静默退出、外部 `RUNE_DEV_TARGET_DIR` 找不到 daemon、TS daemon 需单独重启以及 `THIRD-PARTY-NOTICES.txt` 门禁等多处隐性陷阱；将入口封装为 `pnpm run dev*` 并将避坑规则固化为仓库级 agent skill，避免开发者与后续 agent 重复踩坑。

## Jadekaninchen 人格卡支持右键菜单「使用 / 删除」

2026-12-26 22:28 CST   [2026-12-26 14:28 UTC]

决策：在外层人格栅栏（`views/persona.rs`）非批量模式下为每张人格卡接入 `on_secondary_press`（兼容鼠标右键及键盘聚焦后的 Menu / Shift+F10），在指针位置通过 `anchored_rect_fit` 弹出根级上下文菜单，包含「使用」与「删除」两项。「使用」直接调用既有 `PUT /api/accounts/:id`（`{ persona: id }`）切换当前人格并复用 daemon 的会话重置与切换播报逻辑；「删除」弹出外层内联确认条（保护 `default` 与当前激活人格），复用统一的 `run_delete_persona` 删除路径。

原因：此前切换或删除单个人格都必须先点进内层编辑页，日常浏览立绘卡片时操作路径过长；右键菜单可直接完成「启用」与「删除」，同时保持内层编辑器与外层批量删除行为一致。

## Jadekaninchen 人格卡底部标题重设计、拖拽横滚与外层批量删除

2026-12-26 21:48 CST   [2026-12-26 13:48 UTC]

决策：修复 `views/persona.rs` 中人格卡底部遮罩 `.pin(None, Some(0.0), Some(0.0), Some(0.0))` 的参数错位，改为 `.pin(Some(0.0), None, Some(0.0), Some(0.0))` 贴底定位，并将生硬黑底粗体改为多段缓动纵向渐变（`linear_gradient`）配 13.5pt / 500 字重、微距字间距与柔和阴影的克制标题；外层横向栅栏容器启用 `scroll_mouse_drag(true)`、`scroll_x_wheel(true)` 与 `scroll_edge_fade(20.0)`，提供惯性鼠标拖拽横向浏览；外层头部新增「批量删除」按钮与多选删除模式（自动保护 `default` 与当前激活人格，支持全选/取消、Escape 退出与内联确认后依次调用 `DELETE /api/accounts/:id/personas/:personaId`）。

原因：原 `.pin` 将 `left` 置为 `None` 而 `top` 置为 `0`，导致人格名位置偏离底部且黑底粗字与立绘冲突；桌面端 `scroll_x()` 默认仅响应触控拖拽，缺少直观的横向拖拽操作；逐个点进内层删除多个人格过于繁琐。

## Jadekaninchen 将人格抽离为独立侧边栏模块并采用横向栅栏式人格卡

2026-12-26 03:10 CST   [2026-12-25 19:10 UTC]

决策：在 `apps/jadekaninchen/apps/desktop` 中将人格管理从账号详情页抽离为独立顶层模块与侧边栏视图（位于概览/会话之后、预设之前，快捷键 `3`，预设与设置顺延为 `4`/`5`），移除 `DetailAnchor::Persona` 及详情页内嵌卡片；外层改为横向栅栏式立绘卡片（`scroll_x()` + 封面 + 底部名称叠层），点击卡片进入左预览右编辑的双栏内层详情，并同步修复多行文本框溢出（采用 PR 197 的 `rune::auto_grow` 方案）。在 `@jadekaninchen/companion` 打包 5 张预设立绘与 4 张新增预设人设（`claude` / `gpt` / `gemini` / `deepseek`，保留 `default` 玉兔），每账号经 `.presets-seeded` 播种一次；daemon 新增 `/api/accounts/:id/personas/:personaId/cover` 读写自定义封面（上限 8 MB，`readJsonBody` 按路由放宽至 12 MB）。

原因：人格编辑原本深嵌在账号详情页且缺乏独立脏检查保护，长正文会越界遮挡按钮。横向栅栏式立绘卡片更符合多角色浏览与切换的直觉，独立人设与封面让每个预设开箱即用。

## Jadekaninchen 移除 Direct-LLM，收敛为纯 ACP 并增加默认 ACP 全局设置与首次引导

2026-12-26 01:43 CST   [2026-12-25 17:43 UTC]

决策：移除 `@jadekaninchen/runtime-direct-llm`、`presets/direct-llm.json`、`phase1-standalone.test.ts` 及前后端全部 Direct-LLM 类型、兼容分支、账号级 `llmApiKey`、`resolveBackgroundLlm`、`llm_auth`、`llm_key_missing`、旧环境变量黑名单（`JADEKANINCHEN_LLM_API_KEY`）与专用脱敏分支（`is_llm_prefix`/`is_llm_compact_key`），以及四语言对应文案。保留 `packages/companion` 中的 `BackgroundLlmPort`/`CostGuard` 契约与 `/api/accounts/:id/cost`（后台记忆压缩直接走本地启发式抽取）。同时在 `GlobalConfig` 新增 `defaultPresetId`（默认 `opencode-acp`），在「设置 → 常规」新增全局「默认 ACP 预设」配置项，并将首次启动引导第 2 步改为直接选择默认 ACP 预设（创建首账号时同步写入全局配置）。

原因：当前开发阶段不保留 Direct-LLM 历史包袱，统一由用户选择的 ACP 预设驱动，减少配置项、错误分支与维护面。

## Jadekaninchen 添加账号改为弹窗，左栏点击账号直达编辑页

2026-12-24 23:57 CST   [2026-12-24 15:57 UTC]

决策：「添加账号」从占用概览区域的整页向导改为覆盖当前视图的对话框，整页三步引导只在没有账号时出现；左栏点击账号（含当前账号）直接打开编辑页，顶栏下拉仍为原地切换。未保存确认由三处页内内联条统一为对话框。模型服务的 401/403 单列为 `llm_auth`，鉴权类错误横幅增加「更新密钥」；Direct-LLM 账号未保存任何密钥时在概览提醒。

原因：旧实现用 `force_onboarding` 让向导盖住概览，而切换账号不会清除它，点当前账号更是直接返回，所以打开添加账号后点任何账号都看不到编辑界面。内联确认条位于滚动页面顶部，滚到下方时看起来像点击无效。LLM 密钥被拒曾显示为 MondChat 鉴权失败，会误导用户去改 `account_key`。

## Jadekaninchen 补拉全部 Rust 依赖缓存并消除第三方声明 `not-cached-on-host` 失配

2026-12-24 02:52 CST   [2026-12-23 18:52 UTC]

决策：针对 `main` 分支 CI `51410216884`（`jadekaninchen-release` 在 `windows-latest` 上校验 `3c7dcb34` 时报 `js-sys 0.3.107` 的 `notices="not-cached-on-host", Cargo.toml="MIT OR Apache-2.0"`），保持 `generate-third-party-notices.mjs --check` 严格比对逻辑不变，通过 `cargo fetch --manifest-path apps/jadekaninchen/Cargo.toml --locked` 拉齐 `Cargo.lock` 全部外部 crate 缓存，并重新生成 `THIRD-PARTY-NOTICES.txt`（`notCachedRust` 由 `26` 降至 `0`）。逐条审计新增的 26 个外部 crate 许可均为宽松许可（24 个为 `MIT OR Apache-2.0` / `Apache-2.0 OR MIT`，`slab 0.4.12` 为 `MIT`，`wasi 0.11.1+wasi-snapshot-preview1` 为 `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT`），零 copyleft、零 `UNVERIFIED`。

原因：此前本机未缓存跨平台与可选目标 crate，生成器写入了 `not-cached-on-host` 占位值，而 `windows-latest` CI 环境缓存了 `js-sys 0.3.107` 后触发严格校验拦截；补齐缓存并固化真实许可可消除跨平台校验失配，无需弱化门禁。

## Jadekaninchen 修复日志脱敏 O(n) 扫描退化、收紧 `has_*` 豁免并拒绝重复许可条目（Item 25 复审修复）

2026-12-24 02:22 CST   [2026-12-23 18:22 UTC]

决策：针对 Item 25 对抗复审 `REQUEST_CHANGES` 落地最小修复：(1) `logic/log_redaction.rs` 将 `try_credential_match` 改为返回 `CredentialScan`（匹配时推进到 `value_end`，未匹配/无分隔符/空值/布尔豁免时跳过已扫完的 `keyword_end`），同时收紧 `is_key_start` 跳过前导 `-`/`_` 连续段回溯判定，避免 `--`/`_-` 触发中段重入与 O(n²) 退化（60 KB `"a--".repeat(20_000) + "x=1"` 实测由 `1364.387 ms` 降至 `0.862 ms`，`has--api-key: true` 与 `has_-api-key: true` 保持不脱敏）；(2) `has_*` 豁免仅保留布尔字面值（`true`/`false`/`0`/`1`/`yes`/`no`，大小写无关），`has_api_key=sk-real-secret`、`has_api_key=realrawsecret`、`has_token=realrawsecret`、`has_secret=realrawsecret` 与 `has_jk_secret_foo=true` 均脱敏；(3) `generate-third-party-notices.mjs` 的 `parseExistingLicenseMap` 用 `seen` 集合拒绝重复键（消除最后一条静默覆盖），并补充单测；(4) 修正 `generate-third-party-notices.mjs` 与 `THIRD-PARTY-NOTICES.txt` 中 cursor PNG 路径为实际存在的 `crates/rune-el/src/input/cursor/*.png` 并重新生成校验通过。

原因：此前未匹配时仅递增 1 字节导致 `--`/`_-` 序列引发 O(n²) 重复扫描与 `has--api-key` 语义不一致，无条件 `has_*` 豁免可能放过非布尔凭证，重复许可条目会绕过 `--check`。

## Jadekaninchen 补齐环境变量脱敏盲区并加固第三方声明校验（Item 25）

2026-12-24 02:07 CST   [2026-12-23 18:07 UTC]

决策：落地两个独立提交修复 R2d 与 R2g 复审遗留的跟进项，零新依赖、不改动 `desktop/**`、`backend/**`、`.github/workflows/ci.yml`、`.github/guardrails/baseline.json`、`Cargo.*` 与 `package.json`。(1) **脱敏规则按分隔符段分类（`logic/log_redaction.rs` + `logic/log_filter_tests.rs`）**：用 `is_key_start` / `is_key_byte` + `is_sensitive_key` 替代原固定词表与下划线边界阻塞逻辑，仅在检测到 `=`/`:` 分隔符后分配并按 `_`/`-` 切段大小写无关匹配，统一覆盖 `*_API_KEY`、`*_ACCOUNT_KEY`、`*_ACCESS_TOKEN`、`*_CONTROL_TOKEN`、`*_TOKEN`、`*_SECRET`、`*_SECRET_*` 与 `JK_SECRET_*`（含 `OPENAI_API_KEY`、`GEMINI_API_KEY`、`MONDCHAT_ACCOUNT_KEY`、`JK_CONTROL_TOKEN`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`、`JADEKANINCHEN_ACCOUNT_KEY`、`ONEBOT_ACCESS_TOKEN`、`JK_SECRET_FOO`/`JK_SECRET_TOKEN` 及 `OPENROUTER_API_KEY`、`JK_BRIDGE_TOKEN`、`x-jk-bridge-token` 等）与 `--api-key=`/`-token=` CLI 旗标。安全权衡：`JK_SECRET_*` 任意后缀均脱敏（对齐 `process-tree.ts`）；非 `JK_SECRET_*` 跳过 `has_*` 布尔存在位（避免误伤仓库自身的 `has_api_key: true` 等字段）与 `env`/`name`/`count`/`len`/`length`/`configured`/`enabled`/`present`/`missing`/`ref` 元数据后缀，裸变量名、空值、`token_count=42`、`tokenizer_name`、`public_key`、`keyboard`、`monkey`、`llm_api_key_env`、`llm-api-key-name` 等保持原样。`log_redaction.rs` 327 行、`log_filter_tests.rs` 347 行（+2 个表驱动测试），`cargo test` 220→222 通过 / 0 失败。(2) **第三方声明 `--check` 强校验（`generate-third-party-notices.mjs` + `THIRD-PARTY-NOTICES.txt` + `guardrails.test.mjs`）**：新增 `VERIFIED_NPM_LICENSES` 钉死 12 个运行期 npm 包许可基准（无 `--staged-dir` 的 repo-only 模式据此检测许可串篡改；传入 `--staged-dir` 时仍以实时 `package.json` 为准）；`main()` 移除 `&& !packagedPath` 使 `--packaged` 模式下同样校验仓库根 `THIRD-PARTY-NOTICES.txt` 与 `stagedDir`；`parseExistingLicenseMap` 新增 `includeUnverified` 选项，校验期保留 `UNVERIFIED` 以触发明确的 `has unverified npm licenses` 报错；对本机 `CARGO_HOME` 已缓存的外部 crate 精确比对 `Cargo.toml` 许可串（未缓存的可选目标 crate 仍跳过以免跨平台误报）；顺手清理过期的 "Known fallback SPDX values" 注释并修正 `rune-svg` / `rune-text-fonts` / `rune-win32` 的上游许可路径归属后重新生成 `THIRD-PARTY-NOTICES.txt`（仅更新该 5 行）。`guardrails.test.mjs` 新增 4 测（41→45 通过），覆盖 repo-only npm 篡改、`serde` 许可篡改、`--packaged` 时仓库根被篡改及 `UNVERIFIED` 报错；全部护栏脚本与变异复现均符合预期。`apps/jadekaninchen/node_modules` 未安装，故跳过 `pnpm` 门禁。

原因：此前 `_` 被当作词字符导致 9 个真实环境变量凭证绕过脱敏；`--check` 仅校验键存在性与汇总计数且在 `--packaged` 时跳过仓库根与 `stagedDir` 比对，无法拦截许可串被改为 `GPL-3.0-only` 的静默回归。按段分类与精确许可字符串比对分别从根因关闭这两处防线缺口。

## Jadekaninchen 拆分 10 个超限与逼近 800 行的 Rust 文件并清零 Rust godFiles 豁免（Rune R2c）

2026-12-24 00:46 CST   [2026-12-23 16:46 UTC]

决策：纯代码搬移拆分 `apps/jadekaninchen/apps/desktop/src/` 下全部 6 个 `baseline.json` 豁免大文件及 4 个逼近 800 行的 `.rs` 文件（一文件一提交，零行为改动、零测试删减、不触碰 `shell/updater.rs` 与 `actions/daemon.rs`）：`views/v1_tests.rs` 789→317 + `v1_onboarding_logs_tests.rs` 271 + `v1_drawers_tests.rs` 214（保留全部 10 处 `crate::demo::apply_scene` 直接调用以维持 `views->demo == 10`）；`logic/log_filter.rs` 788→233 + `log_redaction.rs` 302 + `log_filter_tests.rs` 257（保留 `pub use super::log_redaction::redact_secrets`）；`views/account_detail.rs` 1168→527 + `account_detail_policy.rs` 427 + `account_detail_credentials.rs` 241；`views/overview.rs` 1154→573 + `overview_checklist.rs` 409 + `overview_cards.rs` 193；`views/shell.rs` 1100→466 + `shell_rail.rs` 446 + `shell_batch.rs` 207；`views/presets.rs` 1034→414 + `presets_drawer.rs` 629；`views/onboarding.rs` 1005→351 + `onboarding_steps.rs` 664；`views/settings.rs` 954→330 + `settings_panels.rs` 633；`shell/launcher.rs` 766→541 + `launcher_types.rs` 243（保留全部 `pub use` 再导出）；`logic/account_detail.rs` 718→513 + `account_detail_tests.rs` 207。`.github/guardrails/baseline.json` 同步移出全部 6 条 Rust `godFiles.allowlist` 记录（16→10，Rust 豁免 6→0）；全仓 Rust 最大文件由 1168 行降至 711 行（未动的 `views/logs.rs`）。新增 `mod` 声明均采用既有同级私有模块惯例（`views/mod.rs`、`logic/mod.rs`、`shell/mod.rs`），不放宽分层规则表。全部门禁退出码 0：`cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（219/0）、`check-rust-layers`（102 文件、52 单元边、`views->demo == 10`）、`check-ratchet`、`check-boundaries`、`check-docs`、`guardrails.test.mjs`（37/37）；`apps/jadekaninchen/node_modules` 未安装故未跑 `pnpm` 门禁。

原因：此前 6 个视图文件依赖棘轮豁免，`views/v1_tests.rs`（789/800）与 `logic/log_filter.rs`（788/800）仅剩十余行余量，日常小改即易撞线；按职责边界拆为同层小模块并同步收紧白名单，使后续修复不再触碰 god-file 上限且零 API 漂移。

## Jadekaninchen Windows 发布流水线、更新清单契约、第三方声明与 MIT LICENSE（Rune R2g）

2026-12-24 00:38 CST   [2026-12-23 16:38 UTC]

决策：落地 R2g 四项交付，零新运行时依赖（全部新脚本均为纯 Node）。(1) **更新源契约收敛为仅 semver**：`shell/updater.rs` 删除 `UpdateFeedManifest.build`、`current_build` 参数与不可达的 `has_newer_build` 分支（保留 HTTPS-only、重定向 HTTPS 校验、10 跳上限与未知字段安全忽略），`evaluate_manifest` 仅比较 `compare_semver(&latest, current) > 0`；测试将原 `newer_build_with_same_version_is_available` 替换为 `ignores_unknown_build_field_under_semver_contract` 并新增 `parses_ci_release_manifest_shape`，`cargo test` 197→198 通过 / 0 失败。(2) **Windows 发布流水线与打包加固**：`.github/workflows/ci.yml` 新增 `jadekaninchen-release` job（`windows-latest`，仅 `main` push 或手动 `workflow_dispatch`，`permissions: contents: write`，镜像 Flutter `desktop` 成本策略），执行 `pnpm install --frozen-lockfile` → `pnpm run build:headless`（避免重复编译 debug Rust）→ `node apps/desktop/scripts/pack-win.mjs` → 第三方声明实时核对 → `smoke-package.mjs` → `write-update-manifest.mjs` → 自动以 `--prerelease` 建 `jadekaninchen-latest` Release 并 `--clobber` 上传 `Jadekaninchen-win.zip`、`Jadekaninchen-win.zip.sha256`、`latest.json`（保留 `preview` 作为 GitHub Latest 标记）。`prepare-resources.mjs` 新增 Node 主版本 `>= 22` 校验并在打包时生成 `staged-resources/THIRD-PARTY-NOTICES.txt`；`pack-win.mjs` 改为尊重 `CARGO_TARGET_DIR`、复制并强校验 `THIRD-PARTY-NOTICES.txt`，且在非 `--dir` 模式下缺少 `tar.exe` 时大声报错退出（移除静默跳过 zip）；新增 `smoke-package.mjs`（以 `AbortSignal.timeout` 实现超时，保持 `jadekaninchen.setTimeout` 基线 `16` 不变）覆盖无窗口 `Jadekaninchen.exe --scene overview --tree` 非空 JSON 校验及内置 `node.exe` + daemon 的 `/api/health`、`/api/status` 鉴权、`daemon.pid` 令牌隔离与 `/api/shutdown` 优雅退出；新增 `write-update-manifest.mjs` 生成仅 semver `latest.json` 与 `.sha256` 伴生文件。(3) **第三方许可声明**：新增钉死的 Node.js 22.x MIT 原文 `apps/jadekaninchen/apps/desktop/scripts/node-license.txt` 与生成器 `generate-third-party-notices.mjs`，生成仓库根目录及包内 `THIRD-PARTY-NOTICES.txt`（12 个运行期 npm 包零 `UNVERIFIED`：`protobufjs` 与 9 个 `@protobufjs/*` 为 `BSD-3-Clause`、`long` 为 `Apache-2.0`、`ws` 为 `MIT`；`Cargo.lock` 145 个外部 crate / 共 146 个包，本机 Windows 缓存可验 119 个、其余 26 个平台可选 crate 标 `not-cached-on-host`），并将 `--check` 接入 CI `guardrails` job。(4) **仓库 MIT `LICENSE`**：按 2026-12-22 owner 决定新增根目录 `LICENSE`（MIT，`Copyright (c) 2026 flssr`，对齐 GitHub 仓库属主），`apps/jadekaninchen` 全部 7 个 `package.json` 与 `apps/desktop/Cargo.toml` 补齐 `license = "MIT"`。本地核验钉死的 `anomalyco/rune`（`c43facd477adbae0c5ea95717e046e9df0780620`）为 MIT（`Copyright (c) 2026 Anomaly`），仅 `rune-svg`（`MIT AND BSD-3-Clause`）与 `rune-text-fonts`（`MIT AND OFL-1.1`）使用复合宽松许可，其余已缓存 crate 无 copyleft（仅 `webpki-roots` 为 `CDLA-Permissive-2.0`、`ring`/`rustls*`/`subtle`/`zlib-rs` 等宽松许可），与 MIT 分发完全兼容。同步更新 `docs/truth/deployment.md`、`docs/truth/backend/testing.md`、`docs/truth/frontend/jadekaninchen.md`（写入 Windows 手工冒烟清单）与 `apps/jadekaninchen/docs/desktop.md`；`guardrails.test.mjs` 新增 4 测（37→41），全套护栏、Biome、TS/selftest、fmt/clippy/cargo test 与本地真实 Windows 发布打包 + 冒烟 + 清单生成 + 6 项声明变异/缺文件冒烟变异均已通过。

原因：此前 `updater.rs` 指向的 `jadekaninchen-latest/latest.json` 返回 404 且 `current_build` 未接线，客户端只做外链提示、不做原地替换，展示版本号时混入 `build` 会触发「v0.1.0 可用（当前 v0.1.0）」的误导提示，故统一收敛为仅 semver 契约。捆绑 `node.exe`、`protobufjs`/`ws` 及其传递依赖与 `rune` 均要求随包保留版权与许可声明；将 `pack-win.mjs` 缺 `tar.exe` 从警告跳过改为硬失败，消除发布产物静默缺包的风险。真实 OS 副作用路径（多语言托盘菜单与实时重标、关窗最小化、单实例交接、线上更新源与恢复打开日志）记录为 Windows 手工冒烟清单，首次 `main` 推送后需验证 `jadekaninchen-release` 绿灯与在线 `latest.json` 返回 200。

## Jadekaninchen 落地零依赖种子属性测试并修复 `llm_api_key` 脱敏漏洞（Rune R2d）

2026-12-24 00:17 CST   [2026-12-23 16:17 UTC]

决策：不引入 `proptest` 等新依赖，在 `apps/jadekaninchen/apps/desktop/src/` 新增 `#[cfg(test)] #[path]` 挂载于 `lib.rs` 组合根的三个测试文件：`test_rng.rs`（xorshift64 确定性 PRNG 与 `check_prop`/`check_eq`/`check_true` 共享助手，失败必打印种子与迭代号）、`property_tests.rs`（12 测：脱敏、分页、日志键/计数/筛选单调性、列表与数字/货币/相对时间格式化、ISO-UTC 往返、`compare_semver` 序公理与噪声容错、`encode_uri_component` 往返）与 `domain_property_tests.rs`（10 测：`filter_commands` 单调性、`clamp_mood` 边界/幂等/单调、`build_optimistic_mood` 上限与增量、`persona` 序列化往返/幂等/标签、`preset` 环境行/透传去重/参数/分组、URL 与时区守卫），每测 300–600 次固定种子迭代，总计 22 个属性测试。首轮属性测试即捕获真实生产缺陷：`redact_secrets_masks_generated_bearer_sk_jwt_and_kv`（`seed=0x0000a11ce0000001, iter=70`）发现 `llm_api_key`、`llm-api-key` 与仓库实际环境变量名 `JADEKANINCHEN_LLM_API_KEY` 完全绕过 `logic/log_filter.rs::redact_secrets`（`llm_keyword_end` 扫字母遇到首个下划线即停且只认 `[_-]key`，`api_key` 又被 `is_word_boundary` 把 `_` 当词字符拦下）。按独立安全修复提交落地最小修复：`llm_keyword_end` 显式兼容 `llm[_-]api[_-]?key`，`credential_keyword_end` 固定关键词补 `jadekaninchen_llm_api_key`，并在 `log_filter.rs` 内联回归测试钉死三者（文件 777→788 行，未超 800 上限）；未改写 `check-rust-layers.mjs`、`guardrails.test.mjs` 或棘轮上限。`OPENAI_API_KEY`、`GEMINI_API_KEY`、`MONDCHAT_ACCOUNT_KEY`、`JK_CONTROL_TOKEN` 等相邻环境变量未在本切片扩面，留作后续评估。

原因：遵循零新依赖与确定性复现原则，复用 `lib.rs` 既有的 `#[path]` 归因机制避免放宽分层门禁；属性测试直接暴露示例测试漏掉的 snake_case/kebab-case 凭证脱敏盲区，独立提交修复便于审计与按需 cherry-pick。

## Jadekaninchen 补齐真实关窗/崩溃恢复/单实例流程测试并复钉三处常量（Rune R2b）

2026-12-22 07:45 CST   [2026-12-21 23:45 UTC]

决策：R1d 删除死代码双胞胎后，为 `actions/daemon.rs` 的真实流程补齐 headless 测试，`cargo test` 170→197 通过 / 0 失败，零生产代码行为改动。新增 `actions/daemon_tests.rs`（17 测，经 `#[cfg(test)] #[path]` 挂载）钉死：关窗决策矩阵（quitting 直接 `CloseResponse::Close`；有 `background-close-confirmed` 标记静默收托盘不弹确认；无标记置 `close_confirm` 弹确认且读取不创建标记；标记内容从不解析、无过期——垃圾/空/1970 时间戳同样抑制对话框）；标记写入（`confirm_close_minimize` 写入 daemon home，内容为 `format_iso_utc` 定宽 `YYYY-MM-DDTHH:MM:SS.mmmZ` 加换行，以字节级形状断言 + `parse_ts_ms`/`format_iso_utc` 往返一致 + 写入时刻上下界三重钉死，改用 RFC3339 或本地化格式必红；home 缺失自动建目录；quit 路径从不写标记、也不清除既有标记——生产无清理路径，唯一消失方式是外部删除）；崩溃恢复（`handle_unexpected_exit` 生成 `RecoveryView`：字典键接线、`code=/signal=` 插值、crash log 落盘 `logs/crash-*.log` 且文件内容与 `report_text` 一致、`api_error` 置位；quitting 与已有 recovery 双守卫不写盘不覆盖；无窗口句柄时 `recovery_retry` 只清视图、连接状态保持不半重置；`recovery_copy_diag` 入队剪贴板并 toast，无视图时两者皆静默）；自动启动（`is_auto_launch_supported` 平台判定驱动 `auto_launch_supported`，不支持平台强制关；无句柄 `set_auto_launch` 不粘 busy 并清通知）；两个关停钩子（`shutdown_daemon_sync` 非 session end 只置 quitting/stop 标志、句柄留给有界 cleanup 钩子；`shutdown_daemon_cleanup` 取走句柄保证无 daemon 存活于壳进程之后）。复钉 R1d 丢失断言的三处常量：`BACKGROUND_CLOSE_MARKER_FILE`=="background-close-confirmed"（`lifecycle_tests.rs` 增 3 测：字面值、路径拼接、存在性语义与外部删除）；`app.rs` `APP_ID`=="com.mondchat.jadekaninchen"（新增组合根挂载的 `app_tests.rs` 4 测，同时钉 `on_close_request`→`request_window_close` 委托决策表、`on_reopen` 无句柄不激活、`on_quit_request` 永不 Defer）；`format_clock_time` 非零数位补零（`format.rs` 内联测试直接断言 03:04:05/00:00:00/09:08:07/23:59:59，不再仅经 `format_log_time` 间接覆盖）。`views/v1_tests.rs` 增 2 个对话框接线测试（789 行 ≤ 800 上限）：点「最小化到托盘」真实写盘 ISO-UTC 标记并关对话框；点「退出」置 quitting 且 headless Runtime 的 `shell_request==Some(Shell::Quit)` 证明退出请求抵达运行时。测试基建：`shell/mod.rs` 的 `mod test_support` 放宽为 `pub(crate)`（`cfg(test)` 下才编译，生产零影响），使 actions/app/views 的专用测试文件复用 temp 目录助手而非复制夹具；全部新测试以唯一 temp dir + 从未启动的 `DaemonHandle`（`data_dir()` 是这些流程的唯一 home 来源）定位 home，不用进程级 env 覆盖，并行安全、无网络、无实时 sleep、不依赖开发机状态。明确不覆盖并记录原因：`boot_daemon` 与 `recovery_retry` 完整路径（真实 spawn 进程/线程）、`recovery_open_log` 目标选择（成功路径调 `rune::open_path` 真实唤起 OS 处理器）、`rune::single_instance` 认领（抢占机器级实例锁会与真实运行的 app 竞争）、第二实例进程交接（需要真实第二进程与窗口会话）。门禁全绿：分层 0 违规、`views→demo` 钉死值保持 10（新测试零 `crate::demo` 引用）、实测边 315→333、新增 `app→shell`/`app→i18n` 两个组合根矩阵键（组合根不受限、无钉死影响）；fmt/clippy `-D warnings` 零告警、棘轮/边界/文档/护栏 37/37/pnpm format:check、lint、typecheck、test:headless 70、selftest 7/7 全部通过（CI `jadekaninchen` job 为 ubuntu-latest，新测试全部平台无关）。

原因：R1d 删除的双胞胎 API 的测试曾是 close/recovery/single-instance 语义的唯一覆盖，且活实现与双胞胎已在标记时间戳格式上分叉（`daemon.rs` 用 `format_iso_utc`，被删双胞胎用 RFC3339）——不钉死则未来格式回归（改 RFC3339、本地化格式、去掉毫秒或换行）会静默通过；三处常量（标记文件名、`APP_ID`、时钟补零）同样在 R1d 失去断言。测试只钉可观察行为（决策结果、磁盘文件、状态迁移、运行时退出请求），不钉实现细节；单实例第二启动交接属于 pin 死的 rune 依赖（OS 命名管道/unix socket），本仓可测契约只有身份常量与钩子路由，如实钉死而不假装覆盖真实认领。`test_support` 可见性放宽正是分层门禁 `TEST_FILE_EXTRA` 注释预设的跨层夹具复用路径（"shell provides home-dir helpers"），保持夹具零重复。

## Jadekaninchen 托盘菜单四语言本地化与账户数据轮询错误显式上浮（Rune R2e / R2f）

2026-12-22 07:04 CST   [2026-12-21 23:04 UTC]

决策：修复审计确认的两个真实缺陷（Section E 第 2、3 条），两个提交分别对应 R2e 与 R2f。R2e——托盘菜单不再硬编码中文：删除 `app.rs` 的 `TRAY_OPEN_LABEL`/`TRAY_QUIT_LABEL` 常量，新增字典键 `trayOpen`/`trayQuit`（zh「打开主界面/退出（停止托管守护进程）」、en "Open main window / Quit (stop the managed daemon)"、ja「メインウィンドウを開く/終了（管理デーモンを停止）」、de "Hauptfenster öffnen / Beenden (verwalteten Daemon stoppen)"），经 `i18n::tray_labels` 解析、`state::tray_menu(locale)` 构建菜单（动作 id `open-main`/`quit` 稳定不变）。先做 Rune API spike：`Tray::set_menu` 存在且文档允许任意线程调用（rune-shell `tray/handle.rs:17`），因此运行期可重标、无需"仅构建时生效"的假限制：`Tray` 句柄从 `app.rs` 的进程级 `OnceLock<Mutex<…>>` 静态槽位改存 `State.tray`，运行期语言写入统一收敛到唯一入口 `State::apply_locale`（更新 `locale` 后立即 `set_menu` 重建菜单），`set_locale`（设置页/命令面板切换）、`apply_core_result`（跟随 daemon 配置语言）、`update_config_language_with_previous`（语言保存失败回滚）三条既有路径全部改经该入口；托盘安装在 on ready 时机早于首个排队状态更新（Rune `AppHandle::update` 是排队闭包，无法同步读 State），故提取 `state::startup_locale()`（持久化用户选择优先、否则系统语言）供 `State::new` 与 `install_tray` 共用防止水合漂移。`i18n` 测试 +2：四语言字典各自直接定义两个 tray 键且非空（钉死"不得靠英文回退冒充翻译"），`tray_labels` 与期望译文精确匹配（标签集全量钉死）。R2f——账户数据轮询错误不再被静默吞掉：删除 `api_core.rs` 的 `data.error.is_some() && s.api_error.is_none() && s.status.is_none()` 门槛（该分支从轮询器实际不可达——账户轮询仅在核心轮询成功并经 `apply_account_data_defaults` 设置 `poll_shared.account_id` 后才会发起，此时 `status` 必为 `Some`，分支的净效果就是吞错），改为 `State.account_data_error: Option<String>` + `apply_account_data_error`：成功清空、失败记录首个错误文本，且只在转入错误态或错误文本变化时发一条 `toast_error`（带「查看日志」动作）；固定 2s tick 重复送达同一文本不再通知，无计数器、无状态增长、无重试退避，轮询契约（2s tick、`stop` 标志、守护进程意外退出即 break）不变；陈旧守卫沿用 `apply_account_result` 入口既有的 `active_account_id() != account_id` 早返回（登出/切号/会话替换后迟到的结果整体丢弃），`reset_account_scoped_state` 同步清除该字段；界面用最小诚实改动——「连接详情」抽屉账户主体经既有 `error_box` 增加 `connection-account-data-error` 警告框（标题键 `accountDataErrorTitle`），与平台连接错误区并存。新增键 `accountDataErrorToast`（`{error}` 占位）与 `accountDataErrorTitle` ×4 语言。顺手删除 `apply_account_result` 被 `let _ = tx;` 丢弃的未用 `tx` 参数（审计 B15），单测因此无需伪造 `Tx`。测试 +3：`actions/api_core.rs` 内联 2 个（转入即上浮且仅一次、重复 tick 去重、文本变化再通知、成功清空不通知；陈旧账号结果被丢弃、reset 清场），`views/v1_tests.rs` 渲染 1 个（连接健康 + 数据降级时 `connection-account-data-error` 与 `connection-no-error` 并存，字段清空即消失——钉死视图读的就是该状态字段）。`cargo test` 165 → 170。门禁配套：新 v1 测试使 `views→demo` 实测测试专用边 9 → 10，`guardrails.test.mjs` 的实测图钉死断言、`check-rust-layers.mjs` 交接注释与 `docs/truth/frontend/jadekaninchen.md` 同步更新（`ALLOWED_EDGES` 规则表零改动，45 条层间边不变、0 违规）；真相页标题从「分层边界」扩为「Jadekaninchen 桌面壳（Rust/Rune）」并新增两节承载托盘本地化与账户数据错误状态事实，真相索引链接文字同步；`apps/jadekaninchen/docs/desktop.md`/`run.md` 的托盘与连接状态描述更新。本地验证全绿：`cargo fmt --all --check` 0、`cargo clippy --all-targets -- -D warnings` 0、`cargo test` 170/170、`cargo build` 0、五个护栏脚本 0（guardrails 37/37）、`pnpm format:check`/`lint`/`typecheck` 0、`test:headless` 70/70、`selftest` 7/7、headless 场景 smoke（`--scene settings/overview/connection --tree`）均退出码 0；托盘为原生控件、headless 不安装（`!rune::is_headless()` 守卫），无法经场景树断言，由 i18n 钉死测试与手工冒烟覆盖。零新依赖。

原因：两个缺陷都是用户可见的真实 bug：en/ja/de 用户右键托盘只见中文两项，且已本地化的关窗确认文案指引用户点击一个标签对不上的菜单项；账户数据六端点轮询在核心状态健康时失败会被无声丢弃，概览的成本/心情/记忆/人格数据永久陈旧而无任何提示，违反宪章"显式错误模型、零静默回退"。Rune 明确支持活托盘重标菜单，按任务要求实现运行期跟随而不是虚报平台限制；单一 `apply_locale` 入口消除三处语言写入路径各自为政的漂移面。去重选择"与已存文本比较"而非连续计数或时间窗：2s 固定 tick 下同一故障的重复送达天然静默，故障变化天然可见，零额外状态；toast 复用既有 `toast_error`（带打开日志动作）而不新造通知通道。`views→demo` 实测钉死值 +1 是对冻结断言的如实维护（该边为测试专用豁免边，规则表与环检测不变），按 R2a 既有实践随实测图更新并同步文档，不属于放宽。

## Jadekaninchen Rust 分层门禁复审加固：无回退与大写清单钉死、demo 降为受限层、挂载核验与跨层归因（Rune R2a 二轮）

2026-12-22 06:35 CST   [2026-12-21 22:35 UTC]

决策：按 R2a 对抗复审（REQUEST_CHANGES）加固分层门禁，全部为 `.mjs`/测试/文档改动，0 条 `.rs` 变更。(1) Blocking——"工作区清单缺失时静默回退到旧硬编码源码根"的变异原先全绿存活：loud-failure 测试补两个夹具钉死无回退契约（无工作区清单但旧路径存在完整树与违规时，必须只报 `Cargo workspace manifest not found`；成员声明的 `[lib] path` 缺失时，即使 `src/` 默认树存在且含违规，必须只报 `no discoverable Rust source root`，不得静默改扫 `src/`）。(2) Should——Cargo 清单子集读取器遇 CRLF 失效（JS 多行 `^`/`$` 把 `\r` 当行边界，下一节头匹配吃掉上一节末键行的 `\n`，留下悬空 `\r` 使 `(.*)$` 失配）：实测真实工作区清单（后接 `[profile.dev.package."*"]` 节）CRLF 化即报误导性的 `members is missing or empty`；且真实 `apps/jadekaninchen/Cargo.toml` 带 UTF-8 BOM。两处清单读取统一为 `readCargoManifest`（剥 BOM + `\r\n?`→`\n`），新增 BOM+CRLF 双清单夹具（含第二节与迁移 `rust/` 源码根）钉死。(3) `demo` 从组合根降为受限层（允许集 = 实测 `{forms,i18n,model,state}`）：demo 是场景夹具数据而非接线根，组合根特权属无谓放宽；根仅剩 `lib`/`main`/`app`。(4) 测试文件豁免从纯命名收紧为"命名惯例 + 确实经 `#[cfg(test)]` 挂载（`#[path]` 或同名 `mod` 声明，属性串允许 `pub`/`pub(..)` 可见性），或位于 `tests/` 目录"；未挂载的 `*_tests.rs` 按生产规则处理。(5) `#[path = "…"] mod …;` 挂载的文件按声明方所在层归因，跨层挂载不再能借文件位置洗白边（复审 A4d 攻击面关闭）。(6) 环检测独立性改为表内可构造的证明：`demo→state`（允许）+ `#[cfg(test)]` 挂载夹具 `state→demo`（额外允许）成环仍报 `demo -> state -> demo`。(7) 层间方向表迁出 `docs/truth/backend/testing.md`（该页保留门禁机制与链接），新页 `docs/truth/frontend/jadekaninchen.md` 承载客户端分层真相并登入真相索引；脚本内注释记录交接事项：测试文件边计入环图与 `--print` 矩阵（`views→demo: 9` 为测试专用），未来任何与夹具回边闭环的生产边会被如实报环。`guardrails.test.mjs` 34 → 37；变异 battery 全红验证：静默回退旧根、声明缺失时静默默认 `src/`、去掉 CRLF/BOM 归一、放行全部方向边、跳过环检测、绕过词法器、硬编码单一源码根、词法器要求 raw string 带 `#`（R1c Nit 回归）、豁免不验挂载、跳过 `#[path]` 归因，各自至少杀死一个具名测试；变异仅在 TEMP 副本进行，真实脚本 `git hash-object` 与 HEAD blob 逐一核对一致。

原因：门禁的价值取决于测试能杀死什么——复审证明"发现逻辑静默回退"这类回归可以全绿存活，钉死失败路径与钉死成功路径同等重要；CRLF/BOM 是 Windows 团队真实会发生的清单形态，失效模式虽 fail-closed 但误导（members 明明存在）且成员侧会静默错扫源码根；demo 特权、纯命名豁免与文件位置归因都是能被无意触发的放宽面，按"能收紧就收紧、豁免保持为零"的原则收掉；客户端架构真相按文档分层归位前端目录，后端测试页只留跨端门禁目录与链接，符合"跨模块事实只写一次、模块文档链接引用"。

## Jadekaninchen Rust 分层表经架构论证收紧并补普通 raw string 夹具（Rune R2a 复审 / R1c Nit）

2026-12-22 06:15 CST   [2026-12-21 22:15 UTC]

决策：对 R2a 允许方向表逐边做架构论证而非仅照抄实测图后，把唯一的可疑边类 `views→prefs`（`views/overview.rs` 原 32–38 行两个直接包装 `crate::prefs::{get,set}` 的私有函数，调用点 181/236 行读写清单卡片 dismiss 标记）重分类为违规并机械修复：包装函数删除，调用点改为 `actions::ui_state_get`/`actions::ui_state_set`（新增于 `actions/nav.rs` 末尾，经既有 `pub use nav::*` 导出），行为不变——同一 prefs 读写、同一调用时机，prefs 在测试与 headless 下本就经 `enabled()` 禁用；`cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings` 与 `cargo test`（165 通过 / 0 失败，经 `CARGO_TARGET_DIR` 指向 E 盘规避 C 盘 1.9GB 空间不足，构建产物用后清理）全绿。`views/overview.rs` 1162→1154 行，棘轮白名单上限同步降至 1154；允许方向表收紧（`views` 移除 `prefs`，层间边 46→45），`check-rust-layers.mjs` 注释、冻结断言与真实仓库断言（`views->prefs` 必须不存在）同步更新，0 豁免保持不变。其余边类全部论证保留：叶子层零出边，`format→i18n`、`shell→model`、`ui→theme`、`logic`/`forms` 只达叶子与纯工具，`prefs→shell` 复用 home 目录解析，`state` 作为单一 State 聚合下层数据与服务句柄（`daemon: Option<shell::DaemonHandle>`、构造期 `prefs` 水合、`format::normalize_locale` 派生语言），`actions` 为唯一变更层，组合根在顶端。新增环检测独立性测试：构造 `demo→views`（组合根，允许）与 `views/v1_tests.rs→demo`（测试夹具，允许）两条各自合法的边成环，断言门禁仍报 `dependency cycle demo -> views -> demo`，证明环检测在全部边集上独立于允许表运行。同时关闭 R1c 复审 Nit：raw string 判别性夹具补 4 行无 `#` 的 `r"…"`/`br"…"`（其中 2 行以尾部反斜杠收口，一旦被误当普通字符串解释，转义处理必然吞掉后续真实注释造成串位），CJK/TODO 精确断言由命中行 4/5 扩为 4/7/9；TEMP 副本变异验证（令词法器识别 raw string 要求至少一个 `#`）使该测试红（期望命中 [4,7,9]，实际 [4,8]），真实仓库文件 hash 核对未变。`guardrails.test.mjs` 33 → 34。

原因：从实测图直接推导规则会把存量耦合合法化，门禁将永远无法抱怨宪章真正要消除的分层坏味；逐边论证后仅有表现层直接磁盘 IO 这一类无法在“变更经 actions、视图只读 State”的既定设计（`ui/mod.rs` 自述）下辩护，且修复是纯函数搬移，故按“能机械修复就修复、豁免保持为零”的规则处理而不是入表。环检测若只在方向表之外兜底，允许方向上的新环（如 demo 场景与 views 互引）会静默通过，独立性测试把这一属性锁死。普通 raw string 夹具堵住 R1c 留下的窄假阴性窗口：没有它，要求 `#` 的词法器变异可以全绿存活。

## Jadekaninchen 新增 Rust 分层边界门禁并按 Cargo 工作区发现源码根（Rune R2a）

2026-12-22 05:45 CST   [2026-12-21 21:45 UTC]

决策：新增 `.github/scripts/check-rust-layers.mjs`（纯 Node、零新依赖），把 Rune 桌面壳的模块分层从约定升级为确定性静态门禁，并接入 CI `guardrails` job（位于 `check-ratchet.mjs` 之后、脚本自测之前）。crate 与源码根不再硬编码 `apps/jadekaninchen/apps/desktop/src`，而是从 `apps/jadekaninchen/Cargo.toml` 的 `workspace.members`（支持通配符展开）与各成员 `Cargo.toml` 的 `[lib]`/`[[bin]]` path（缺省 `src/lib.rs`、`src/main.rs`）推导；工作区清单缺失、成员缺 `Cargo.toml` 或成员无可发现源码根时以退出码 1 大声失败。边提取复用棘轮的 Rust 感知词法器（`scanCStyleTokens`，`allowRust: true`），字符串、raw string 与注释中的 `crate::…` 不产生边；`super::` 按文件模块路径加内联 `mod` 嵌套解析，`#[path]` 挂载测试模块导致的歧义目标只在 `crate::` 无歧义拼写下报告；bin 目标经 lib 名（如 `jadekaninchen_desktop::app`）的引用按内部边处理，跨 crate 引用交给 Cargo 边界不重复判定。施工前先实测真实图：82 个 `.rs`、312 条路径引用归并为 46 条层间边、0 环，允许方向表即冻结为该实测集（`model`/`i18n`/`theme` 叶子；`format→i18n`；`shell→model`；`ui→theme`；`logic→{model,format,i18n}`；`prefs→shell`；`forms→{model,logic,i18n}`；`state→{forms,model,prefs,shell,format,i18n}`；`actions→{state,forms,logic,model,prefs,shell,format,i18n}`；`views→{actions,state,ui,theme,logic,forms,model,format,i18n,prefs}`；`lib`/`main`/`app`/`demo` 为组合根可依赖任意层），与任务假设的偏差按实测修正：`prefs` 为假设中不存在的真实层（仅依赖 `shell`），`forms` 实测不依赖 `ui`/`state`（比假设更薄），`state` 实测不依赖 `logic` 但依赖 `forms`/`prefs`/`shell`/`format`/`i18n`，`views` 对 `demo`（场景夹具）与 `shell`（home 目录助手）的 9+1 条边全部来自 `#[cfg(test)]` 挂载的专用测试文件 `views/v1_tests.rs`，故按“专用测试文件（`*_tests.rs`、`tests.rs`、`tests/`）额外允许 `demo` 与 `shell`”的规则收窄而非放宽生产层。当前 0 豁免、0 条 `.rs` 改动；未分类顶层模块、越权方向边与环均报 `file:line`、from → to、允许集与一行修复提示，环报完整路径，`--print` 输出层间矩阵 JSON。`guardrails.test.mjs` 新增 12 个判别性测试（21 → 33，复用 `withTempRepo` 并新增 `rustWorkspaceFiles`/`checkLayerFixture` 助手）覆盖合法图、各越权方向、环命名、字符串/注释/raw string 不算边、`super::` 内联模块解析、第二 crate 与迁移源码根发现、三类大声失败、未分类模块、测试文件夹具边与规则表冻结断言；并在 TEMP 脚手架副本上做 4 组变异验证（放行全部方向边 6 测失败、跳过环检测 1 测失败、去掉词法器 1 测失败、硬编码单一源码根 2 测失败），变异后真实仓库文件 `git hash-object` 逐一核对未变。同步更新 `AGENTS.md` 与 `docs/truth/backend/testing.md` 的门禁清单及允许方向表。

原因：Rune 桌面壳约 1.9 万行 Rust 的分层此前只靠约定与编译器可见性维持，任何上行依赖（如 `logic` 反向引 `state`/`views`）、新 god module 或模块环都能无声进入主分支；实测图恰为严格下降的无环 DAG，因此把允许表冻结为实测集可以做到 0 豁免、0 行为改动，之后新增顶层模块或跨层依赖必须显式改表（冻结断言再挡一层），符合宪章“经典分层、薄层、无环、无 god module”的目标。硬编码单一源码根是 R1c 交接时明确的缺口：按 Cargo 工作区发现后，新增第二个 crate、迁移 `src/` 或重命名成员都仍被扫描，且清单异变时失败信息可操作。门禁为纯 Node 确定性脚本，放在 `guardrails` job 而非 `jadekaninchen` job，保持平台无关与秒级耗时，不触碰 Rust 工具链步骤。

## Jadekaninchen 将 Rust 纳入棘轮并清理 Electron 遗留指标（Rune R1c）

2026-12-22 04:42 CST   [2026-12-21 20:42 UTC]

决策：在 `.github/scripts/check-ratchet.mjs` 中把 `apps/jadekaninchen/apps/desktop/src/**/*.rs` 纳入反杂草棘轮（共享 `scanCStyleTokens` 增加 Rust 模式，处理 raw string、字符/字节字面量与生命周期、嵌套块注释），新增 `cjkCommentLines.rs` 指标（当前 0），把 `.rs` 的 `TODO`/`FIXME`/`HACK`/`workaround` 注释并入既有 `todosAndWorkarounds`（当前 0），并将 6 个超过 800 行上限的 `.rs` 文件按当前真实行数写入 `.github/guardrails/baseline.json` 白名单（`views/account_detail.rs` 1168、`views/overview.rs` 1162、`views/shell.rs` 1100、`views/presets.rs` 1034、`views/onboarding.rs` 1005、`views/settings.rs` 954）；删除已随 `apps/web` 与 Electron 移除而永久为零的 `jadekaninchen.useEffect` 指标、其修复指引与 `apps/jadekaninchen/apps/web/src/` 特判分支，其余仍覆盖现存 TS/Dart/Java 源码的指标与既有 10 个白名单条目保留并核对当前行数无改善。同步在 `.github/scripts/guardrails.test.mjs` 增加 Rust 指标采集、`.rs` 神文件超限/命中上限/白名单文件失效提示、web 遗留清除回归测试及针对 Rust 词法器的判别性夹具（raw/字节串、字符字面量与生命周期、嵌套块注释，15 → 21），并更新 `AGENTS.md`、`docs/truth/backend/testing.md`、`docs/truth/deployment.md` 的门禁清单。

原因：Rust 桌面壳是主要新增代码面，但此前棘轮只扫描 Java/Dart/JS/TS，800 行上限、CJK 注释与 TODO 约束对它完全不生效；`apps/jadekaninchen/apps/web` 删除后 `jadekaninchen.useEffect` 永远为 0 且保留与现行架构矛盾的 Zustand/TanStack 指引，属于死指标；同时补齐已接入 CI 的 `cargo fmt`/`cargo clippy` 门禁文档，避免新人只能从代码猜门禁。

## Rune 客户端接入 cargo fmt 与 clippy CI 门禁（R1a / R1b）

2026-12-22 04:26 CST   [2026-12-21 20:26 UTC]

决策：在 `.github/workflows/ci.yml` 的 `jadekaninchen` job 中，Rust 工具链与缓存之后、依赖安装与编译之前依次执行 `cargo fmt --all --check` 与 `cargo clippy --manifest-path Cargo.toml --all-targets -- -D warnings`（job 的 `working-directory` 为 `apps/jadekaninchen`）；`dtolnay/rust-toolchain@stable` 显式声明 `components: rustfmt, clippy`，因为该 action 默认只装 minimal profile，不声明时两项门禁依赖的 `rustfmt` 与 `clippy` 只能碰巧来自 runner 镜像；R1a 的纯 rustfmt 与 BOM 清理提交 `0174363dc90d3cad56adcfb1763efea6bd0878ee` 已记入 `.git-blame-ignore-revs`。

原因：Rust 桌面壳此前没有任何格式与 lint 门禁，存量 68 条 lib 警告与 5 条 test-only 警告无人拦截；把两项检查固定在 `jadekaninchen` job 前置步骤可尽快失败并在干净 runner 上始终具备所需组件，而将纯格式化提交排除出 blame 可避免业务修改归属被大规模格式 diff 淹没。

## Jadekaninchen Rune 客户端删除死代码与仅自证的测试（Rune R1d）

2026-12-22 04:20 CST   [2026-12-21 20:20 UTC]

决策：删除 `apps/jadekaninchen/apps/desktop/src` 中生产零调用的死代码：整个 `logic/navigation.rs`（Web hash 路由化石，含与 `state.rs` 重复的 `ViewKey`、`StorageLike`/`MemoryStorage` 与 hash/localStorage 读写助手）；`shell/lifecycle.rs` 中仅被自测引用的并行 close/single-instance/recovery API（`handle_window_close_to_tray`、`write_background_close_marker`、`decide_single_instance`、`recovery_action`、`resolve_open_log_target`、`RecoveryChoice`/`RecoveryInfo`/`RecoveryAction`、`CloseOutcome`/`ClosePromptChoice`/`SingleInstanceDecision` 与重复的 `APP_ID`），该文件只保留生产在用的 `background_close_marker_path`/`has_background_close_marker`/`is_auto_launch_supported(_for_platform)`；`logic/shortcuts.rs` 的 DOM 时代半边（`detect_platform`、`ShortcutDefinition`、`ShortcutEvent`、`EditableTarget`、`is_editable_target`、`is_composing_event`、`matches_shortcut`）；`actions/daemon.rs` 的 `launcher_error_phase` 直通函数；`actions/api_settings.rs` 中克隆后即丢弃的 `language` 变量。同步删除上述死代码的 21 个仅自证测试（navigation 10、lifecycle 6、shortcuts 5），`cargo test` 由 186 降为 165 通过；行为零变化。

原因：全仓检索证实这些 API 在生产代码中零调用——`navigation.rs` 无任何外部引用（存活的 `ViewKey` 是 `state.rs` 的那份，视图持久化走 `prefs.rs`）；`lifecycle.rs` 的并行 API 只被 `lifecycle_tests.rs` 与 `shell/mod.rs` 再导出引用，真实关窗到托盘、崩溃恢复与单实例由 `actions/daemon.rs`（`request_window_close`/`confirm_close_minimize`/`confirm_close_quit`/`recovery_retry`/`recovery_copy_diag`/`recovery_open_log`/`recovery_quit`）、`app.rs`（`rune::single_instance`）与 `views/mod.rs` 恢复视图实现；`shortcuts.rs` 死半边是浏览器 UA/DOM 事件模型残留，原生按键在 `app.rs::on_key` 直接匹配 `rune::Key`。双胞胎实现已经分叉（后台关闭标记时间戳：`daemon.rs` 用 `format_iso_utc`，`lifecycle.rs` 用 RFC3339），死代码与其测试只制造虚假信心。真实 close/recovery/single-instance 流程的 headless 测试由后续切片（R2b）针对 `actions/daemon.rs` 补齐。

## Jadekaninchen 桌面壳与 UI 改写为 Rune 原生应用（Headless UI 视觉风格）

2026-12-22 00:39 CST   [2026-12-21 16:39 UTC]

决策：移除 `apps/jadekaninchen/apps/desktop` 的 Electron 主进程与 `apps/jadekaninchen/apps/web` 的 React/Vite 界面，改写为单进程 Rust 原生桌面应用（Rune，pin `anomalyco/rune` `dev` rev `c43facd477adbae0c5ea95717e046e9df0780620`，crate `jadekaninchen-desktop`）。新壳用 Rune `single_instance` 保证单实例、内置 `node.exe` 拉起原有 TS headless daemon（随机回环端口 + 内存 `X-JK-Token` + 版本锁步）、同进程 `ControlClient` 访问 Control API、系统托盘（打开主界面 / 退出并停止托管守护进程）、首次关窗到托盘确认与 `background-close-confirmed` 标记、崩溃诊断日志与恢复对话框、登录项开机自启、GitHub Releases `latest.json` 轻量更新检查；界面使用 Rune 元素树与自建主题/组件库，视觉与无障碍语义参考 Headless UI（浅灰页面、白卡片、细边框、圆角、轻阴影、靛蓝强调色、Inter 字体，支持深色模式）。原 TS packages/daemon、Control API 契约与 `secrets.json`/ACP/护栏边界保持不变；四语言字典离线内嵌，旧纯逻辑与测试移植到 `src/logic`、`src/i18n`、`src/format`、`src/shell`、`src/ui`（headless `Runtime` 测试与 `--scene <name> --snap/--tree` 场景）。打包脚本改为 cargo 构建 release 可执行文件并装入 daemon、`proto/ws.proto`、图标与 `node.exe`，CI `jadekaninchen` job 增加 Rust 工具链与 `cargo build/test`；同步更新 `docs/truth` 对应章节与 `apps/jadekaninchen/docs/`。

原因：Electron 壳叠加 Chromium/React 渲染器带来多进程与较大体积/内存开销，且桌面壳仅承担窗口/托盘/对话框/更新等薄层职责，适合用原生单进程框架承接；Rune 自带 GPU/CPU 渲染、文本编辑、无障碍树与 headless 渲染/元素树工具，便于在 CI 与本地对界面做可重复验证。保留 daemon TS 实现可避免重写已验证的协议/同步/ACP 护栏，同时通过随机端口、内存令牌与同进程回环请求延续最小暴露面的安全边界；视觉采用 Headless UI 的克制文档风可提升信息密度与可读性，并让键盘与读屏交互保持一致。

## Phase 2 P2-14 新增 Feature Map、SyncEngine 属性测试与接入 selftest CI

2026-12-19 03:55 CST   [2026-12-18 19:55 UTC]

决策：新增精简用户视角总表 `docs/truth/feature-map.md`（14 条 `FM-01..FM-14`，固定 5 列，覆盖账号与认证、社交与群、消息与实时同步、媒体与 Jadekaninchen 四组链路，并在 `docs/truth/README.md` 建立索引）。在 `apps/jadekaninchen/packages/core/package.json` 的 `devDependencies` 引入 `fast-check@^3.23.0`（走 npmmirror 更新 `pnpm-lock.yaml`，保留全部 17 处 Linux `libc` 字段、零无关升级），新增 `apps/jadekaninchen/packages/core/src/test/sync-engine.property.test.ts`，用 `node:test` + `fc.asyncProperty` + `fc.commands` 在零生产改动前提下验证 `SyncEngine` 核心不变量（合法状态迁移、单调无重无跳 `conv_seq`、`read_seq` 只前进、断连缓冲清零与首次 `disconnectedAt` 保留、输入态绕过缓冲与陈旧丢弃、有界缓冲溢出）。在 `.github/workflows/ci.yml` 的 `jadekaninchen` job（`pnpm test` 之后）接入既有无头 `pnpm run selftest`，不改动 `cd.yml` / `site.yml` 的 `workflow_run` 链条，并同步更新 `docs/truth/backend/testing.md`。

原因：此前缺少按用户可见能力串联入口、核心不变量与自动化验收锚点的单页总表，`SyncEngine` 状态机仅靠手工用例覆盖，且已实现的 Jadekaninchen `selftest` 端到端 Mock 闭环未进入 PR CI。补齐上述三项可在不改动生产逻辑的前提下，用机器门禁持续守住同步契约与守护进程闭环。

## Phase 2 P2-1 清理 Biz 两条既有环边豁免，实现顶层包 0 豁免严格无环

2026-12-19 02:52 CST   [2026-12-18 18:52 UTC]

决策：将 `CurrentAccountArgumentResolver` 与 `WebConfig` 成对迁入新顶层包 `im.mondchat.biz.web`，`im.mondchat.biz.auth` 仅保留 `CurrentAccount`（12 个 service 与 9 个 controller 的 import 保持不变）。新增仅依赖 JDK 的 `im.mondchat.biz.common.MediaFormats`，承载 `SHA256_REGEX`、`UUID_REGEX` 与 `normalizeSha256(String)`；`AccountRequests` 与 `StickerRequests` 改为引用 `MediaFormats`，`ImageRules` 保留同名编译期常量与委托转发以兼容既有调用方。同步移除 `BizArchitectureTest` 中的两条 `.ignoreDependency(...)` 豁免，使 `im.mondchat.biz.(*)..` 成为 0 豁免严格无环，并更新 `docs/truth/backend/testing.md`。

原因：Phase 1B 为避免阻断门禁曾显式豁免 `CurrentAccountArgumentResolver -> service..`（含 `WebConfig` 所在的 `config -> auth` 隐藏桥边）与 `AccountRequests`/`StickerRequests -> ImageRules` 两条既有跨包边。成对上移 MVC 参数解析装配与下沉纯格式常量即可在不改动业务逻辑、REST 契约、`docs/openapi.json` 及 `CurrentAccount` 引用的前提下彻底消除豁免，防止顶层包依赖继续缠绕。

## Phase 1B 引入架构红线、品味静态护栏与反杂草棘轮

2026-12-18 02:25 CST   [2026-12-17 18:25 UTC]

决策：基于 Phase 1A squash 合并提交 `bdc94e3d46ce7d689f46750400e3c4731fa8facf` 更新 `.git-blame-ignore-revs`（替换分支内临时 SHA）。Java 侧在 `mondchat-biz` 接入 `archunit-junit5` `1.5.1`，新增纯 JUnit 5（无 Docker）的 `BizArchitectureTest`（禁止 `controller..` 访问 `mapper..`/`entity..`、禁止 `@Autowired` 字段注入、禁止 `System.out`/`System.err`/`printStackTrace()`、要求 `entity..` 顶层类带 `@TableName`、禁止顶层包新增循环依赖，仅豁免两条既有跨包边 `CurrentAccountArgumentResolver -> service..` 与 `dto.. -> ImageRules`）与 `BizConfigGuardTest`（禁止 `application*.yml` 与 `@Value` 为密钥/凭据键设置明文非空默认值，禁止 `application*.yml` 与 `logback*.xml` 开启 MyBatis 明文 SQL 参数日志）；同步加固 `DispatchArchitectureTest`，新增禁止数据库依赖（`java.sql..`、`javax.sql..`、`org.postgresql..`、`org.apache.ibatis..`、`com.baomidou..`、`com.mongodb..`）、禁止 `@Autowired` 字段注入与标准流访问。TS/JS 侧在根目录 `biome.json` 开启 `linter`（`preset: "none"`，仅启 0 报错的客观正确性/安全规则，并新增 `.github/guardrails/**` 纳入格式化；通过 `overrides` 的 `style.noRestrictedImports` 阻断 `apps/jadekaninchen/apps/web/src/**` 非测试代码引入 `electron`、`node:*`、Node 内置裸模块与 `apps/desktop`），同时在 `apps/jadekaninchen/package.json` 增加 `lint` 脚本；因存量 28 处 `useExhaustiveDependencies` 告警与 36 处 `noEmptyBlockStatements`（均为合法空 stub 或 `.catch(() => {})` 清理），本阶段不开启这两条规则以免盲改依赖引入竞态/死循环，空 `catch {}` 由独立脚本按 0 容忍拦截。Dart 侧在 `desktop/analysis_options.yaml` 排除生成物后同时开启 `strict-casts`、`strict-inference`、`strict-raw-types` 与 12 条正确性 lint（移除已废弃的 `unnecessary_await_in_return`），仅对 `desktop/lib/dispatch/transport_io.dart` 做等价 1 处局部别名消除以清零 `close_sinks` 误报。新增三个确定性脚本与 `node --test` 自测（`guardrails.test.mjs`）：`check-boundaries.mjs`（补齐相对路径越权到 `apps/desktop`、全量 `builtinModules`、`@ts-ignore`/`@ts-nocheck`、无理由 `biome-ignore` 与空 `catch {}`）、`check-proto-sync.mjs`（唯一 `ws.proto` 校验 + Flutter `ws.pb*.dart` 与 Jadekaninchen `proto.ts`/`dispatch-client.ts` 覆盖核验）、`check-ratchet.mjs` + `.github/guardrails/baseline.json`（按当前实扫精确锁定 10 项指标及 15 个超 800 行既有大文件的只降不升基线）。接入 `.github/workflows/ci.yml`（`jadekaninchen` job 增加 `pnpm run lint`，新增轻量 `guardrails` job），精简更新 `AGENTS.md` 写入编码品味宪法核心原则与机器门禁命令，并同步 `docs/truth/backend/testing.md`。

原因：在不重构业务逻辑、不破坏 REST 契约与 `docs/openapi.json` 的前提下，把架构红线、密钥安全、进程隔离、协议单真相源与代码退化上限全部下沉到确定性静态门禁，避免后续人工与 AI 迭代重新引入跨层耦合、上帝文件或中文/TODO 杂草；对既有跨包边、超长文件与存量中文注释采用显式豁免或棘轮基线（只降不升），避免 Phase 1B 硬翻旧账并把重构安全留给 Phase 2。

## Phase 1A 引入全仓官方默认格式化器与 CI 格式门禁

2026-12-18 00:20 CST   [2026-12-17 16:20 UTC]

决策：新增根目录 `.editorconfig`（UTF-8、LF、末尾换行、默认 2 空格、`*.java` 4 空格、Markdown 保留行尾空白、`*.{bat,cmd}` 保留 CRLF、`*.{ps1,isl}` 保留 UTF-8 BOM）。Java 侧在 `backend/pom.xml` 接入 `spotless-maven-plugin` `3.12.0` + `palantir-java-format` `2.103.0`（仅作用于 `src/{main,test}/java/**/*.java`，启用 `removeUnusedImports`；`palantir-java-format` 自身负责行尾空白与末尾换行）；前端与脚本侧在 `apps/jadekaninchen/package.json` 锁定 `@biomejs/biome` `2.6.11`，于仓库根配置 `biome.json` 覆盖 `biome.json`、`apps/jadekaninchen/**`、`site/**` 与 `.github/scripts/**`，仅启用 `formatter` 并开启 `useEditorconfig: true`（复用根 `.editorconfig` 的 2 空格缩进，其余保持 Biome 官方默认；关闭 `linter` 与 `assist`，并显式排除 `docs/openapi.json`、锁文件、构建产物、`*.html`（保护 `site/index.html` 在 `site.yml` 中的 `sed` 指纹替换）以及 `*.md`/`*.markdown`/`*.yml`/`*.yaml`/`*.svg`（避免 Biome 2.6 默认格式化文档、人格 Markdown 或 YAML 配置））；Dart 侧新增跨平台脚本 `.github/scripts/check-dart-format.mjs`，枚举 `desktop/lib` 与 `desktop/test` 下非生成 `.dart` 文件（排除 `desktop/lib/dispatch/proto/` 与 `*.{pb,pbenum,pbjson,pbserver,g,freezed}.dart`），在 Windows 上直接解析 `dart.exe` 并按每批 40 个文件调用 `dart format --output=none --set-exit-if-changed`（避免 `shell: true` 拆参与命令行长度上限）。三端门禁分别接入 `.github/workflows/ci.yml` 的 `test`、`jadekaninchen` 与 `frontend` job（`frontend` job 显式安装 Node 22），不改变 `cd.yml` / `site.yml` 的 `workflow_run` 触发链条。提交严格拆分为「配置与门禁」「纯全仓自动格式化」「`.git-blame-ignore-revs`」三步，不混入任何业务逻辑或 lint 规则改动。

原因：在进入 Phase 1B 架构边界与静态分析收紧前，先统一三端官方默认格式并把一次性机器格式化隔离在独立提交中记入 `.git-blame-ignore-revs`，避免后续规则与逻辑 diff 被格式噪声淹没。关闭 Biome 的 `linter`、`assist` 与 HTML 格式化，以及排除 `docs/openapi.json` 和 protobuf 生成文件，确保本次改动零语义风险且不破坏契约快照与官网发布流程。`.editorconfig` 为 `*.{ps1,isl}` 保留 UTF-8 BOM，是因仓库内现有 4 个脚本/语言文件均带 BOM，PowerShell 5.1 与 Inno Setup 依赖它正确识别中文内容。

## Phase 0 补齐 CI 校验并让 CD 与官网等待 CI 通过，移除旧 OneBot 桥

2026-12-17 23:10 CST   [2026-12-17 15:10 UTC]

决策：`ci.yml` 新增 `jadekaninchen`（Node 22 + pnpm 9.15.9，执行 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm build`、`pnpm test`，跳过 Electron 二进制下载）、`site`（JavaScript 语法、`site/index.html` 本地资源与关键文件校验）与 `docs`（全仓 Markdown 相对链接、禁止 `integrations/` 目录与 `docs/reports/` 施工草稿）校验；把 `apps/jadekaninchen` 的 `typecheck` 脚本从与 composite 项目不兼容的 `tsc -b --noEmit` 改为 `tsc -b`。`cd.yml` 与 `site.yml` 的自动触发由 `push main` 改为 `workflow_run` 监听 `CI` 的 `completed`，严格限定结论 `success`、事件 `push`、`head_branch` 为 `main`，checkout、镜像 tag 与部署统一使用 `workflow_run.head_sha`，保留 `workflow_dispatch` 手动应急触发；`site.yml` 在自动触发时用 `git diff` 检查该提交是否改动 `site/`，未改动直接跳过；`prune` 仅在 `deploy` 成功后执行。删除 `integrations/`（旧 OneBot 桥与 DSH 插件），把桌面端打包仍需要的 `icon.svg` 移到 `apps/jadekaninchen/apps/desktop/assets/icon.svg` 并更新脚本路径；删除旧连接教程、过时的 `ux-plan.md`/`ux-research.md` 与 `docs/reports/` 报告，更新 README、`docs/truth/` 与 `apps/jadekaninchen/docs/` 的当前事实。

原因：此前 `push main` 时 CI 与 CD 并行，CI 红灯仍可能发布生产；`site.yml` 切到 `workflow_run` 后无法再用 `push.paths` 过滤，需改用 `git diff` 保持未改 `site/` 时跳过部署。旧 OneBot 桥与 DSH 插件已被 `apps/jadekaninchen` 桌面端取代，继续保留会留下无维护代码、死链与过时教程。补齐静态站点、文档链接与 Jadekaninchen 的自动化校验，让坏资源、死链和一次性草稿在合入前被拦住。

## 未知路径回 404，不再按未分类 500 记堆栈

2026-12-11 15:47 CET   [2026-12-11 14:47 UTC]

决策：`ApiExceptionHandler` 单独处理 `NoResourceFoundException` 与 `NoHandlerFoundException`，返回既有错误信封的 `404 not_found`，不记 ERROR 堆栈。扫描器常见的 `/.env`、`/.git/*` 等未知路径同样走这里；OpenResty 的额外拦截不在本次改动内。

原因：路径写错和扫描器探测本来就不是服务端错误，原实现把它们归入「未分类的服务端错误」记满堆栈并回 500，既污染错误率也淹没真正的 500；静态资源缺失与不存在路由都应在入口收敛成 404。

## 补上生产 CAPTCHA 环境变量 CD 写入

2026-12-11 02:50 CST   [2026-12-10 18:50 UTC]

决策：在 `.github/workflows/cd.yml` 中新增「补齐服务器 CAPTCHA 配置」步骤，照 `MONDCHAT_MAIL_*` 同一模式将仓库 secrets `MONDCHAT_CAPTCHA_PREFIX`、`MONDCHAT_CAPTCHA_EKEY`、`MONDCHAT_CAPTCHA_SCENE_ID`、`MONDCHAT_CAPTCHA_AK_ID`、`MONDCHAT_CAPTCHA_AK_SECRET` 幂等追加进服务器 `<deploy-dir>/.env`（只追加缺失键、不覆盖已有值、改前备份、补齐尾换行、`chmod 600`、`trap` 清理临时文件、单个或全部缺失跳过不失败）。`MONDCHAT_CAPTCHA_REGION` 与 `MONDCHAT_CAPTCHA_ENDPOINT` 由 `infra/prod/compose.yaml` 默认值（`cn` / `captcha.cn-shanghai.aliyuncs.com`）兜底，仅当设置了同名 secret 时才写入 `.env`；`MONDCHAT_LIMIT_EMAIL_CODE_*` 与 `MONDCHAT_MAIL_CODE_*` 均有安全默认值，不经 CD 写入。

原因：PR #136 合并并部署后，`GET /api/auth/captcha-config` 返回 `503 captcha_unavailable`。`compose.yaml` 已声明传递 `MONDCHAT_CAPTCHA_*`，但此前 CD 只补齐了 OSS 与 MAIL，服务器 `<deploy-dir>/.env` 缺少这组键导致容器内全空。补上 CAPTCHA 的 CD 写入步骤即可让下次部署自动生效，同时保持 `.env` 不覆盖已有人工值。

## 补上生产 DirectMail 发信配置管道

2026-12-11 02:30 CST   [2026-12-10 18:30 UTC]

决策：照 PR #133 的 OSS 管道，为注册邮箱验证码补生产发信配置。`infra/prod/compose.yaml` 把六个 `MONDCHAT_MAIL_*` 传给 Biz，并做与 OSS 相同的嵌套回退（`${MONDCHAT_MAIL_X:-${MAIL_X:-default}}`），`mode` 默认 `log`，`host` / `port` 默认 `smtpdm.aliyun.com` / `465`；`cd.yml` 在 `docker compose pull/up` 前通过 SSH 把 GitHub secrets `MONDCHAT_MAIL_MODE`、`MONDCHAT_MAIL_HOST`、`MONDCHAT_MAIL_PORT`、`MONDCHAT_MAIL_USERNAME`、`MONDCHAT_MAIL_PASSWORD`、`MONDCHAT_MAIL_FROM` 中已设置的键补进服务器 `<deploy-dir>/.env`：只追加缺失键，不覆盖已有值与其它行，改前备份、改后 `chmod 600`；某个 secret 缺失时跳过该键并打印提示，六个都缺失时整步跳过，都不让部署失败。`.env.example` 与部署文档写清默认 `log`、生产必须 `directmail`、SMTP 固定 `smtpdm.aliyun.com:465(SSL)`，以及 `From` 必须是登录的发信地址本身。

原因：注册验证码业务代码（PR #136）只读 `MONDCHAT_MAIL_*`，而生产此前没有把任何 MAIL 变量送进容器，也没有 CD 补齐步骤；直接合入会让 `mode` 停在 `log`，用户注册收不到验证码。嵌套回退沿用 #133 的结论：`${VAR:-}` 会把空串注入，Spring 认为「存在但为空」，服务器 `.env` 里的旧名 `MAIL_*` 不会生效。阿里云侧发信域名与发信地址已就绪，实测带显示名的 `MoonChat <noreply@mondchat.com>` 会被 535 拒绝，因此 `From` 只能是裸地址。该 PR 必须与 #136 同批或更早上线；#136 的 `compose.yaml` / `.env.example` 里已有同名变量，合并时以本 PR 的嵌套回退版本为准，避免 YAML 重复键。

## 修复生产 OSS 配置：嵌套回退与 CD 补齐

2026-12-10 02:15 CST   [2026-12-09 18:15 UTC]

决策：`infra/prod/compose.yaml` 的四个 `MONDCHAT_OSS_*` 改为嵌套回退（`${MONDCHAT_OSS_X:-${OSS_X:-}}`，含 bucket/endpoint）；`cd.yml` 在 `docker compose pull/up` 前通过 SSH 把 GitHub secrets `MONDCHAT_OSS_ACCESS_KEY_ID`、`MONDCHAT_OSS_ACCESS_KEY_SECRET` 补进服务器 `<deploy-dir>/.env`，可选 `MONDCHAT_OSS_BUCKET`、`MONDCHAT_OSS_ENDPOINT` 缺失时分别写默认 `<private-oss-bucket>` 与 `<oss-endpoint>`。只追加缺失的 `MONDCHAT_OSS_*`，不覆盖已有值与其它行；改前备份 `.env.bak.<时间戳>`，改后 `chmod 600`；密钥只经 step env 与 stdin 传输，不写日志。AK/SK secret 缺失时跳过补齐并继续部署。`.env.example` 同步写清两种前缀与回退关系。

原因：线上上传头像/表情一直回 `503 upstream_unavailable`，而 CD 与健康检查都成功。主因假设是 Compose 把未设置的 `MONDCHAT_OSS_*` 以空串注入容器，Spring 认为「存在但为空」成立，`application.yml` 不会回退到服务器 `.env` 里已经配好的 `OSS_*`，Biz 因此拿到空 AK/SK；同时 CD 从未把 OSS 密钥写进服务器 `.env`，线上实际变量名也无法确认，所以两层都要铺：compose 嵌套回退让旧名生效，CD 幂等补齐新名避免换机遗漏。只追加不覆盖，保留服务器上人工调整过的值。

## 扩容生产 Redis 内存上限并显式配置 noeviction

2026-12-08 01:07 CST   [2026-12-07 17:07 UTC]

决策：将 `infra/prod/compose.yaml` 中 Redis 容器 `mem_limit` 从 `96m` 调整为 `256m`，并显式配置 `redis-server --maxmemory 192mb --maxmemory-policy noeviction`。

原因：2C4G 宿主机原四个容器 `mem_limit` 合计仅 1.28G，Redis 的 96m 余量偏紧；扩容到 256m 并把 `maxmemory` 设在 192mb，为 jemalloc 碎片与连接缓冲留出 64m 空间，避免容器先于阈值被 OOMKill。使用 `noeviction` 而非 `allkeys-lru`，避免淘汰 Dispatch 的 `mondchat:route:*` 路由 key 导致推送 `MISSING` 或连接关闭。变更会重建 Redis 容器并触发客户端重连，需在低峰部署，并持续观察 `used_memory`、`used_memory_rss` 与 `mem_fragmentation_ratio`。

## 合并本地 Jadekaninchen 多账号与 Windows 安装器

2026-12-06 19:52 CET   [2026-12-06 18:52 UTC]

决策：把本地跑通的 Jadekaninchen 多账号改造（`src/manager.js`、账号清单、账号级人格/记忆/桥、面板添加/切换/移除）与 `desktop/installer/` 安装器一起并进 main。安装器用 Inno Setup 6 打 CI 的 Release 产物（`build.ps1 -PayloadDir ... -Version ... -Build ...`），卸载器是自绘的 `uninstaller/uninstall.exe`。日常升级通道不变：仍走 `{app}\updater\update-mondchat.ps1` + preview 的 `latest.json`，客户端内「检查更新 / 立即更新」和桌面「更新 MondChat」是同一个脚本；安装包只负责全新安装与旧更新器迁移。

原因：多账号只在本地跑，长期不合并会让 main 与用户机器上的插件行为分叉；安装器进仓库后新用户不必手动解压绿色包、卸载也有正规入口，同时不引入第二套更新逻辑。

## 私聊输入状态改为 WS 本节点瞬态转发

2026-12-06 22:31 CST   [2026-12-06 14:31 UTC]

决策：只做私聊“对方正在输入”。客户端在已读上报成功、`read_seq` 前进后的 2 秒内开始输入时启动输入会话；启动后持续输入每 2 秒最多通过 `ClientFrame.TypingSignal` 发一帧，停止输入 5 秒后会话失效。Dispatch 校验 READY、目标账号与连接级 1 秒节流后，构造 `ServerFrame.Typing { sender_id, sent_at, expires_in_ms=5000 }`，按本地 `ConnectionRegistry.byAccount(peer)` 转发给对端在线连接；对端离线、不可写或写失败直接丢弃，不重试、不关闭聊天连接。接收端只对好友显示，拉黑/非好友忽略；消息到达、断线、登出立即清除，5 秒 TTL 兜底。这条路不访问 Biz、PG、Redis 路由，不进入消息、未读、历史、快照或 SYNC 缓冲。

原因：输入状态是纯提示，写 PG 或再走 Biz REST 都过重；只有私聊意味着接收人唯一，当前生产又是单 Dispatch 节点，本地 Registry 足以直接转发。代价是 Dispatch 不再对输入状态做关系校验，2 秒规则由客户端执行；多节点部署时需要补节点间转发，否则该提示只在本节点生效。

## 群人数接口与聊天页人数刷新

2026-12-06 21:31 CST   [2026-12-06 13:31 UTC]

决策：Biz 新增 `GET /api/rooms/{roomId}/member-count`，要求有效成员，返回 `{member_count}`；前端在打开群聊与关系轮询时刷新当前群人数，群详情/成员列表也回写同一份缓存；`room_full` 错误文案补齐四语言。

原因：聊天页原先只有打开群资料后才有成员数，标题与列表经常只显示「群聊」而没有人数。轻量接口避免为了一个数字拉群详情或成员列表；轮询只刷新当前群，避免 N 次请求。

## 群成员上限改为 200

2026-12-06 21:10 CST   [2026-12-06 13:10 UTC]

决策：群有效成员上限为 200 人（含群主）；自助加群与拉人都在同一事务内先 `select ... for update` 锁 `room_info` 行，再按 `room_member` 有效行计数，满员返回 `409 room_full`。本次只落后端规则、错误码与测试，前端文案与 i18n 后续再补。

原因：原规则没有人数上限；只做计数不加锁时，两个并发加群可能同时看到 199 人并一起写入。锁群行把“计数 + 写成员”串行化，且不改变已有成员、退群与群主规则。

## 批量推送账号消息

2026-12-06 20:46 CST   [2026-12-06 12:46 UTC]

决策：新增内部 `PushBatch`，`PushBatchRequest.requests` 承载多个现有单账号 `PushRequest`；Biz 按 target 分组后以 64 条请求、1MB、512 个 target 为上限分块，每个 target 一次 RPC。Dispatch 一次校验整批，`LocalPushService.pushBatch` 展平所有 target 后只做一次有界等待，返回 accepted/missing 计数。`PushBatch` 的单项上限为 64 条请求、2MB、1024 个 target。

原因：群消息原先每个收件账号一次同步 gRPC，100 人群就是 100 次串行 RPC，长期占住 Biz 通知线程。批量信封把 RPC 次数降到按节点计，同时保持“每个条目只面向一个账号、一份已序列化 payload”的账号隔离边界；通知仍是提交后、有界、不重试、不改变 REST 结果。

## 批量查询 Dispatch 路由

2026-12-06 20:41 CST   [2026-12-06 12:41 UTC]

决策：Biz 路由查询改为按账号批量：先 pipeline `SMEMBERS` 所有账号索引，再 pipeline `HGETALL` 所有 connection 路由；无效索引仍精确 `SREM`。

原因：100 人群消息原先每账号一次 `SMEMBERS`、每连接一次 `HGETALL`，串行往返约 200 次；pipeline 把网络 RTT 降到 2 次，命令数仍是 O(N)。账号级校验与“只清当前错误 connectionId”的边界不变。

## 批量写入成员会话状态

2026-12-06 20:34 CST   [2026-12-06 12:34 UTC]

决策：群消息发送事务内的 `ensureState` 从每个收件人一次改为 `ensureStates` 多值 upsert，按 200 行分块（与群成员上限一致）。

原因：100 人群消息原先在发送事务内产生 100 次 PG 往返，事务时间被成员数放大；多值 upsert 把往返降到 1 次（200 人上限下一批即可覆盖），保持 `on conflict do nothing` 的幂等语义不变。

## 复用 Dispatch 消息通知 payload

2026-12-06 20:31 CST   [2026-12-06 12:31 UTC]

决策：Biz `DispatchPublisher` 按 `(conversation_ref, unread_delta)` 缓存消息 payload，同一条群消息最多编码两次；删除按 connection 计算 Base64 payload 分组键的冗余逻辑。

原因：消息 fan-out 按收件人重复编码 protobuf、重复 Base64；群消息只有发送者 `0` 与其他接收人 `1` 两种 payload，重复部分纯属 CPU 与分配浪费。

## Dispatch 按空闲时间回收连接

2026-12-06 20:30 CST   [2026-12-06 12:30 UTC]

决策：Dispatch `Connection` 记录最后一次成功解码的入站帧时间，并按 `3 × heartbeat-interval` 的 idle deadline 关闭连接；任意认证/心跳帧都会重置计时。

原因：原设计没有服务端静默判死，半开连接会持续占用 WS Channel、路由与账号索引，并每 30 秒替它续 Redis TTL，最坏可拖到 JWT 的 7 天。本次不改 WS/gRPC 协议，也不改变通知失败不重试、不改变已提交请求结果的边界。

## 修复本地 Dispatch 网关默认与 OneBot 关闭路径

2026-12-05 22:15 CST   [2026-12-05 14:15 UTC]

决策：Biz 的本地 `mondchat.dispatch.gateway-url` 默认值从 `ws://localhost:10510` 改为 `ws://localhost:10510/im`，`DispatchProperties` 的兜底值同步修改；`SessionApiTest` 断言 `/api/sessions` 下发的网关地址以 `/im` 结尾。OneBot 的 `createDispatchConnection` 增加统一的 `closeSocket()`，在清理状态前保存当前 socket 并真正调用 `close()`；`fail()`、心跳超时、协议错误、READY 超时与主动 `stop()` 都走这一条路径。`selftest.mjs` 增加服务端收到 close 且显式 stop 不触发 `onClose` 的回归。

原因：Dispatch 的 WS server 只接受 `/im`，本地默认地址没有路径会让客户端和 OneBot 在真实联调时握手 404；生产环境仍要求显式配置完整 `/im` 地址，不改变对外契约。OneBot 原先 `cleanup()` 先置空 socket，导致 stop/失败路径的 `socket?.close()` 实际为空操作，旧连接要等 JWT 过期才消失；统一关闭函数避免资源泄漏和重复 `onClose`。

## Dispatch 接入与投递分层重构

2026-12-05 21:25 CST   [2026-12-05 13:25 UTC]

决策：`mondchat-dispatch` 主源码改为 `access/{ws,grpc}`、`service/{connection,push}`、`repository/route`、`auth`、`runtime`、`config`。`ConnectionRegistry` 只做本地连接的 add/remove/find/all/snapshot；`ConnectionFactory` 构造连接；WS access 建 Transport/Executor 后经 Factory 创建并注册；Runtime 只决定节点启停与按 Registry 关闭连接。`ConnectionTransport` 与 `ConnectionExecutor` 分离，Netty 帧编解码留在 access；gRPC 的批量推送编排抽到 `LocalPushService`，诊断查询改读 Registry `ConnectionSnapshot`。Push 契约把 `expected_account_id` 从 `Target` 提升为 `PushRequest` 请求级字段，Biz 同步只填 `connection_id`；旧 Target 字段号与名称保留 reservation。Dispatch 控制台日志改为 Logback `AsyncAppender`（`neverBlock`），避免 WS 失败路径日志在 EventLoop 上同步等待 stdout。新增 ArchUnit 主源码依赖约束测试。

原因：原扁平结构让 Runtime、Connection 与 gRPC access 同时承担装配、协议和生命周期，Redis 路由适配也与连接状态机混在一起，后续改动容易绕过 READY/账号校验或引入 service locator。显式端口与 Registry/Factory 分离让状态机保持 plain Java，Netty/gRPC/Redis 细节集中在对应 adapter；请求级账号让“单请求单账号”由 schema 表达，避免每个 target 重复携带并消除混合账号的运行时分支。失败路径日志若同步写 stdout，stdout 背压会反压 Netty EventLoop；异步 appender 把日志 IO 从连接线程移走。Biz 与 Dispatch 继续同版本成对发布，不做旧 Target 账号字段兼容。

## Jadekaninchen 支持多 agent 账号与账号级人格/记忆

2026-12-04 23:51 CET   [2026-12-04 22:51 UTC]

决策：在 `integrations/jadekaninchen` 增加 `src/manager.js` 管理多个 MondChat agent 账号，账号清单写 `$DSH_HOME/mondchat/accounts.json`；每个新账号使用独立的 `accounts/<id>/` 目录保存桥、密钥、`personas/`、三层记忆、心情、`state.json` 与 DSH 工作区，旧单账号继续用根目录并自动登记为 `default`。面板增加账号切换、添加/改名/移除、一键启停；添加账号只需名称与一次性 account_key，端口从 6700 起自动分配，桥默认自动启动。唤醒提示词新增 `<self>` 固定当前账号，多账号会话标题带账号名。全局时区/语言/群聊/心情/余额/报错仍写 profile patch，人格与桥按账号独立。

原因：MondChat 每个 agent 账号各有一把一次性密钥，用户需要同时运营多个人格与记忆互不串线的 agent；旧实现一份配置只能接一个桥、一套记忆和人格，手动为每个账号开端口对新手不可行。账号级目录让删除/迁移/备份都按账号闭环，旧安装零配置继续可用。

## 彻底移除 Turms 运行时与生产残留

2026-12-04 21:20 CST   [2026-12-04 13:20 UTC]

决策：从仓库删除 Turms 子模块、Turms 限流插件、Admin 客户端、投影 outbox、legacy 凭据/已读分支、`infra/turms` 编排与 smoke，以及对应测试；新增 V10 迁移删除 `domain_event`、`account.turms_sync_state`、`room_info.turms_group_id/turms_sync_state`，保留账号、群、成员与消息等业务行。CD 在部署前幂等清理服务器 `<deploy-dir>/.env` 中的 Turms 变量、Turms JWT 密钥、旧 Turms/Mongo 容器、镜像与 Mongo 卷，并删除旧 GHCR Turms 包；PG/Redis 数据卷不动。

原因：`8f6153da` 已定稿自有 Dispatch，Turms 不再在运行链路；保留 legacy 双轨会让配置、测试与部署继续为不存在的能力付费，也会让服务器残留卷和镜像继续占用空间。V10 只删除 Turms 专用结构，不触碰业务数据；PG 仍是消息与业务真相。

## Biz 与 Dispatch 共用 Redis DB0

2026-12-04 05:45 CST   [2026-12-03 21:45 UTC]

决策：生产 Compose 把 Biz 的 `SPRING_DATA_REDIS_DATABASE` 从 `1` 改为 `0`，与 Dispatch 的路由同库；路由、限流、去重各自使用独立 key 前缀。

原因：Biz 的 `DispatchRouteStore` 用默认 `StringRedisTemplate` 查 `mondchat:route:*`，而 Dispatch 在 DB0 注册；Biz 配成 DB1 后永远查不到路由，提交后通知静默丢失。表现为所有客户端与 agent 收不到实时消息（未读快照仍正确），测试环境的两个进程默认同一逻辑库，所以没暴露。拆分独立路由连接模板可以保留 DB1 限流，但当前最小修复是同库 + 前缀隔离。

## OneBot 桥升级到 Dispatch

2026-12-04 05:20 CST   [2026-12-03 21:20 UTC]

决策：`integrations/onebot` 从 `turms-client-js` 切到 Dispatch：`POST /api/sessions` 取 `dispatch.gateway_url/credential`，用二进制 Protobuf WS 收 `MessageCreated`，发送走 `POST /api/conversations/{dm|room}/{ref}/messages`；心跳、退避重连和凭据续期由桥内处理。群/私聊直接使用 `conversation_ref`（业务 `room_id` / 对端账号 id），删除 Turms group id 双向映射。新增 `dispatch.mjs` 与 `ws.proto` 副本，`selftest.mjs` 覆盖帧、READY、心跳、事件与切段。

原因：新后端已移除 Turms，旧桥拿不到 `session.turms`，Jadekaninchen 无法收发；桥必须按新协议升级，否则 agent 侧永久离线。教程见 `docs/guides/jadekaninchen-mondchat.md`。

## Dispatch 事件循环续住进程

2026-12-04 03:40 CST   [2026-12-03 19:40 UTC]

决策：Dispatch 的 Reactor Netty `LoopResources` 改为非 daemon 线程。

原因：Dispatch 不是 Spring Web 应用，gRPC 与 Netty 事件循环原先都是 daemon；主线程返回后 JVM 以 0 退出，容器被 `restart: unless-stopped` 反复拉起。首次生产部署时表现为启动成功后约 10 秒退出、`/health` 间歇可用；本地直接 `java -jar` 可复现，改为非 daemon 后进程与健康检查持续存活。

## 客户端接入 Dispatch

2026-12-04 02:40 CST   [2026-12-03 18:40 UTC]

决策：Flutter Web 与 Windows 壳接入 Dispatch `/im`：共用 `lib/dispatch/` 的 Protobuf 帧与 WebSocket 传输，READY 后先 SYNC 快照再归并缓冲；发送、历史与已读改走 Biz REST，未读与预览只认完整 `ConversationState`。删除 Turms 客户端、本地读时间基线、`turms_group_id` 映射，以及新协议没有的输入状态与撤回入口。

原因：Dispatch 后端已定稿并按四容器发布，旧客户端连不上新链路；客户端与后端必须同版本发布。输入状态与撤回不在新 WS 协议里，保留入口只会产生永不成功的请求。

## Dispatch 租约、探测与部署版本收紧

2026-12-04 00:02 CST   [2026-12-03 16:02 UTC]

决策：EventLoop 拒绝回调时进入完整关闭与 Redis 清理流程，不再直接置 CLOSED；READY 后安排独立 `lease_deadline` 强制关闭定时器，并在心跳与续期继续检查 JWT `exp`；Dispatch 在已发布的 `10510` 上增加只读 `/health`，容器与 CD 不再依赖 Alpine `nc` 或探测内网 `10511`；CD 部署显式导出本次提交 sha 作为 `MONDCHAT_BIZ_TAG`，两个镜像按同一 sha pull。

原因：review 发现关闭路径可能跳过清理、租约只依赖续期回调、READY 后身份过期无人检查、宿主探测未发布端口，以及依赖 `nc` 和 `latest` 的部署不确定性。这些都会造成静默的路由残留、越期连接或部署假成功/假失败，均属可验证的硬边界问题。

## 定稿 Dispatch 消息架构

2026-12-03 22:15 CST   [2026-12-03 14:15 UTC]

决策：消息、会话、已读与可见范围由 Biz 独占写入 PG；新增 `mondchat-dispatch` 提供 WS 接入、Redis 路由租约与本地 Protobuf 投递。会话只用 `conv_seq` 排序，未读、已读响应与已读事件共用完整 `ConversationState`。提交后通知有界、不重试，READY/SYNC 状态机与账号级 payload 隔离作为硬边界。生产改为 PostgreSQL、Redis、Biz、Dispatch 四容器，同仓库版本成对发布。

原因：去掉 Turms 数据面与全局事件排序器，避免消息身份、会话顺序和跨账号投递语义分散；完整状态与客户端 SYNC 规则解决快照/事件竞态、缺口和最后事件丢失。Web 状态在内部 `conversation_id` 外增加 `conversation_type`/`conversation_ref`，使客户端能直接调用对应已读/历史 REST 路径。Turms 历史不迁移，客户端实际适配与 agent 桥升级不在本轮范围。

## 目录

- [客户端改走绿色包更新](#客户端改走绿色包更新)
- [Dispatch 租约、探测与部署版本收紧](#dispatch-租约探测与部署版本收紧)
- [定稿 Dispatch 消息架构](#定稿-dispatch-消息架构)
- [部署判活与密钥属主口径](#部署判活与密钥属主口径)
- [P3 验收通过，#72 关闭](#p3-验收通过72-关闭)
- [发布 MondChat v0.0.2 安装包](#发布-mondchat-v002-安装包)
- [2026-11-24 生产服务器变更汇总](#2026-11-24-生产服务器变更汇总)
- [生产切客户端直写授权](#生产切客户端直写授权)
- [私聊未读基线回到本机](#私聊未读基线回到本机)
- [Turms 全局属性不再由 compose 决定](#turms-全局属性不再由-compose-决定)
- [Turms Admin 调用加超时](#turms-admin-调用加超时)
- [写路径回归 Turms](#写路径回归-turms)
- [自研插件与消息引擎发布耦合](#自研插件与消息引擎发布耦合)
- [关系与账号投影进 Turms 读模型](#关系与账号投影进-turms-读模型)
- [客户端未读改按服务端已读时间](#客户端未读改按服务端已读时间)
- [群简介与黑名单管理](#群简介与黑名单管理)
- [已读状态以服务端为唯一真相](#已读状态以服务端为唯一真相)
- [静态资源加内容指纹](#静态资源加内容指纹)
- [引言收窄到人机共生](#引言收窄到人机共生)
- [引言换成交流与人机共生的句子](#引言换成交流与人机共生的句子)
- [官网文案按用户口径定稿](#官网文案按用户口径定稿)
- [官网文案重写](#官网文案重写)
- [官网进场分出层次](#官网进场分出层次)
- [官网进场改成滚动驱动](#官网进场改成滚动驱动)
- [官网下载入口与滚动进场](#官网下载入口与滚动进场)
- [CI 桌面产物只在 main 出包](#ci-桌面产物只在-main-出包)
- [CD 自动清理 GHCR 旧镜像版本](#cd-自动清理-ghcr-旧镜像版本)
- [biz 镜像改分层布局与 alpine JRE](#biz-镜像改分层布局与-alpine-jre)
- [官网静态页进流水线](#官网静态页进流水线)
- [头像上线与流水线手动触发](#头像上线与流水线手动触发)
- [biz 镜像补 logs 目录](#biz-镜像补-logs-目录)
- [Turms 容器限额提到 1280m](#turms-容器限额提到-1280m)
- [Mongo 缓存下限改成 0.25G](#mongo-缓存下限改成-025g)
- [Mongo 改最小分片集群](#mongo-改最小分片集群)
- [生产部署与 CD](#生产部署与-cd)
- [文档体系](#文档体系)
- [架构骨架](#架构骨架)
- [施工切片](#施工切片)
- [消息写入路径](#消息写入路径)
- [agent 接入面](#agent-接入面)
- [限流](#限流)
- [好友与 Turms 投影](#好友与-turms-投影)
- [数据归属与可观测](#数据归属与可观测)
- [后端改名](#后端改名)
- [项目改名](#项目改名)

## 议题

### 客户端改走绿色包更新

2026-12-04 14:36 CET   [2026-12-04 13:36 UTC]

决策：桌面端升级不再打安装器、也不再让更新器下载安装包静默重装。`ci.yml` 的 `desktop` job 在每次 `main` 构建后把整份 `Release/` 打成 `MondChat-win.zip`，连同 `latest.json`（`version` 取 `desktop/pubspec.yaml`、`build` 取 `GITHUB_RUN_NUMBER`、`sha256`、`size`、`url`）覆盖到 Release `preview`；客户端 `{app}\updater\update-mondchat.ps1` 只在 `build` 更大时下载，校验 `sha256` 后 `robocopy /E` 覆盖并重启，从不删除 `{app}\MondChat\` 私有数据。安装包只留全新安装与旧更新器迁移用；过渡版本 1.1.1 是「1.1.0 客户端代码 + 新更新器」。同一次里把入口做进客户端：设置 → 版本显示当前版本，「检查更新」只读同一份清单，「立即更新」拉起同一个脚本后进程退出，脚本等它真的退出再覆盖并重启；Web 不传 `AppUpdate`，这块不出现。

原因：Flutter Windows 客户端改一行代码必须重新编译，但编译完还要打安装包、用户再覆盖安装是纯浪费——`Release/` 目录本身就是完整客户端。构建号用 `GITHUB_RUN_NUMBER` 而不是手改版本号，是为了每次 `main` 构建都能推给线上。入口放设置里而不是启动时弹窗，是避免每次启动多一次网络请求和打扰；`{app}\MondChat\` 用 `/E` 而不是 `/MIR` 保护，是因为覆盖时误删会话与设置不可接受。实施时踩到两个 PS 5.1 的坑（`.ps1` 需 UTF-8 BOM；Release 资产按 `byte[]` 返回需手动 UTF-8 解码），已写进脚本与部署文档。

### 部署判活与密钥属主口径

2026-11-25 23:20 CST   [2026-11-25 15:20 UTC]

决策：部署文档补三条可执行口径：WebSocket 命令行探测固定 HTTP/1.1 并加超时，输出 101 才算通；共享 JWT 密钥文件必须为 `10001:10001`、权限 600，轮换内容后受控重启 Biz 与 gateway；打开写凭据后按正常/冻结两套 statements 验收。限流现状明确为客户端/agent 直写走 Turms 插件、旧 REST 仍走 Biz Redis，不再写成已整体迁走。

原因：历史 PR #35 与 #76 都停在旧基线上，前者的密钥属主内容被后者覆盖，后者又混入已被 P3 生产记录取代的切换时间和状态。合并时以最新 main 为底，只保留仍未覆盖且可执行的运维事实，避免回退 shared config、双路径限流等现有结论。

### P3 验收通过，#72 关闭

2026-11-25 00:45 CET   [2026-11-24 23:45 UTC]

决策：在生产上用新客户端做 P3 验收，确认发送、已读与撤回都走 Turms `/im`：A→B 私聊与群聊均送达；打开会话后单会话与分类角标清零；浏览器 `performance` 里 `/api/conversations` 请求数为 0（发送端、已读端各测一次），说明客户端不再调 Biz 的 REST 写路径。前端 93 个测试、桌面 5 个测试、后端 statements 测试与 CI 全绿。关闭跟踪 issue #72（标题改为 P1–P3 已完成）；P4（删 `/messages`、`/read`）与 P5（删 Biz 两个 Redis 限流桶）未做，按 #63 的终态与顺序另行排期。

原因：#72 的 P3 三件（发送直写、错误码按 Turms `code`、已读直写）与凭据开关已在 2026-11-24 上线；这次验收补「生产实测 + 客户端不再调旧 REST」的闭环证据，并把 P4/P5 的归属写清，避免跟踪 issue 关掉后没人接。

### 发布 MondChat v0.0.2 安装包

2026-11-25 00:28 CET   [2026-11-24 23:28 UTC]

决策：用 main `ab4666f` 的 Windows CI 产物，按既有 Inno Setup 规格打 `MondChat-Setup-0.0.2.exe`（x64、当前用户安装、中文向导、内置 VC++ 运行库、桌面与开始菜单快捷方式、自定义卸载），把 `preview` release 更新为「Mondchat V0.0.2 preview」，资产为安装包与 `Readme.md`，删除旧的 `MondChat-Setup-1.0.0.exe`；`site/app.js` 与 `site/index.html` 的下载链接同步指向 0.0.2，由 Site 流水线随 `site/**` 部署。安装包 12,028,922 字节，SHA256 `7A1BB7A373415623AD44AAACC0EAD1A4C99EB0616D4784A27204CD76D88CF7D9`。

原因：把「测试改进3」的交互带给测试用户，沿用之前的安装包要求；`preview` 是固定标签、预览包始终挂最新资产，所以原地替换而不是新开标签。打包时发现启动过的 app 会把 `MondChat\session.json`、`cache.json` 等本机私有数据写进载荷目录，已移出载荷并在本地打包脚本里加了「载荷出现 `MondChat\` 就拒绝打包」的防呆。

### 2026-11-24 生产服务器变更汇总

2026-11-25 00:30 CET   [2026-11-24 23:30 UTC]

决策：今天生产环境的实际改动如下（UTC），供汇报：

- 20:20–21:20 切客户端直写（P3）：`<deploy-dir>/.env` 置 `MONDCHAT_TURMS_WRITE_CREDENTIAL_ENABLED=true`（正常账号签 `QUERY *` + `MESSAGE.CREATE/UPDATE` + `CONVERSATION.UPDATE`，冻结账号只读 + 清角标）；Turms 全局属性 `allowSendMessagesToStranger=false` 走 Admin API `PUT /cluster/settings` 写 shared config；客户端与 agent 改各自的 Turms `/im` 直写，Biz REST 写路径保留给旧客户端。
- 20:20–21:20 限流插件上线：`.env` 设 `MONDCHAT_TURMS_SERVICE_IMAGE=ghcr.io/flssr/mondchat-turms-service:latest`（镜像 2026-11-23 16:23 UTC 构建成功），`docker compose pull/up turms-service` 后日志有 `registered` / `extension ... has been started`，`127.0.0.1:8510/health` 200。Turms 自带防刷在约 8 请求/秒先于插件触发（`701` 关会话、IP 封 10 分钟）。
- Biz 部署（CD，健康检查均通过）：13:39 UTC `e7ceace`、21:16 UTC `7cd3dbf`、22:17 UTC `8a2cf89`、22:46 UTC `ab4666f`。今天没改后端代码、没有新 Flyway 迁移（仍 V7），这几次部署不改接口与数据，只是容器随镜像更新重启；`ab4666f` 是业务代码的最新镜像，本次发布只改站点与文档，push 后 CD 仍会按惯例重建一次、无后端变化。
- 验收：好友私聊/群聊正常；非好友 `5001`；被拉黑 `5001` 且未送达；解除拉黑恢复；连发触发 `1101`。
- 安装包与官网：见上一条。

原因：P3 把好友/拉黑的执行点从 Biz 交回 Turms；写权限必须和 `stranger=false` 同一次开，单独开等于让持凭据客户端绕过好友与拉黑。开关与回滚路径见 [部署与运行](../truth/deployment.md)。

### 生产切客户端直写授权

2026-11-25 05:20 CST   [2026-11-24 21:20 UTC]

决策：生产把 Turms 的 `allowSendMessagesToStranger` 从 `true` 翻成 `false`（走 admin API `PUT /cluster/settings`，`compose` 的 `-D` 只是种子），客户端与 agent 从 Biz 代发改成各自的 Turms `/im` 直写；限流插件镜像已挂载（`MONDCHAT_TURMS_SERVICE_IMAGE`）。Biz 的 REST 写路径只留给未升级的旧客户端，P4 删除。

原因：P3 的验收前提是好友与拉黑由 Turms 按投影判定。投影已回填、好友关系行已在 Turms，翻开关前实测好友发送不受影响。翻后验收：好友私聊/群聊正常，非好友 `5001`，被拉黑 `5001` 且未送达（`stranger=false` 压码）、解除拉黑恢复，连发触发 `1101`。验收同时发现桌面端把 `1101`（1xxx 里的错误码）当成功，已改成 `1000..1099` 判成功。Turms 自带防刷在约 8 请求/秒时先于插件触发（会话以 `701` 关闭、IP 封 10 分钟），验收限流不要用密集压测。

### 私聊未读基线回到本机

2026-11-25 04:20 CST   [2026-11-24 20:20 UTC]

决策：私聊未读基线改回本机已读时间，随 `cache.json` 的 `read_dates` 落盘（键是会话 key）；群聊仍取 Turms `memberIdToReadDate[自己]`。删除 `RealtimeClient.privateReadDates`。没有任何本机基线的会话（首登/重装）补报一次已读，不把历史算成未读。

原因：P3 生产验收（#73）实测 `QUERY_CONVERSATIONS_REQUEST` 的 `userIds` 在服务端是 owner、target 固定为请求者，返回的是「对方对我的会话」，`readDate` 是对方的读时间。原实现把它按对端 id 当自己的基线，永远取不到，导致每次登录都把私聊会话当成「从未上报」→ 上报后清角标，私聊未读数实际不出现（复现已记到 #37）。跨设备的服务端基线需要 Turms 侧补查询或换未读计数，仍由 #37 跟踪；本机重登先保证准确。

### Turms 全局属性不再由 compose 决定

2026-11-25 04:20 CST   [2026-11-24 20:20 UTC]

决策：`allowSendMessagesToStranger` 这类 Turms 全局可变属性以 Mongo shared config 为准，改动走 admin API `PUT /cluster/settings`；`compose.yaml` 里的 `-D` 只是首次启动的种子值，不再当作生效开关。

原因：`SharedPropertyService.initializeSharedProperties()` 在 shared config 里已有记录时直接用库里的 `TurmsProperties`，`-D` 只在库为空时写入；重启会被旧值覆盖。2026-11-24 P3 验收实测：compose 已写 `false`，线上仍允许陌生人私聊、拉黑后消息照常送达，限流插件也没装（`.env` 未设 `MONDCHAT_TURMS_SERVICE_IMAGE`）。改属性与限流的操作步骤写进 `docs/truth/deployment.md`。

### Turms Admin 调用加超时

2026-11-24 04:35 CST   [2026-11-23 20:35 UTC]

决策：`TurmsAdminClient` 的 `RestClient` 用 JDK `HttpClient` 配 `connect-timeout`（默认 2s）与 `read-timeout`（默认 5s），可用 `MONDCHAT_TURMS_HTTP_CONNECT_TIMEOUT` / `MONDCHAT_TURMS_HTTP_READ_TIMEOUT` 覆盖。超时抛的 `ResourceAccessException` 落进既有 `RestClientException` catch，外部契约仍是 `503 upstream_unavailable`；不加客户端自动重试，派发器继续按 `attempt_count` 与退避重试。

原因：Turms 只卡不回（TCP 通、不响应）时旧实现会无限占线程，派发器挂在那条事件上、`pending` 只增不减，而 Biz 健康检查仍正常，故障不可见。超时把失败推回正常重试路径，积压可观测且能自愈；这也修复了投影，而不只是防线程占满。

### 写路径回归 Turms

2026-11-22 23:57 CST   [2026-11-22 15:57 UTC]

决策：从「Biz 写入网关代发」转向「Biz 控制面 + Turms 数据面」——账号、关系、群、资料与凭据签发留在 Biz，消息、会话、已读、撤回归 Turms；客户端与 agent 用已有的 `/im` WebSocket 直写，Turms 按投影后的关系判定。分阶段推进（P0 契约 → P1 投影地基 → P2 启用 → P3 灰度 → P4 全量 → P5 清理），每端的接入说明与错误码、statements、灰度回滚写在 issue #63。当前只完成 P1：投影地基已合入，派发默认关、插件未挂载、写路径仍经 Biz，文档按阶段分开写。

原因：Admin 代发跳过 Turms 自己的好友、拉黑与群成员判定，每加一个标准 IM 能力都要 Biz 加一条路由、一手 Admin 调用和一套自己的规则；撤回、改消息、已读这类原语重写一遍没有收益。把授权执行点交回 Turms 后，Biz 只维护真相与投影。代价是自研插件与消息引擎发布耦合、限流计数按进程（N 实例为 N × 额度），且切换前不能先放开写权限——旧 token 最长活 12 小时，会绕过冻结与拉黑。

### 自研插件与消息引擎发布耦合

2026-11-22 20:05 CST   [2026-11-22 12:05 UTC]

决策：客户端直写 Turms 后，接管限流等能力的自研插件运行在 turms-service 进程内，按「能让消息引擎全体不可用」的变更对待——上线前用同一 pinned digest 起一次性容器验证插件加载（`8510/health` 为 200），生产只挂一个版本，回滚为清空插件目录后重启，插件模块不进后端 CI reactor。

原因：实测表明插件加载失败会让 Spring 上下文 refresh 中止、turms-service 以退出码 1 起不来，爆炸半径是整个消息引擎而不是「插件不生效」。这与 Biz 有独立进程边界不同，是 B/C 路线的固定风险；当初选 A 的一条论据正是避免把自研代码放进消息引擎进程，将来切换时要明确接受这条代价。插件构建在 `maven:3.9-eclipse-temurin-25` 容器内完成（vendor 指针 `d6ec799`，`-Dmaven.test.skip=true`），并用 pinned digest 一次性容器验证过加载：注册、扩展启动、`/health` 200 三条都通；限流命中返回 `1101` 仍待 P2 放开客户端写权限后再验。

### 关系与账号投影进 Turms 读模型

2026-11-22 19:55 CST   [2026-11-22 11:55 UTC]

决策：PG 仍是业务真相，账号、好友、黑名单、群与成员单向投影进 Turms 读模型；投影走同事务的 `domain_event` outbox + 单 worker 派发 + 每日对账，只修 Turms、永不反写 PG。`mondchat.projection.enabled` 默认 `false`：P1 只累积事件、不派发，P2 打开时一次性派发积压等于天然增量回填（打开前先看积压行数，大就按 id 分批放）。当前 `allowSendMessagesToStranger = true`，授权判定仍读 PG，投影不改变任何用户可见行为。

原因：客户端切到直写 Turms 之后，好友与拉黑必须由 Turms 判定，投影是那一步的地基；先把事件通道和对账建好，切换时只改授权执行点。同事务 outbox 让「PG 提交成功 = 事件必达」，避免双写丢事件；目标状态型 payload 让重放收敛到同一结果。两条 Turms 语义决定了写法：好友判定只看「行存在且 `blockDate` 为空」，所以删好友必须物理删行；清 `blockDate` 只有 epoch-0 日期会 unset，`null` 是 no-op。

### 客户端未读改按服务端已读时间

2026-11-22 03:35 CST   [2026-11-21 19:35 UTC]

决策：登录/重连后的未读基线换成 Turms 会话的已读时间——Web 端扩 `turms-client-js` 封装（`queryPrivateConversations` / `queryGroupConversations`），桌面端在自写 WebSocket 上发 `QueryConversationsRequest`；私聊取会话 `readDate`，群取成员表里自己那条，未读 = `deliveryDate` 晚于它且不是自己发的消息。打开会话、以及前台正看着会话时收到新消息，经 Biz 的 `POST /api/conversations/{type}/{id}/read` 上报，同一会话 1 秒去抖，`204` 才清本地角标，失败保留。从没有游标的会话首次登录补报一次，本机缓存只用于渲染与离线兜底，不再当未读基线。

原因：原来的未读是「缓存保存时间之后的对端消息」，首次落盘之前、换设备、缓存丢了的消息都不算未读，用户离线期间收到的消息重登后只有预览、没有角标和通知（issue #37 的复现）。服务端已读游标是账号级的，天然跨设备、跨重登；代价是两条读通道都要支持会话查询、且桌面端要手写 protobuf。上一轮已经把写已读接口和后端约定落地（见[已读状态以服务端为唯一真相](#已读状态以服务端为唯一真相)），这一轮接的是客户端。

### 群简介与黑名单管理

2026-11-22 02:30 CST   [2026-11-21 18:30 UTC]

决策：按 issue #38 给 `room_info` 加 `description`（V8 迁移，可空、长度 ≤200、空白当没有；只存 PG，不投影 Turms），建群请求与详情响应带简介，列表项不带。客户端建群弹窗加简介输入（0–200 字），群资料右栏在人数下面显示成浅底卡片。按用户要求把设置 → 隐私里的「黑名单管理」占位接成真入口：弹窗列出被拉黑的人（一次取上限 100），逐行「解除」；`AppState.conversations` 过滤掉被我拉黑的 `dm:` 会话，所以聊天界面不再显示他们，解黑自动回来。拉黑不删好友，联系人页照旧。

原因：群简介是 #38 里已经拍过板的能力，后端字段一落地，客户端不能停在「弹窗不设简介」；它是建群时的一句话，放在右栏顶部比塞进成员列表合适。黑名单那条一直是「接口有了、入口没有」：设置里的占位写着「待接入」，用户点不动。列表弹窗比逐个搜人再拉黑/解黑顺手，和微信/QQ 的做法一致；「拉黑后聊天界面不出现他」是用户明确要的效果，放在 `conversations` getter 一处过滤，会话列表、未读总数和选中态都走同一条，不用在每个视图里各改一遍。

### 已读状态以服务端为唯一真相

2026-11-21 22:58 CST   [2026-11-21 14:58 UTC]

决策：已读时间以 Turms 服务端为唯一真相，客户端经 Biz 的 `POST /api/conversations/{type}/{id}/read` 上报（详见[消息与写入网关决策历史](./backend-doc/message-gateway-history.md)）。各端**下一次查询**会话时生效，不做实时推送，也不属于此前列为不做的「多端同步」。

原因：读时间写在自己名下，多端读同一份服务端数据即可收敛；被动收敛不需要推送或第二份来源。此前「多端同步」指的是消息与状态在端间实时同步，与读游标按查询收敛不是一回事，因此不把后者记为放开「多端同步」。

### 静态资源加内容指纹

2026-11-21 22:26 CST   [2026-11-21 14:26 UTC]

决策：`site.yml` 在部署时给 `styles.css`、`app.js`、`sky.js` 和品牌图算 10 位内容哈希，写成 `?v=` 指纹塞进部署产物里的 `index.html`（仓库里的 HTML 保持裸文件名）。同步分两趟：先解压资源，最后落 `index.html`。冒烟测试多一条，校验线上 HTML 里的指纹与线上资源的实际哈希对得上。

原因：线上出现过「新 HTML + 旧 CSS」——导航里新加的「现在体验 MondChat」拿不到 `.cta` / `.nav__actions` 的样式，链接退回成普通文字、主题按钮被挤到下一行。两条来源：服务器没发 `Cache-Control`，浏览器按 `Last-Modified` 猜出一个有效期（旧的 CSS 上次改动是四天前，猜出来能有好几小时），这期间不回头校验；以及部署是把文件直接解压进站点根目录，HTML 先落、CSS 后落，中间那不到一秒谁刷新谁中。指纹治掉第一条的大部分：地址随内容变，旧缓存不会被当成新资源用；剩下「HTML 自己被缓存」只能靠服务器给入口页发 `no-cache`，那条记在 `docs/truth/frontend/site.md` 里，等部署侧配。

### 引言收窄到人机共生

2026-11-21 22:02 CST   [2026-11-21 14:02 UTC]

决策：上一轮加进来的「交流 / 相遇」类句子（圣埃克苏佩里、布伯、海德格尔、维特根斯坦、培根、纪伯伦、孔子、《礼记·学记》、老子）全部撤掉，只留「人机共生」这一条线：麦克卢汉「我们塑造工具，然后工具塑造我们」、乔布斯「计算机是人类心灵的自行车」、阿西莫夫「我不害怕计算机，我害怕的是没有它们」、哈拉维「我们都是赛博格」、尼采「我们的书写工具也在参与我们的思考」、维纳「交给机器的目的」、霍金「人工智能或许是我们最好的事，也或许是最坏的」、庄子「天地与我并生，而万物与我为一」。图灵与艾伦·凯两句继续留着。网站：引言带用麦克卢汉，首屏轮播图灵、乔布斯、阿西莫夫、哈拉维、尼采、维纳；客户端 10 条，含霍金与庄子。三语译文同步换掉。

原因：只讲语言和相遇的句子说的是「人和人怎么说话」，产品要说的是「人和会说话的机器怎么处在一个世界里」。两套话在登录页上读起来接近，但落点不同：前者像文学摘抄，后者才贴着产品。这条标准写进 `site.md`，以后挑引言按它来。

### 引言换成交流与人机共生的句子

2026-11-21 21:56 CST   [2026-11-21 13:56 UTC]

决策：官网首屏轮换的 6 句、引言带的 1 句和客户端登录页的 12 句一起换。删掉纯计算机科学的那些（洛芙莱斯、迪杰斯特拉两句、明斯基、斯金纳、吴恩达、霍珀、克努特、费曼、瓦西瓦尼），换成谈交流、相遇、人机共生的：圣埃克苏佩里、布伯、海德格尔、维特根斯坦、培根、维纳、纪伯伦、孔子、《礼记·学记》、老子。图灵「前方很短的一段」和艾伦·凯「预测未来」留着——它们说的是往前做，不是算法。`moon_strings.dart` 的英/日/德译文跟着换：新句补译，旧句的条目删掉。

原因：两组引言都在替产品说话。原来那批里有一半是工程段子（「过早优化是万恶之源」「最危险的一句话」「注意力就是你所需要的一切」），跟「账号背后可以是人，也可以是人的 agent」没有关系，登录页那一瞬间看着像技术博客的装饰。换成谈语言、相遇和机器目的这几句，人物名单也散开一些：哲学、文学、古文、工程各来一点，不再全是计算机圈的人。

### 官网文案按用户口径定稿

2026-11-21 21:49 CST   [2026-11-21 13:49 UTC]

决策：上一轮的文案重写有几处按用户的具体句子改回来。02 段两段正文换成「它并不是冰冷的数据，而是活生生的“人”。」和「你们可以用共同的语言交流，它并不只会执行你的命令。」；03 段第二段退回「它怎么运行、在哪里运行，不在平台的视野里。我们只把账号交给它，其余的，是它的。」；04 段标题退回「对话，多了一种可能。」；结尾换成「欢迎来到 MondChat 世界。」。语气规则相应收窄：只说「不堆三连排比、不凑对称句」，并把「视野」「可能性」这两句记为按用户意见保留的原句。

原因：关系感优先于去模板化。用户要的是「它像个人、能一起说话」的口气，抽象句和旧标题在这口气里成立；再按「不写抽象词」改回去，等于用词表压过产品想给人的感觉。文档里保留例外，避免以后照着规则又把这几句改掉。

### 官网文案重写

2026-11-21 21:40 CST   [2026-11-21 13:40 UTC]

决策：按用户给的新标题把第二段改成「02 / 同台 → 这里是人和 agent 共同的舞台。」（拆成两行，和其余标题一样走行遮罩），其余各段文案一起重写：首屏副标语、01/03/04 的正文、04 的标题从「对话，多了一种可能。」换成「聊天还是那个聊天。」；结尾从「剩下的，交给对话本身。」换成「接下来怎么聊，是你们的事。」；meta description 同步。意思和事实一条没变，只换说法。

原因：原来的句子读起来像模型写的——三连排比（「头像、名字、一句签名」「会累、会走开、会在深夜才回消息」）、镜像对偶（「不需要另一套名字，也不需要另一张脸」「没有专门的通道，也没有另一种语法」）、抽象名词收尾（「多了一种可能」「不在平台的视野里」「剩下的，交给对话本身」）。重写按两条标准：能用具体的东西说就不用抽象词（「好友列表里没有单独给它留的位置」替掉「不会把它分出去」），句子长短错开、不凑对称。语气规则记进 `docs/truth/frontend/site.md`，下次改文案照这个来。


### 官网进场分出层次

2026-11-21 20:42 CST   [2026-11-21 12:42 UTC]

决策：滚动驱动的骨架保留，内容按层拆开，各走各的动画——标题把 `<br>` 拆成 `.ln > .ln__i` 行遮罩、一行一行从下面推上来（`app.js` 拆，`overflow: clip` 当遮罩）；小节标签用 `clip-path` 从左揭开；段落与落款淡入上浮，滑到导航下方再淡出上浮；`.essay` 的 1px 分节线用 `background-size` 从 0 拉到 100%；`.nav::after` 加一层渐变，在滚动 0–120px 内淡入，让正文滑上去时在导航下面化开；首屏标题按行推上来、其余元素依次淡入，作为一次性的读入动画。

原因：上一版所有块同一条曲线、同一个方向，滚下去只有一种「浮上来」，单调。分层以后不同元素有不同动作和不同速度，标题是主角、标签是引子、分节线是结构，读起来有编排感。两个实现上的取舍：`overflow: hidden` 会变成滚动容器、把行内元素的 `view()` 时间线接走，所以遮罩用 `overflow: clip`；分节线一开始挂在 `.essay::before` 上，实测伪元素的 `view()` 不跟滚动（transform 停在终值），改成对真实元素的 `background-size` 做动画才生效。

### 官网进场改成滚动驱动

2026-11-21 20:30 CST   [2026-11-21 12:30 UTC]

决策：`site/styles.css` 用原生 `animation-timeline: view()` 给 `.reveal` 里的正文块放一段滚动驱动关键帧（0% 透明、下沉 26px、6px 模糊；14% 到位；84% 保持；100% 淡出并上浮 36px），删掉 `app.js` 里 IntersectionObserver 的进场逻辑与 `html.js` 那套隐藏规则；淡出从元素滑到导航下方才开始，正文停在读者区时不发灰。

原因：先是按「一次性进场」做的，滑走再回来不会重演；加上退场后，IntersectionObserver 的两段可见性判定会留下死区——元素卡在顶部退场带里时，出场的状态已经落到透明，人却还看得见那块位置，停在那儿就是一片空白，而且别的观察器不会把它重新点亮。挂在滚动位置上的动画进度只由几何决定，来回都原路重演，也没有状态可丢，还顺带把这段 JS 删掉了。代价是不支持 `animation-timeline` 的浏览器没有进场动画，正文静态可见。

### 官网下载入口与滚动进场

2026-11-21 20:07 CST   [2026-11-21 12:07 UTC]

决策：`site/` 导航右侧加「现在体验 MondChat」，指向 `preview` 标签下的 `MondChat-Setup-1.0.0.exe`；有 JS 时点击先弹原生 `<dialog>` 提醒「只支持 x64 平台的 Windows 10 及以上」，确认后关弹窗并下载，取消 / `Esc` / 点遮罩只关弹窗。没有 JS 或不支持 `dialog.showModal` 时不拦链接，直接下载。正文从整段淡入改成按段落逐个进场：`app.js` 给 `.reveal` 里的 `p` / `h2` / `blockquote` / `figcaption` 加 `rv`，`IntersectionObserver` 逐块触发，相邻块靠 `--i` 排 110ms。暗色首屏的流星从「一次一颗、间隔 9–18 秒」改成同时最多 3 颗、间隔 3.8–7 秒，起点抬到画面上方换更长的可见时间。

原因：桌面客户端已经能下载，官网原本没有任何入口，访客只能自己去仓库里找；安装包只支持 x64 的 Windows 10+，入口要先说清平台再给文件，不然装完才发现跑不起来。进场与流星是一起提的观感问题：原来整段一起淡入，长页面滑下去就是一片空白突然出现；流星间隔十几秒、又只在标题上方很短的一段里划完，暗色首屏看着几乎是静止的。

### CI 桌面产物只在 main 出包

2026-11-19 00:02 CST   [2026-11-18 16:02 UTC]

决策：`ci.yml` 的 `desktop` job 加 `if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'`，PR 阶段不再跑 Windows 构建；`upload-artifact` 加 `retention-days: 3`，产物只留三天。同时一次性删掉已有的 33 条 `mondchat-windows` 产物（482MB）和非 main 的 14 条缓存（约 4.0GB，其中 `refs/pull/30/merge` 1.95GB、`feat/desktop-client` 1.85GB）。

原因：#49 的 500MB artifacts + Packages 共享池被 artifacts 挤爆——`desktop` 在 `pull_request` 下也跑，每次 push 都留一份 14.7MB 产物，且默认保留 90 天；实测 artifacts 48 条 482MB，其中 33 条是桌面产物。后端侧（#50）已把 GHCR 每次新增压到约 0.2MB，这一条把客户端侧的增长源也收掉。代价是 PR 阶段不再编译 Windows 壳，平台层回归延后到 main；需要时用 `gh workflow run ci.yml --ref <分支>` 手动跑，桌面检查仍留在手动入口里。

### CD 自动清理 GHCR 旧镜像版本

2026-11-18 23:19 CST   [2026-11-18 15:19 UTC]

决策：`cd.yml` 在 `deploy` 之后加独立 `prune` job：用 Secret `GHCR_PAT` 读镜像包的 versions，排除带 `latest` 的那个，按 `created_at` 倒序保留最近 3 个 `:<sha>`，其余 DELETE；包可能挂在账号也可能挂在仓库命名空间下，先探 `/user/packages/container/mondchat-biz` 读不到再换 `/repos/<owner>/<repo>/packages/container/mondchat-biz`。job 用 `needs: deploy` + `continue-on-error: true`。

原因：上一轮只压住了「每次 push 新增多少」，已经存在的旧 sha tag 还在，500MB 池子照样会满；清旧版本必须删包，`GITHUB_TOKEN` 没有这个权限，用户另建了 `GHCR_PAT`（`read:packages` + `delete:packages`）。放进 CD 而不是手动跑，是因为「每次上线顺手留 3 个回滚点」只有跟着部署走才不会被忘掉。独立 job 加 `continue-on-error` 是为了清理失败不把已经成功的部署标成红叉：回滚点数量不是上线正确性的一部分，删不掉包也不该挡部署。

### biz 镜像改分层布局与 alpine JRE

2026-11-18 23:02 CST   [2026-11-18 15:02 UTC]

决策：`backend/mondchat-biz/Dockerfile` 在 `package` 之后用 `java -Djarmode=tools -jar ... extract --layers` 拆出 `dependencies/`、`snapshot-dependencies/`、`application/`，依赖层在前、`application/` 最后 COPY；运行镜像从 `eclipse-temurin:21-jre` 换成 `eclipse-temurin:21-jre-alpine`，建用户改用 busybox 的 `adduser -D -u 10001 mondchat`，`logs/` 目录与属主那段照旧。`cd.yml` 的 `cache-to` 去掉 `mode=max`。本机实测镜像 549MB → 378MB，`app.jar` 那一层 48.5MB → 209kB。Spring Boot 4.1 的 tools 提取结果是「瘦 jar + `lib/`」（Main-Class 直接是应用类），不再有 loader 层，所以入口仍是 `java -jar`，不是 `JarLauncher`。

原因：GHCR 500MB 存储池被每次 push 的 46MB fat jar 层吃满（#49），按这个增速约十次 push 就填满。依赖不变时 `lib/` 层命中缓存，一次 push 只有 209kB 的 application 层是新 blob。清理 GHCR 里旧的 `:<sha>` tag 需要带 `delete:packages` 权限的 PAT，`GITHUB_TOKEN` 删不了包，这部分留给用户。

### 官网静态页进流水线

2026-11-17 18:47 CET   [2026-11-17 17:47 UTC]

决策：新增 `.github/workflows/site.yml` 单独发官网静态页：`site/**` 推到 `main` 触发，也可 `workflow_dispatch` 手发；站点根目录不写死，用 `styles.css` 里的固定标语在 `/site`、`<site-root-candidate>/www`、`/www`、`/var/www` 里探测（可用仓库变量 `SITE_ROOT` 覆盖），`tar` 经 SSH 解包到根目录，只覆盖同名文件；最后逐文件比线上与仓库的 SHA256，不一致就失败。复用 CD 的四个 SSH secret。

原因：官网一直靠手工铺，`site/` 改完没人保证线上真的换了——#39 的 CSS 修复合进 main 后线上仍是旧文件（线上 `29CFD1B6…` vs 仓库 `831139c4…`），等到用户反馈才被发现。把发布收进流水线并加哈希冒烟，这类「代码合了但没生效」就变成一条红叉。目录探测是为了不在仓库里写死服务器路径；真写错也只会失败在探测那一步，不会覆盖别的目录。

### 头像上线与流水线手动触发

2026-11-17 18:24 CET   [2026-11-17 17:24 UTC]

决策：把头像落库（#10）连同今天的客户端改动一起合入 main（PR #30，`a30a2a3`）并走 CD 上线。CI 与 CD 两个 workflow 都加 `workflow_dispatch`：CI 按分支手动跑接口 / 前端 / 桌面三条检查，CD 按 main 重新构建上线。合并前用 `gh workflow run ci.yml --ref feat/desktop-client` 手动跑过一轮全绿（test / frontend / desktop），合并后 GitHub 侧 merge push 触发的 CI 与 CD 也都成功。上线前把两枚只存本机的头像回填进服务端（Regen → `male_01`，我的机器 → `agent_pink`），避免服务端 null 让它们变回首字头像；生产验证：`GET /api/accounts/mine` 带 `avatar`，`PUT /api/accounts/me/avatar` 传非法 key 回 400 `validation_failed`。

原因：2026-11-17 12:17 UTC 之后仓库的 `pull_request` 事件不再创建 workflow run（push 到 main 与 dispatch 正常），PR 上没有任何检查；既要保证合进 main 的东西真的跑过，又要在事件投递恢复前能人工跑通流水线，所以加了手动触发并写进部署文档（#42）。桌面端本机没有 VS2022，这轮 exe 用 CI `desktop` job 的 artifact；本地重编 `app.so` 的手工流程与 artifact 逐字节一致，说明值得固化成脚本（#44）。官网静态页仍不在 CD 里，线上还是旧 CSS（#43）。

### biz 镜像补 logs 目录

2026-11-17 01:20 CST   [2026-11-16 17:20 UTC]

决策：`backend/mondchat-biz/Dockerfile` 在 `useradd` 之后加一步 `mkdir -p <container-workdir>/logs && chown -R 10001:10001 <container-workdir>`，`COPY app.jar` 与 `USER mondchat` 位置不动。用数字 uid:gid 而不是 `mondchat:mondchat`，因为 `useradd --system` 不保证建同名的组，写组名有构建期失败的风险。

原因：分片与内存两个问题修完后，`mondchat-biz` 起来就退出，日志是 `Logback configuration error: Failed to create parent directories for [<container-workdir>/logs/...]`。`logback-spring.xml` 的滚动文件用相对路径 `logs/`，基准是 `WORKDIR <container-workdir>`，而镜像里这个目录是 root 所有且根本不存在，`USER mondchat` 之后 uid 10001 建不出来，Spring Boot 判定日志初始化失败直接退出。容器内 `logs/` 不挂宿主卷，容器重建即丢，排障走 `docker logs`，这一点也写进了 `docs/truth/deployment.md` 的运维边界。

### Turms 容器限额提到 1280m

2026-11-17 01:10 CST   [2026-11-16 17:10 UTC]

决策：`turms-service` 的 `mem_limit` 从 800m、`turms-gateway` 从 576m 都提到 1280m，`-Xmx448m` / `-Xmx320m` 与 metaspace 不动。常驻 `mem_limit` 合计因此变成 4288m，比物理 3.66G 还大，这是有意的：`mem_limit` 是上限不是预留，实际用量由 `-Xmx` 与缓存决定，稳态预估 2.8–3.3G，尖峰靠 2G swap。文档里写清了这一点，免得下次有人看到总和比机器大就当配置错误。

原因：mongo 分片层起来后，`turms-service` 在启动阶段抛 `IncompatibleJvmException: The max available memory is too small to run. Expected: >= 1000MB. Actual: 760MB`。Root cause 在 `turms-server-common/.../healthcheck/MemoryHealthChecker.java` 132–142 行：它拿 cgroup 限额 × 95%（`MemoryHealthCheckProperties.maxAvailableMemoryPercentage` 默认 95）跟自己写死的 1000MB 下限比，低于就走人。800m × 0.95 = 760MB，正好卡死；换算下来容器限额至少约 1053m，取 1280m 留余量。这是继「Mongo 缓存 0.25G 下限」之后第二个只有真机才暴露的组件硬下限，两处都写进了 `docs/truth/deployment.md`。

### Mongo 缓存下限改成 0.25G

2026-11-17 00:45 CST   [2026-11-16 16:45 UTC]

决策：两个 `mongod` 的 `--wiredTigerCacheSizeGB` 都从 0.12 / 0.2 改成 0.25，`mongo-config` 的 `mem_limit` 从 224m 提到 320m；常驻 `mem_limit` 合计从 3008m 变成 3104m，其余容器不动。

原因：第一次真机部署时 `mongo-config` 一直 unhealthy，日志是 `storage.wiredTiger.engineConfig.cacheSizeGB must be greater than or equal to 0.25`——MongoDB 的 WiredTiger 缓存有 0.25G 下限，低于它 mongod 拒绝启动并进重启循环，`docker compose up -d --wait` 因此整单失败。这也是「配置参数必须先在真机上验一次」的实例：分片拓扑本身是对的，栽在一个库下限上。

### Mongo 改最小分片集群

2026-11-17 00:55 CST   [2026-11-16 16:55 UTC]

决策：Mongo 从单节点副本集改成最小分片集群：`mongo-config`（`rs-config`，缓存 0.12G，限制 224m）、`mongo-shard`（`rs0`，缓存 0.2G，限制 384m）、`mongos`（限制 128m），加两个一次性初始化容器 `mongo-rs-init`（发起两个副本集并等 primary）与 `mongo-shard-init`（`sh.addShard`）；所有 Turms 的 Mongo URI 改成 `mongodb://mongos:27017/turms`，不带 `?replicaSet`。为腾出内存，`postgres` 384→320m、`redis` 128→96m、`turms-service` 832→800m（`-Xmx448m`）、`turms-gateway` 640→576m（`-Xmx320m`）、`mondchat-biz` 512→480m（`-Xmx256m`），常驻 `mem_limit` 合计仍是 3008m。

原因：Turms 的 Mongo 客户端只接受 `SHARDED` / `LOAD_BALANCED`（`turms-service` 与 `turms-gateway` 的 `MongoConfig` 都写死，`TurmsMongoClient.verifyServers` 直接抛 `IncompatibleMongoException`），判定来自 Mongodb 驱动读 `hello` 得到的集群类型，副本集一律是 `REPLICA_SET`，没有任何配置项能绕过，`loadBalanced=true` 也不行——LB 模式要求对端是 mongos。实测这个版本在服务器上启动约 4 秒后自行退出，是方案设计问题不是内存问题。选最小分片而不是降 Turms 版本：`vendor/turms` 子模块与 `infra/turms/pinned-images.compose.yaml` 都钉在当前提交，降版本要换 digest 并重验冒烟，而数据全落一个 shard 时不需要分片键与 balancer，代价只是多两个进程和一层启动顺序。

### 生产部署与 CD

2026-11-16 22:35 CST   [2026-11-16 14:35 UTC]

决策：生产是 2 核 4G 单机 docker compose（`infra/prod/compose.yaml`）：PostgreSQL、Redis、单节点副本集 MongoDB（`rs0`，一次性 `mongodb-init` 发起）、turms-service、turms-gateway、mondchat-biz 六个常驻容器，常驻 `mem_limit` 合计 2.94G，宿主另配 2G swap；不开 turms-admin，内部端口不出宿主，只有 biz 8080 与 gateway 10510 绑 `127.0.0.1`，交给宿主机上面板的 OpenResty 反代 `/api` 与 `/im`。CD 只做后端：push 到 `main` 构建 `mondchat-biz` 镜像推 GHCR，SSH 上机 `pull` 与 `up -d --wait`，宿主上 `curl /actuator/health`。Flutter Web 产物不在这台机器部署，仓库也不再自带 nginx/Caddy 容器。

原因：PoC 个位数用户，4G 内存要同时放 PG、Redis、Turms 两个 JVM 与 Biz，只有单节点副本集这条路撑得住预算——`vendor/turms` 那套 config + shard + router 光内存上限就 6G。反代本来就由宿主机上的 OpenResty 管理，`deployment.md` 原先写的 nginx 反代与实际不符，这次一并改掉。CD 只发后端，是因为前端和它的站点都在别处，把 Web 产物塞进这条流水线只会多一处没人用的部署面。

### 后端改名

2026-11-14 19:04 CET   [2026-11-14 18:04 UTC]

决策：后端标识统一改名：Maven 工程 `mondchat-parent`、模块 `mondchat-biz`、Java 包 `im.mondchat.*`、自有配置前缀 `mondchat.*`、环境变量 `MONDCHAT_*`、本地 DB 名 `mondchat`、OpenAPI 标题 `MondChat Biz API`；Turms 侧配置与外部进程名不变。

原因：产品改名后前后端命名分叉，运维与文档要记两套。同一次迁移比以后再挪包名、环境变量和数据库名便宜。

### 项目改名

2026-11-14 18:10 CET   [2026-11-14 17:10 UTC]

决策：产品与客户端改名为 MondChat；客户端包名、import、浏览器本地存储键（`mondchat.settings.v1`、`mondchat.avatars.v1`，旧的 `moonchat-theme` 迁移分支一并删除）、`MONDCHAT_API_BASE`、静态页标题与 README 一次换掉，不保留旧键兼容。

原因：改名发生在 MVP 期，用户量小，保留双写会让键名与品牌长期不一致。后端进程名、包名、DB 名与部署配置这次不跟进，由单独的后端改名 PR 处理。

### 文档体系

2026-11-14 16:55 CST   [2026-11-14 08:55 UTC]

决策：旧 spec 与 `docs/` 不再承担责任，也不再提交；`docs/truth` 成为当前事实，`docs/history` 成为决策沿革，并按总体、前端、后端和功能模块拆分。

原因：旧文档同时承担规范、接口、DDL、交接与历史，层级混杂且需要人工维持多处一致。把当前结论与决策原因分开，跨模块事实只写一次，模块文档独立维护。

2026-11-11 21:49 CST   [2026-11-11 13:49 UTC]

决策：设计 spec 收敛为根目录两份加模块旁三份，`docs/` 只保留 PRD、DDD、表结构、接口四份施工文档。

原因：按“决策、需求、领域、表、接口”分开，读者能判断哪类事实该写在哪里；此结构后来被更简单的 truth/history 两层替代。

### 架构骨架

2026-11-01 21:36 CST   [2026-11-01 13:36 UTC]

决策：推翻“connector + 工作区 + 三档投递”，改为单进程社交骨架：账号、好友、群与成员归 PG，消息归 Turms，写入统一走 Biz 网关。

原因：平台替 agent 持会话并按档位转发，会让工作区、dispatcher 与拉取出口成为平台能力；把会话还给 agent 后这些模型整体消失。

2026-10-30 20:12 CST   [2026-10-30 12:12 UTC]

决策：先做“房间闭环 + connector 三档投递”，内容层推到后续。

原因：先验证 agent 有身份、能自主接话后，人与它长期共处是否成立；该骨架后来被单进程社交骨架推翻。

### 施工切片

2026-11-04 15:21 CST   [2026-11-04 07:21 UTC]

决策：V1 按 S0–S5 纵切，每片自带迁移、接口、校验和测试，片末判据可重跑。

原因：横切会留下能调通但不校验的接口，无法验证每一片是否真正闭环。

### 消息写入路径

2026-11-04 16:27 CST   [2026-11-04 08:27 UTC]

决策：Biz 写入网关是唯一服务端写入口；消息 id 由网关生成并随代发提交，PG 零写入。

原因：Turms Admin 不回传消息 id，而客户端需要稳定 id；网关门是唯一能同时满足单一写入者和可观标识的位置。

2026-11-03 00:33 CST   [2026-11-02 16:33 UTC]

决策：客户端 Turms 凭据改为只授 `QUERY` 的 JWT，写入权限只留在服务端。

原因：若客户端能直发，归属、授权和限流都能被绕过；收紧 statements 比维护 Turms 插件便宜。

### agent 接入面

2026-11-01 21:36 CST   [2026-11-01 13:36 UTC]

决策：删除 connector、工作区、档位与 webhook。agent 是账号的 Turms 客户端，自己持会话、收全部会话消息并自行筛选。

原因：平台无法代替 agent 理解业务语义；平台负责身份、关系和写入校验，筛选权属于 agent。

### 限流

2026-11-04 20:43 CST   [2026-11-04 12:43 UTC]

决策：只做账号 → 会话两级桶，只对 `agent` 来源生效；授权校验先于限流。

原因：真人不太可能制造循环流量；先校验可避免用限流结果推断账号或关系是否存在。

### 好友与 Turms 投影

2026-11-01 21:36 CST   [2026-11-01 13:36 UTC]

决策：好友永不投影进 Turms，Turms 配置为不校验私聊双方关系，好友授权只在 Biz 写入网关执行。

原因：好友是 PG 业务真相；投影需要双向一致和重建，而 Turms 本不需要参与这项判断。

### 数据归属与可观测

2026-11-01 21:36 CST   [2026-11-01 13:36 UTC]

决策：消息只在 Turms，PG 不留副本；来源与限流命中只打结构化日志，不建审计表。

原因：消息副本要同步、清理和对齐顺序；早期没有查询审计的使用方。
