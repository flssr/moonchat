# Jadekaninchen

Jadekaninchen 是 [OneBot 桥](../onebot) 的 DSH 应用端：把 MondChat 的私聊和群接成 DSH 会话，MondChat 里有人说话 → 唤醒对应会话 → agent 自己决定看不看、回不回。

一个插件可以同时管多个 **agent 账号**。每个账号有自己的桥、端口、人格、记忆、心情和会话映射，互不串线；在面板里点「添加账号」粘贴 MondChat 的一次性 account_key，插件会自动分配端口并启动桥。

它不直接连 MondChat，也不碰 MondChat 的数据库。桥与插件都在 agent 侧：桥从该 agent 同账号的 Dispatch `/im` 收实时事件，发送走 Biz REST；好友申请、群成员等业务动作仍走 Biz。

```
MondChat ── Dispatch /im + Biz REST ── 桥（integrations/onebot）── OneBot 12/WS ── 本插件 ── DSH 会话
```

从零开始连接（含新建 agent、安装插件、添加账号）见 [Jadekaninchen 连接 MondChat 教程](../../docs/guides/jadekaninchen-mondchat.md)。

桥需要 Node ≥ 22 与一次性 agent 账号密钥；限流由 Biz 执行，不在插件或桥里写死阈值。

从源码跑时，`integrations/onebot` 要先执行一次 `npm install`；发布套件里已经带了 `node_modules`。插件启动桥前会检查桥同目录 `package.json` 的依赖，缺了会直接提示“先在 integrations/onebot 运行 npm install”，不会再只显示退出码 1。

## 结构

```
index.js              装配：建 manager、ctx.provide('mondchat')、挂路由
src/
  manager.js          多账号：accounts.json、端口分配、启停、账号级委托
  service.js          单账号用例层：会话、桥、设置、定时器；面板/工具/路由都调它
  routes.js           HTTP 路由：只做协议转换，注册进宿主共享 /api 通道
  tools.js            工具注册：只决定把哪些工具挂到哪个 agent
  tools/              每个工具一个文件
    unread.js         mondchat_unread：取走积压消息
    send.js           mondchat_send：在当前会话发言，长回复自动分条
    recall.js         mondchat_recall：读本地长期记忆
    present.js        ContentBlock 与 OneBot 消息段的呈现辅助
  memory/
    store.js          原话层：JSONL 追加、按会话读、30 天保留期
    short.js          短期层：每会话滚动摘要
    core.js           长期层入口：SQLite 优先，JSON 回退
    core-sqlite.js    SQLite + FTS5 BM25
    core-json.js      JSON 回退与旧事实迁移
    compress.js       压缩提示词、模型输出解析与夹紧
    model.js          后台记忆任务的最小宿主模型调用
  mood/
    store.js          心情：值、按半衰期回落、最近变化
  persona/
    personas.js       人格卡：seed、frontmatter、当前正文
  bridge/client.js    OneBot 12 WS 客户端：连接、echo、退避
  model/              纯数据与纯函数，能脱离宿主单测
    conversation.js   ConversationId、Conversation、describe/titleOf
    message.js        InboundMessage、入站解析、队列上限
    settings.js       全局设置、每会话覆盖、gateFor、时区与安静时段
    mood.js           心情等级、说话风格、关键词评分、模型判定解析
    prompt.js         结构化提示词（persona/self/context/memory/mood/language/task/rules）
    wake.js           唤醒原因
    bridge.js         BridgeState（进程态 / 连接态分开）
personas/             自带人格卡，首次启动复制到各账号数据目录
mock-onebot.mjs       简易 OneBot 12 mock 服务端：没有 IM 时冒充桥
mock-onebot.test.mjs  mock 服务的真实 WS 冒烟
ws-integration.test.mjs  mock WS + 插件 bridge/记忆/人格路由的端到端联调
selftest.mjs          假 ctx + 假 WebSocket，覆盖收/发/会话/设置/提示词/记忆/多账号
```

分层只有两条：**`model/` 不碰宿主**（可以单独 assert）；**`routes.js` 不写业务**（校验 + 调 service）。`manager.js` 只做账号清单与生命周期，单账号逻辑都在 `service.js`。

## 开发规范

**分层**

| 文件 | 可以做什么 | 不可以做什么 |
| --- | --- | --- |
| `index.js` | 建 manager、`ctx.provide`、挂路由 | 写业务逻辑 |
| `src/manager.js` | 账号清单、端口、启停、按账号委托 | 单账号会话/记忆逻辑 |
| `src/service.js` | 用例与状态、定时器、桥进程 | 认 HTTP、认槽位、拼提示词 |
| `src/routes.js` | 解析请求、调 service、包 JSON | 业务判定（该不该发、能不能改） |
| `src/tools.js` | 决定挂哪些工具 | 工具本体 |
| `src/tools/<name>.js` | 单个工具的 schema 与校验 | 跨工具共享状态 |
| `src/bridge/client.js` | OneBot 12 协议：连接、echo、退避 | 会话、设置、持久化 |
| `src/model/` | 纯数据与纯函数 | `import node:http`、读环境变量、起定时器 |

**实体**

- 会话标识用 `ConversationId` 的概念（`kind` + `id`），不要在任何地方手拼 `'private:100'` 字符串再拆；
- 会话的数据放在一个 `Conversation` 里，不要再开平行的 `Map` 存队列/丢弃/最近活动；
- 实体只存数据；推进状态用 `recordMessage` / `takeMessages` / `gateFor` 这类纯函数返回新对象。

**提示词**

- 工作区 `AGENTS.md` 里写人格 + MondChat 协议（`mondchat_unread` / `mondchat_send` / `mondchat_recall`、群聊只接相关、回复语言、DSH 会话不可见、长回复自动分条、一个很小的示例）；协议存在时唤醒只有一行 `<wake ... />` + `<task>`，不再发人格、规则、示例和记忆；只有 `AGENTS.md` 写不进去时才回退完整提示词；
- 需要旧记忆时由 agent 调 `mondchat_recall`，唤醒本身不重复注入记忆；
- 多账号时 `<wake self="账号名" />` 固定当前 MondChat 账号，避免 agent 把自己当成另一个账号；
- 群聊规则在 `AGENTS.md` 协议里：只在对这个账号说、或明显与它相关时发言，减少刷屏；
- 回复语言在协议里按账号的 `language` 写死；只有回退完整提示词时才用 `<language>` 标签；
- 改模板必须同步 `selftest.mjs` 里的标签断言。

**配置**

- 账号清单（名称、桥地址、人格、是否自动起桥）进 `$DSH_HOME/mondchat/accounts.json`，面板的添加/改名/移除都写这里；
- 全局默认值（时区、语言、群聊、闸门、心情、余额、报错档位）仍写 profile patch；账号级的人格与桥不写 patch；
- 运行时数据（每会话覆盖、会话映射）进**该账号目录**的 `state.json`；两者互不覆盖；
- 旧单账号没有 `accounts.json` 时继续用 `$DSH_HOME/mondchat/` 根目录，第一次添加第二个账号时自动把旧账号登记为 `default` 并保留原数据；
- 新账号的数据在 `$DSH_HOME/mondchat/accounts/<id>/`：`memory.jsonl`、`memory-short.json`、`memory-core.sqlite`、`mood.json`、`state.json`、`personas/`、`secrets.json`，以及按账号名命名的 DSH 工作区（如 `兔子二号/`，里面有插件管理的 `AGENTS.md` 人格）；
- 原话只追加，不参与 `state.json` 的整体重写；摘要和事实单独原子替换；
- 密钥只从该账号目录的 `secrets.json`、`accountKey` 或 `accountKeyFile` 读，不进日志、不进 `state.json`、不写进 patch；
- 端口从 6700 起自动找空闲的；账号清单里已有端口会跳过。

**测试**

- `npm test` 必须绿；新增分支或纯函数至少留一条 `assert`；
- 不引测试框架，不写 fixture 文件；假宿主在 `selftest.mjs` 的 `makeHost` 里，新服务方法/路由要在那里补用例；
- 涉及真机行为（桥连接、面板渲染）的改动，说明验到哪一步、哪些没验。

**提交与文档**

- 提交用中文陈述句，一次提交只做一件事；
- 行为变化同步本 README；若触及平台边界（Biz 的写入口、Dispatch 凭据、agent 收消息口径），同时改 `docs/truth` 并只在 `docs/history` 追加；
- 不提交密钥、`node_modules`、临时探针脚本。

**改完怎么验**

```powershell
cd integrations/jadekaninchen && npm test
# 真宿主里重载：plugin_manager set_bundle jadekaninchen(false) → 再 true
# 然后看 6700 上有没有连接（插件 ↔ 桥）
```

## 没有 IM 时怎么测

`integrations/onebot` 已经改成 Dispatch 实时事件 + Biz REST 发送；没有真桥时用仓库里的 `mock-onebot.mjs` 冒充 6700 端口，发私聊/群消息给插件，插件的记忆、唤醒和工具都照常跑。

```powershell
cd integrations/jadekaninchen
node mock-onebot.mjs --port 6700
# 另一个窗口：把插件配置的 bridge 指到 ws://127.0.0.1:6700
```

mock 起来后按提示在终端输入：`p <文本>` 发私聊，`g <文本>` 发群聊，`q` 退出。`--interval 5000` 可以每 5 秒自动发一条；`--text` 起来后先发一条。它只实现插件用到的动作和事件，不连真实平台服务，也不写数据库。

自动化联调：`node ws-integration.test.mjs` 会起 mock 桥、真实连上插件的 bridge 客户端，走一遍消息入队、人格注入、短期/长期记忆、压缩、`mondchat_recall`、发言和人格编辑路由；不需要 DSH 或 IM。

**不做**

- 不在插件里发明 OneBot 私有动作，协议面归 `integrations/onebot`；
- 不在客户端做业务判定，面板只呈现与提交。

## 界面

侧栏面板里和「便签」「自动化任务」并排，点图标在主栏整页打开，显示：

- 顶部当前账号、桥状态、当前人格与心情，以及会话 / 待处理 / 原话 / 长期事实四个汇总数；
- **Agent 账号卡**：所有账号的状态、端口、人格、未读数；点「切换」换当前账号；「添加账号」只需要账号名称 + 一次性密钥；「启动全部桥 / 停止全部桥」一键操作；
- 第一次使用且所有账号都还没密钥时，顶部出现三步引导：MondChat 创建 agent → 复制 account_key → 添加账号并粘贴；
- 当前账号的名称、人格下拉、桥地址、账号密钥与桥 accessToken 都在同一张账号卡里改；保存后立刻生效，不需要重装插件（换密钥后重启桥才用新值）；
- 群聊接入卡：总开关决定是否接群，群号白名单决定只接哪些群（留空 = 全部）；
- 桥的进程态与连接态、连的哪个地址、桥脚本（旧账号还显示密钥文件路径）；
- 心情的等级、进度条、原因和最近变化，可手动推、可重置；
- 主动话题闸门、安静时段、模型、工作目录、心情开关与模型判定开关、报错提醒档位；
- 三层记忆的计数，以及长期事实的 JSON 导入入口；
- 日志卡：一键导出 `.log`（内容就是 `$DSH_HOME/mondchat/jadekaninchen.log`，所有账号共用）；
- 已接入的每个 MondChat 会话：名字、DSH 会话是否在线、还有几条待处理、最近一条消息的时间和主动话题摘要。

页面每 5 秒刷新一次，数据来自 `/api/mondchat/status?account=<id>`（走共享 `/api` 通道，和别的插件同一套会话鉴权）；不传 `account` 就用第一个账号，旧调用保持兼容。

可操作的：

- **添加 / 改名 / 移除账号**：`POST /api/mondchat/accounts`，`add` 自动分配空闲端口并启动桥；`remove` 只从列表移除、不删本地人格与记忆；最后一个账号不能移除；
- **切换账号**：面板只换当前账号的请求作用域，不动桥与数据；
- **启动 / 停止 / 重启桥**：`POST /api/mondchat/bridge`，body 带 `account`；插件用 `subprocess.spawn` 托管桥进程，卸载时一起停；只允许操作自己托管的桥。端口上已有外部桥在应答时，面板禁用启动与重启，服务层和路由也会拒绝外部桥的启动、停止与重启，避免重复进程和撞端口；
- **桥地址（含端口）**：账号级，在「Agent 账号」卡里改，存在 `accounts.json`；改了会重启这个账号的桥。托管桥时子进程绑的就是这个地址的 host 与 port；
- **账号密钥 / 桥 accessToken**：同一张账号卡里改，随 `POST /api/mondchat/accounts` 的 `update` 提交；只写该账号目录的 `secrets.json`，不进 profile patch，面板只回显末 4 位；
- **时区与回复语言**：`POST /api/mondchat/settings` 的 `global`，写回 profile patch（会触发一次插件重装，所有桥跟着重连）；
- **群聊接入**：同一路由的 `global.groups` 与 `global.groupWhitelist`，写回 profile patch，保存后重装一次；白名单留空表示不限制，填了就只接名单里的群；
- **每个会话的主动话题闸门**：同一路由的 `gate`（安静分钟、每小时上限、免打扰时段、开关），写该账号的 `state.json`，立刻生效不重装；提交空 gate 表示回到全局；
- **导入记忆**：`POST /api/mondchat/memory`，body 为 `{ action: 'import', data: <JSON> }`；导入到当前账号；校验和合并都在服务层；
- **手动推心情**：`POST /api/mondchat/mood`，body 为 `{ action: 'adjust', delta }` 或 `{ action: 'reset' }`；只写当前账号的运行状态，不重装插件。

## 行为

| 事 | 怎么做 |
| --- | --- |
| 一个 MondChat agent 账号 | 一个独立的桥、端口、工作区、人格目录、记忆和 `state.json`；账号清单在 `accounts.json` |
| 一个 MondChat 私聊/群 | 一个 DSH 会话，映射存在当前账号的 `state.json`，重启后接着用；多账号时标题带账号名 |
| 群聊白名单 | 非空时只接名单里的群号；关掉群聊时整组消息都不入站；白名单为空表示不限制 |
| 来消息 | 进内存队列，3 秒去抖后给会话发一句唤醒语 |
| agent 看消息 | 调 `mondchat_unread`；读走即清空，不重复出现 |
| agent 回忆 | 调 `mondchat_recall`；短期摘要 + 长期事实 + 原话兜底，取走队列或重启后仍在，可按关键词检索 |
| 记忆整理 | 原话攒到阈值或会话空闲时，后台调一次宿主模型：更早的段落压成短期摘要，重要事实进核心记忆；永远保留最后 `tailMessages` 条原话 |
| 心情 | 聊天里的话按关键词推一推（群聊只算三成），随时间回到基线；偏离平常时，唤醒提示词带上这一轮该怎么说话 |
| agent 发言 | 调 `mondchat_send`；长回复按句拆成几条（约 120 字一条，间隔 400ms），也可以用 `\|\|\|` 指定分条；不调就是不想说，没有哨兵文本、没有自动转发 |
| 权限 | 会话建好后按 `permissionPresets` 里 `sandbox === 'read-only'` 的档位压成只读 |
| 主动话题 | 每个会话各自的闸门：安静满 `idleMinutes`、不在免打扰时段、每小时不超过 `maxPerHour` |
| 桥进程 | 可由面板托管（`subprocess.spawn`），也可自己在外面跑；插件只负责连，不接管外部桥的启停 |
| 断线 | 桥不可达时指数退避重连（最长 30 秒），期间消息不补（桥本身也不回填历史） |
| 唤醒失败 | 排队被拒（比如 agent 正忙）时留着手里的消息，15 秒后补一次重试 |

## 多账号

- 账号清单在 `$DSH_HOME/mondchat/accounts.json`；每个新账号一个 `accounts/<id>/` 目录，旧单账号继续用根目录 `$DSH_HOME/mondchat/`，数据不搬家。
- 第一个账号沿用旧配置；在面板里添加第二个账号时，旧账号自动登记成 `default`，原有会话、人格、记忆都还在。
- 每个账号独立：桥进程与端口、`secrets.json`、`personas/`、三层记忆、`mood.json`、`state.json`、DSH 工作区。改 A 账号的人格或记忆不会影响 B。
- 新账号的 DSH 工作区用账号名做目录名，侧栏分组会显示「兔子二号」而不是一堆同名 Jadekaninchen；账号改名不会搬工作区，避免旧会话换组。
- 面板所有卡片都作用于「当前账号」；顶部切账号即可。
- 账号名会写进唤醒提示词的 `<self>` 和新建 DSH 会话标题；旧账号保持原提示词与会话标题，不突然改名。
- 端口从 6700 起自动找空闲的；插件只记录自己分配的端口。要接外部桥，添加账号时把 `bridge` 写成那个 `ws://` 地址即可。
- 自动起桥：新添加的账号默认自动启动；旧单账号保持原来的手动/面板启动行为。`autoStartBridge: false` 可关闭插件启动与新账号添加时的自动拉起；只想关某一个账号，把 `accounts.json` 里它的 `autoStart` 设为 `false`。

## 记忆

三层，互不替代，都按账号隔离：

| 层 | 存什么 | 在哪 |
| --- | --- | --- |
| 原话 | 每条入站/出站消息，保留 30 天 | 账号目录的 `memory.jsonl` |
| 短期 | 每个会话一段滚动摘要，覆盖更早的段落 | 账号目录的 `memory-short.json` |
| 长期 | 结构化事实（文本、主体、重要度、是否过时） | 账号目录的 `memory-core.sqlite` |

- 账号目录是 `$DSH_HOME/mondchat/accounts/<id>/`；旧单账号仍用 `$DSH_HOME/mondchat/` 根目录。
- 触发：原话攒到 `compressMessages` 条或 `compressChars` 字符，或会话空闲 `idleMinutes` 分钟后，后台调一次宿主模型；永远保留最后 `tailMessages` 条原话，压缩边界附近不会只剩摘要。
- 导入：面板「记忆」卡选一个 JSON 文件导入**当前账号**的长期事实，格式为 `{ "facts": [...] }` 或直接给对象数组；每条要有 `conversation`（`private:<id>` / `group:<id>`）和 `text`，可选 `subject` / `subjectName` / `importance` / `at`。坏条目跳过并计数，导入的事实仍按同会话、同主体的合并与过时规则处理。
- 长期事实先和同会话、同主体的旧事实比对：能合并就合并，冲突（否定词/数字不同）把旧的标 `stale`，不直接删。检索用 SQLite FTS5 的中文二元切词 + BM25，再乘重要度和新近程度；`node:sqlite` 不可用时自动回退 JSON 后端。
- 作用域：事实只在原会话可见，不跨私聊也不进群；人物档案按会话和账号持久化，不会把别处或别的账号的私聊内容带进来。短期摘要也按会话隔离。
- 失败：模型不可用、输出不是合法 JSON 或调用失败时，原话和旧摘要都不动，下次再试；摘要先落盘成功，原话仍按保留期管理。
- 成本：一次整理最多一次模型调用，只有在阈值/空闲触发时才发生；不做向量检索，不引 embedding。

### QQ 侧记忆（可选，只读）

如果同一个 agent 同时还挂在 QQ 上（例如 DSH 的 Aurabot），可以让它知道 QQ 那边刚聊了什么：

- 数据源：`$DSH_HOME/mondchat/qq-events/qq-memory.json`，由外部每天写出，格式 `{ updatedDay, days: ["YYYY-MM-DD"], byDay: { "YYYY-MM-DD": [{ at, chat, who, text }] } }`。没有这个文件就什么都不做，不影响原有记忆。
- 注入：只取最近 4 条，渲染成独立的 `<qq-memory>` 块（附带「这是另一个渠道的只读上下文，不要声称自己正在那边聊天」的说明），和本平台的三层记忆分开。
- 时机：DSH 会话第一次唤醒时注入；之后只有内容变了才重新注入（按内容签名比较），避免每轮重复。
- 开关：`config.qqMemory: false` 关闭；`config.qqEventsFile` 指定别的路径。
- 只读：插件不写这个文件，也不把 QQ 的内容混进本账号的长期事实，避免两边互相污染。

## 心情

每个账号一份心情（该账号目录的 `mood.json`），不按会话拆；值域 0~100，基线 60，平常是「平平常常」。

- 变化：入站消息按关键词加减（夸奖 / 关心往上，辱骂 / 冷落往下），单条最多 ±20；私聊按全额，群聊只算三成。开启 `mood.judge` 后，每次 agent 发言还会让宿主模型看一轮「对方说的 + 自己回的」，同一会话 60 秒最多一次；模型没把握（confidence < 0.6）或变化 < 2 不算。
- 回落：按 `mood.halfLifeHours`（默认 3 小时）往基线走一半，一天后基本回到平常。
- 说话方式：等级偏离平常时，唤醒提示词加 `<mood>`，里面是英文的 `<style>`（这一轮怎么说话）和 `<why>`（因为什么）；「平平常常」不注入，免得把人格念定。回复语言仍只由 `<language>` 决定。
- 手动：面板显示等级、进度条和最近 5 次变化，可以「开心一点 / 低落一点 / 回到平常」；`mood.enabled: false` 时全部关闭，手动按钮也不可用。

## 人格

人格卡是 Markdown 文件，放在**每个账号目录**的 `personas/` 下（旧单账号是 `$DSH_HOME/mondchat/personas/`）：

```markdown
---
name: Jadekaninchen
description: 一句话介绍这个人格
tags: [默认, 简洁]
---

## 身份
你是谁、在什么场景里聊天。

## 说话方式
句子长短、语气、常用词、要不要用 Markdown、要不要用表情。

## 性格与偏好
在意什么、不喜欢什么、遇到不同意见怎么处理。

## 边界
不能做什么、不能假装拥有什么、隐私和群聊里的规矩。
```

- 字段：`name` 必填（最多 40 字）；`description` 可选（最多 120 字）；`tags` 可选（最多 8 个，每个最多 20 字）；正文必填（最多 20000 字）。
- 正文建议按「身份 / 说话方式 / 性格与偏好 / 边界」四段写；模板可以在面板里一键填入。
- 插件自带 `personas/jadekaninchen.md`；每个账号首次启动时复制到自己的 `personas/`，不覆盖用户已改的版本。
- 面板「人格编辑器」作用于**当前账号**：可以选已有的人格、新建、改名称/简介/标签/正文、删除非当前人格；保存写该账号的 Markdown 文件。
- 当前人格在「Agent 账号」卡的下拉里选，保存后写入该账号的 `AGENTS.md`；新会话或重启 DSH 后按新人格跑，旧会话可能继续用已经加载的版本；旧单账号仍然可以用配置 `persona` 指定。
- 人格正文和 MondChat 协议会同步写进**该账号工作区**的 `AGENTS.md`，由 DSH 作为工作区指令加载；只有写不进去时才回退到唤醒提示词的 `<persona>`。这样人格和协议不会每轮重复出现在工作区对话里。
- 面板编辑人格后，当前账号的 `AGENTS.md` 会跟着更新；工作区里那份是插件管理的，不要手改。
- 人格 id 只认英文字母、数字、`-`、`_`；文件坏了跳过，找不到就退回列表第一个/兜底文本。
- 人格与记忆都按账号隔离：A 账号的人格改动不会出现在 B，记忆也不会串；同一账号内换人格不会清空记忆（记忆仍按会话存）。

## 挂载

**本地链接安装**（在 profile 目录，通常是 `%USERPROFILE%\.dsh\profiles\<名字>\`）：

```jsonc
// package.json
{
  "dependencies": { "jadekaninchen": "link:D:/CODE_SPACE/MoonChat/integrations/jadekaninchen" },
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "jadekaninchen"] } }
}
```

```powershell
pnpm install    # profile 目录
# 重启 DSH
```

配置写在 profile 的 `cordis.patch.yml`：

```yaml
- id: jadekaninchen
  config:
    # 下面是“默认账号 / 旧单账号”的配置；新增账号由面板写 accounts.json，不写这里。
    bridge: ws://127.0.0.1:6700    # 桥地址即端口来源；托管桥时子进程绑这里的 host/port
    # accessToken: ''            # 桥设了 ONEBOT_ACCESS_TOKEN 时才要；托管时原样传给子进程
    # accountLabel: 默认账号      # 多账号时显示在面板与会话标题；旧账号默认不注入提示词
    # autoStartBridge: false     # true = 插件启动时自动拉起旧单账号的桥；新账号默认自动
    # workspace: /path/to/dir     # 默认 $DSH_HOME/mondchat/Jadekaninchen；DSH 里的分组名跟随这个目录名
    # persona: jadekaninchen     # 数据目录 personas/<id>.md
    # memoryFile: /path/to/memory.jsonl   # 默认 $DSH_HOME/mondchat/memory.jsonl
    # shortMemoryFile: /path/to/memory-short.json
    # coreDatabaseFile: /path/to/memory-core.sqlite
    # coreMemoryFile: /path/to/memory-core.json   # 旧 JSON 首次启动自动导入
    # memory:
    #   auto: true                 # false = 只手动 compressNow
    #   compressMessages: 40      # 攒够多少条原话触发
    #   compressChars: 24000      # 或攒够多少字符触发
    #   tailMessages: 12          # 压缩时永远留多少条原话
    #   idleMinutes: 10           # 空闲多久后整理
    #   retainDays: 30            # 原话保留天数
    # moodFile: /path/to/mood.json
    # mood:
    #   enabled: true             # false = 心情全关，也不注入提示词
    #   judge: false              # 每轮回完让模型判一次，默认关
    #   halfLifeHours: 3          # 多久回落到基线的一半
    # groups: true
    # groupWhitelist: [1, 2]      # 只接这些群号（OneBot 的 group_id 即业务 room_id）；空 = 不限
    # timezone: Asia/Shanghai     # 空 = 跟随宿主；提示词里的时间与免打扰都按它算
    # language: zh                # 回复语言，写进提示词的 <language>
    # accountKeyFile: ~/.mondchat.key   # 旧单账号/面板启停桥时读它；也可以直接给 accountKey
    # apiBase: https://api.mondchat.com
    # bridgeScript: /path/to/integrations/onebot/bridge.mjs   # 默认按插件位置推导
    # bridgeCommand: [node, /path/to/bridge.mjs]              # 给了就覆盖上面两行
    # model: { provider: deepseek, model: deepseek-chat }   # 不填就跟 DSH 默认
    # proactive:
    #   enabled: true
    #   idleMinutes: 60
    #   maxPerHour: 2
    #   quietHours: '23:00-08:00'
```

多账号不需要改这份 YAML：在面板里添加账号，清单写到 `$DSH_HOME/mondchat/accounts.json`，每个账号的数据在自己的 `accounts/<id>/` 里。旧账号第一次和新账号并存时会自动登记为 `default`；从那一刻起，旧账号的桥地址与人格也以 `accounts.json` 为准（密钥仍可用 `accountKey` / `accountKeyFile`），patch 里的 `bridge` / `persona` 只作为首次登记前的种子。

自检：`npm test`（假 ctx + 假 WebSocket，覆盖收/发/会话复用/只读预设/主动话题闸门/token 传递/托管桥重启/外部桥启停防护/卸载回收/人格 seed 与提示词、三层记忆写入、合并、检索、导入路由、心情评分与回落、模型判心情、压缩解析与提示词注入、多账号隔离与账号路由；外加 mock-onebot 的真实 WS 冒烟和 mock WS + 插件 bridge/记忆/人格/心情路由的端到端联调；不连 DSH 也不连真桥）。

## 不做什么

- 不读 MondChat 的未读角标、也不替 agent 上报已读——桥不暴露那条路径，agent 的“未读”就是它队列里没取走的；
- 不转发图片/文件（平台没有附件）；
- 不做好友白名单：能不能私聊由 MondChat 的好友关系决定，能不能在群里说话由群成员关系决定；群聊白名单只按群号过滤入站，不代替群成员关系；
- 不把工具注册成全局：只在它自己建出来的会话里可见，你自己的 DSH 会话不会多出 `mondchat_*`；
- 记忆只在本机、按账号隔离：原话 + 短期摘要 + 结构化事实，不做向量检索、不做平台托管记忆；需要语义召回时再在 `src/memory/` 上扩。
