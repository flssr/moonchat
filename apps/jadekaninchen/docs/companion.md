# Phase 1 陪伴能力说明（`@jadekaninchen/companion`）

`@jadekaninchen/companion` 实现 Layer 3（`CompanionPort`），与 L1（MondChat 协议）及 L4（ACP）**完全零耦合**。当 `companionEnabled: false` 时，系统自动退化为纯 ACP 桥（`NoopCompanionService`）。

## 1. 四级持久记忆与 SQLite FTS5 索引（`MemoryService`）

所有事实均以人类可读可编辑的 Markdown 为唯一真相源，`index.sqlite`（Node 22 内置 `node:sqlite` + FTS5 中文二元切词 + BM25 × 重要度 × 90 天时间衰减）为可随时删除重建的派生索引：

- **L0 原话**：`accounts/<id>/memory/raw/<convKey>.jsonl`（只追加，保留 30 天，压缩时始终保留最新 12 条原文不压）。
- **L1 滚动摘要**：`accounts/<id>/memory/conversations/<convKey>/summary.md`（≤ 600 字 + frontmatter `throughSeq`）。
- **L2 事实索引**：`accounts/<id>/memory/conversations/<convKey>/MEMORY.md`（一行一事实，上限 80 行；冲突事实自动将旧行迁入 `archive.md`）。
- **L3 主题深笔记**：`accounts/<id>/memory/conversations/<convKey>/topics/<slug>.md`（单主题事实超过 5 条时外溢并在 `MEMORY.md` 留 `→ topics/<slug>.md` 指针；仅显式指定 `topic` 的新事实仍先留在 `MEMORY.md`，直到该主题超过 5 条）。
- **隐私硬隔离**：严格按 `accountId + convKey` 隔离，私聊 A 事实对私聊 B 与群聊 **0 泄露**；仅人工维护的 `memory/self/MEMORY.md` 跨会话只读共享。
- **手改即生效**：人类通过编辑器或控制面 `PUT /api/accounts/:id/memory/:convKey` 修改 `MEMORY.md` 后，`SqliteMemoryIndex` 按文件 `mtimeMs` 自动增量重建，立即被 `mondchat_recall` 命中。
- **双轨写入**：
  - 后台 ACP 摘要：积压达阈值（默认 40 条或 24,000 字符，自动保留最新 12 条原话不压）时调用注入的 `BackgroundLlmPort`（生产由 `BackgroundLlmCoordinator` 统一走一次性无工具 ACP/Codex/Claude 后台会话，全局并发 2、单账号并发 1，手动优先出队），抽取 `{ summary, facts[], reminders[], moodDelta }`，受 `CostGuard` 每日调用次数/预算封顶。无可用通道、超预算、LLM 失败或输出解析失败均不写 `summary.md`/`MEMORY.md`、不推进 `throughSeq`、不写提醒或心情；`failed_budget` 不记录退避，自动触发仅对 `failed_unavailable`/`failed_llm`/`failed_parse` 按 `5m → 15m → 30m → 60m` 退避，手动 `force` 跳过退避并可覆盖全部未压缩消息（含最新 12 条原话，单批上限 60 条）。彻底移除本地启发式降级。
  - 手动触发摘要：窄 MCP `mondchat_summarize`（单会话作用域、单回合最多 1 次）与控制面 `POST /api/accounts/:id/memory/:convKey/summarize`（可选 `{ force?: boolean }`，默认 `true`；返回 `200` / `404` / `429` / `502`），落盘后桌面工作台 2 秒轮询自动同步。
  - 回合内显式工具：挂载窄 MCP `mondchat_recall` / `mondchat_remember` / `mondchat_summarize`（单会话作用域）。
  - 长会话动态记忆：已存活的 ACP/Codex 会话检测到摘要/事实持久化状态哈希或心情离散字段（`level`/`toneTag`/`reason`，不含连续衰减数值）相对上次发送发生变化时，当轮提示词追加 `<memory_refresh data-only="true">` 增量快照，无需重启会话；未变化不重复注入。

## 2. 心情与人格解耦（`MoodService` & `PersonaService`）

- **人格卡**：慢变量，存放在 `accounts/<id>/personas/<personaId>.md`，仅由用户手工编辑，绝不被心情改写。切换当前生效人格或编辑当前人格内容后，控制面会立即重置该账号已跟踪会话的运行时会话，使下一回合重新加载新人格；生效人格 id 真正变化时还会异步通过协调器主动回合（`P1`、走同一出站限流与 `mondchat_send` / inBand 语义）向已知私聊发送新人格问候，默认跳过群聊，且不受主动引擎免打扰/空闲阈值限制。
- **心情**：快变量（`0–100`，基线 `60`），5 档离散等级（`bright / good / normal / low / sad`）+ 可选瞬时 `toneTag`（`playful | touched | annoyed | hurt`）与 `reason`。
- **原子落盘 + 公式回落**：每次更新原子写入 `mood.json`；重启任意时长后按 `60 + (value - 60) * 0.5^((now - at) / halfLifeHours)` 现算，不依赖内存定时器。
- **Backlog 保护**：断线重连或冷启动补拉的 `isBacklog` 历史消息不参与关键词心情打分、不重置主动活跃状态，也不触发自动记忆压缩；批次包含任意 `isBacklog` 消息时（含手动强制压缩与混合批次）只允许写摘要/事实并推进 `throughSeq`，抑制 `moodDelta` 与提醒写回。
- **行为影响**：`normal` 档不注入提示词；偏离 `normal` 注入精简 `<mood>` 风格指令（要求不播报心情分），并温和调节主动沉默阈值（`bright/good` ×0.8，`low/sad` ×1.5，`sad` 暂停群聊主动）。

## 3. 主动话题与防骚扰护栏（`ProactiveEngine`）

状态落盘至 `accounts/<id>/proactive-state.json`，防止重启清零后重复打扰：

- **免打扰时段**：默认 `23:00-08:00`（支持跨零点），免打扰期内 **0 主动触发**。
- **三级配额**：单会话 `1 次/小时`、`3 次/天`；全账号 `6 次/小时`。
- **连续无回应熔断（`unansweredStreak`）**：主动发言 1 次对方未回时沉默阈值翻倍（`idle * 2^streak`）；**连续 2 次无回复自动暂停沉默触发**，直到对方再次主动发言清零。
- **断网与限流协同**：Transport 非 `LIVE` 时冻结主动触发；`P2`（沉默搭话）与 `P1`（到期提醒）走统一 `OutboundRateLimiter`，遭遇 Biz `429` 自动冻结低优主动流量。

## 表情

- Agent 看不到图片，因此 16 个自带表情各有固定中文名（`packages/core/src/orchestration/stickers.ts`），名字与含义写进每个会话的 `AGENTS.md`，由 Agent 按语境主动使用。
- 入站的 `[sticker:<id>]`（含被引用的消息）在 `ConversationCoordinator` 入口换成 `[表情:开心]` 这类名字，记忆、心情与提示词都只见到名字；个人表情包没有名字，统一显示为 `[表情:自定义图片]`。
- 出站正文里的 `[表情:名字]` 拆成单独一条表情消息，与文字分开发送，照常占用限流额度；不存在的名字不发出，记告警日志并通过工具结果的 `unknownStickers` 告知 Agent。
- `sticker_id` 按 Biz 的固定规则由素材名派生，不请求表情列表；`stickers.test.ts` 核对清单与 `BuiltinStickers.java` 一致，新增自带表情须同时在两边登记。

## 4. 预算守卫（`CostGuard`）

按账号每日落盘 `cost-usage.json`，记录后台调用次数、输入/输出 token 与估算费用。达到 `dailyBudgetUsd` 或 `dailyCallCap` 后后台摘要直接返回 `failed_budget`（HTTP 429），不再调用后台模型，也不写任何记忆文件；前台聊天与回复不受影响。
