# Phase 1 陪伴能力说明（`@jadekaninchen/companion`）

`@jadekaninchen/companion` 实现 Layer 3（`CompanionPort`），与 L1（MondChat 协议）及 L4（ACP）**完全零耦合**。当 `companionEnabled: false` 时，系统自动退化为纯 ACP 桥（`NoopCompanionService`）。

## 1. 四级持久记忆与 SQLite FTS5 索引（`MemoryService`）

所有事实均以人类可读可编辑的 Markdown 为唯一真相源，`index.sqlite`（Node 22 内置 `node:sqlite` + FTS5 中文二元切词 + BM25 × 重要度 × 90 天时间衰减）为可随时删除重建的派生索引：

- **L0 原话**：`accounts/<id>/memory/raw/<convKey>.jsonl`（只追加，保留 30 天，压缩时始终保留最新 12 条原文不压）。
- **L1 滚动摘要**：`accounts/<id>/memory/conversations/<convKey>/summary.md`（≤ 600 字 + frontmatter `throughSeq`）。
- **L2 事实索引**：`accounts/<id>/memory/conversations/<convKey>/MEMORY.md`（一行一事实，上限 80 行；冲突事实自动将旧行迁入 `archive.md`）。
- **L3 主题深笔记**：`accounts/<id>/memory/conversations/<convKey>/topics/<slug>.md`（单主题 > 5 条或指定 `topic` 时外溢，在 `MEMORY.md` 留 `→ topics/<slug>.md` 指针）。
- **隐私硬隔离**：严格按 `accountId + convKey` 隔离，私聊 A 事实对私聊 B 与群聊 **0 泄露**；仅人工维护的 `memory/self/MEMORY.md` 跨会话只读共享。
- **手改即生效**：人类通过编辑器或控制面 `PUT /api/accounts/:id/memory/:convKey` 修改 `MEMORY.md` 后，`SqliteMemoryIndex` 按文件 `mtimeMs` 自动增量重建，立即被 `mondchat_recall` 命中。
- **双轨写入**：
  - 后台异步抽取：积压达阈值（默认 40 条或 24,000 字符）时调用 `BackgroundLlmPort` 抽取 `{ summary, facts[], reminders[], moodDelta }`，受 `CostGuard` 预算封顶；无 Key 或触达预算上限时自动降级零成本本地启发式抽取。
  - 回合内显式工具：挂载窄 MCP `mondchat_recall` / `mondchat_remember`（单会话作用域）。

## 2. 心情与人格解耦（`MoodService` & `PersonaService`）

- **人格卡**：慢变量，存放在 `accounts/<id>/personas/<personaId>.md`，仅由用户手工编辑，绝不被心情改写。切换当前生效人格或编辑当前人格内容后，控制面会立即重置该账号已跟踪会话的运行时会话，使下一回合重新加载新人格；生效人格 id 真正变化时还会异步通过协调器主动回合（`P1`、走同一出站限流与 `mondchat_send` / inBand 语义）向已知私聊发送新人格问候，默认跳过群聊，且不受主动引擎免打扰/空闲阈值限制。
- **心情**：快变量（`0–100`，基线 `60`），5 档离散等级（`bright / good / normal / low / sad`）+ 可选瞬时 `toneTag`（`playful | touched | annoyed | hurt`）与 `reason`。
- **原子落盘 + 公式回落**：每次更新原子写入 `mood.json`；重启任意时长后按 `60 + (value - 60) * 0.5^((now - at) / halfLifeHours)` 现算，不依赖内存定时器。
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

按账号每日落盘 `cost-usage.json`，记录后台调用次数、输入/输出 token 与估算费用。达到 `dailyBudgetUsd` 或 `dailyCallCap` 后自动将后台记忆抽取降级为本地规则兜底，前台聊天与回复不受任何影响。
