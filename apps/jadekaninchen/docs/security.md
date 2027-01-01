# Jadekaninchen 安全护栏与权限模型（Harness Security）

Jadekaninchen 遵循**最小授权原则**：不向外部 Harness / Agent 注入宿主机文件系统/终端能力，不向其暴露 MondChat 凭据或跨会话上下文，并对外暴露的控制面执行强鉴权。

> **重要边界声明（诚实安全模型）**：ACP 的 `fs`/`terminal` 关闭与 `session/request_permission` 拦截，以及原生 `codex app-server` 的 `sandbox: "read-only"` 与审批拒绝护栏，保证的是 **Jadekaninchen 自身绝不向 Agent 注入宿主机文件/终端能力，也绝不批准 Agent 向客户端发起的越权请求**；它**无法阻止第三方 CLI 进程内部自带的原生工具**（如 CLI 自己直接调 OS syscall 或在 `cwd` 中执行 `cd ..`）。若需强 OS 级隔离，请将守护进程运行在专用低权限 OS 账号、容器或虚拟机中。

## 1. Harness 运行时强制护栏（`@jadekaninchen/runtime-acp`：ACP、原生 `codex app-server` 与 `claude -p`）

以下护栏硬编码在 `AcpSessionClient`、`CodexSessionClient` 与 `ClaudeSessionClient` 中，不提供关闭开关：

| 护栏 | 实现方式 | 验收行为 |
| --- | --- | --- |
| **不注入文件系统与终端能力** | ACP `initialize` 强制声明 `clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }`；原生 `codex app-server` `thread/start` 强制声明 `sandbox: "read-only"`、`sandboxPolicy: { type: "readOnly" }`、`approvalPolicy: "on-request"`、`approvalsReviewer: "user"` | 若 ACP Agent 仍发起 `fs/*`/`terminal/*` 请求直接返回 `-32003`；若 Codex 发起命令执行、文件修改、补丁应用或非 `mondchat` MCP 审批请求一律显式拒绝并记告警日志 |
| **结构化权限默认拒绝** | `session/request_permission`（ACP）与审批回调（Codex）仅当结构化 `toolName`/`name` 精确匹配我们注入的工具集合（`mondchat_unread` / `mondchat_send` / `mondchat_recall` / `mondchat_remember` / `mondchat_summarize` 及其 `mondchat` 前缀形式）且 `kind` 不属于 `execute` / `edit` / `delete` / `move` / `switch_mode` 时放行（若携带 `serverName` 则必须为 `mondchat`） | **绝不匹配自由文本 `title`**；上述危险 `kind` 或非白名单工具一律拒绝。**残余风险**：协议级工具标记未将 MCP Server 身份加密绑定进权限请求；真正不可绕过的安全边界是操作系统用户/容器隔离 |
| **后台无工具 ACP/Codex 会话隔离** | 后台记忆摘要每次调用创建独立临时目录（`jk-bg-acp-*` / `jk-bg-codex-*`），`session/new` 固定 `mcpServers: []`、`thread/start` 不挂载任何 `mcp_servers.*`；ACP `initialize` 关闭 `fs`/`terminal` 并拒绝全部 `session/request_permission`，Codex `ephemeral: true` + `sandbox: "read-only"` 并无条件拒绝全部审批请求；系统指令写入临时 `AGENTS.md` 且在 `session/prompt` 顶部再次包裹；超时 30s 握手 / 45s 空闲 / 90s 总时长后 `session/cancel` 或 `turn/interrupt` 宽限 2s，最终必杀进程树并清理临时目录 | 后台模型物理上不存在 `mondchat_send` 或其他 MCP 工具；不污染前景会话工作区与用户 CLI 历史；全局并发上限 2、单账号 1，手动优先，daemon 关停立即中止在途子进程树 |
| **Claude 无内置工具** | `claude -p` 固定携带 `--tools=`、`--strict-mcp-config`、`--permission-mode dontAsk`，`--allowedTools` 仅含 `mondchat_*`；关闭钩子、`CLAUDE.md`、自动记忆与会话落盘。仍读取用户级 `settings.json`，因为 API Key 或网关可能配置在那里 | CLI 发起的任何控制请求一律拒绝；桥接令牌经环境变量传入，不出现在命令行。后台记忆摘要用同样的参数在临时目录（`jk-bg-claude-*`）单独起进程，但不挂载任何 MCP Server。**残余风险**：用户自己在 `settings.json` 中放行的权限规则仍然有效，出现白名单外工具时记告警日志 |
| **每会话独立 `cwd`** | 每会话以 `accounts/<accountId>/workspaces/<convKey>/` 为工作目录，目录内**仅写入该会话的 `AGENTS.md`**（上下文与提示词层面隔离，防跨会话串聊） | 目录内零 `secrets.json`、零其他账号数据、零其他会话历史（强 OS 边界仍依赖操作系统用户/容器隔离） |
| **环境变量白名单 + `passEnv`** | `sanitizeChildEnv` 采用显式 OS 运行时白名单（`PATH`/`HOME`/`TEMP` 等）+ 配置显式声明的 `passEnv`（如 `codex` 声明 `["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"]`、`dsh` 声明 `["DEEPSEEK_API_KEY", "DSH_HOME"]`、`opencode` 声明其 provider key 列表）+ 配置 `env`，并永久硬剥离 `MONDCHAT_ACCOUNT_KEY`、`JADEKANINCHEN_ACCOUNT_KEY`、`ONEBOT_ACCESS_TOKEN` 与 `JK_SECRET_*`；子进程 PATH 以兜底方式追加内置 Node 目录（不覆盖用户 PATH 优先级），以便 npm `.cmd` 垫片运行 | 未在 `passEnv` 中显式声明的宿主凭据及 MondChat 平台密钥绝不透传给子进程 |
| **命令探测与短生命周期探针边界** | 命令先按 `PATH`/`PATHEXT` 解析；未命中时仅对已知厂牌探测常见本机安装目录与 Windows 开始菜单 `.lnk`（仅接受本机盘符目标，拒绝 UNC/设备路径；单文件 ≤64 KB、最多 512 个并缓存 30s）。模型发现与连接测试在临时隔离工作目录运行（DSH 使用临时 `--patch`、Antigravity 注入 `AGY_CLI_DISABLE_AUTO_UPDATE=true`、Codex 使用只读 `codex app-server` 探针），完成后立即销毁进程树 | 不执行远程共享路径，不污染用户配置或历史，不改变子进程环境白名单 |
| **握手 + 回合三超时与进程树强杀** | 握手超时：**30s**（覆盖 `initialize` 与 `session/new` / `thread/start`）；回合双超时：**45s 空闲** + **180s 总时长**。触发后 `session/cancel` / `turn/interrupt` 宽限 2s 未退即杀整棵进程树 | Windows 执行 `taskkill /PID <pid> /T /F`；POSIX 使用独立进程组 `process.kill(-pid, 'SIGKILL')`，不留孤儿进程，不卡死会话队列 |
| **Windows `stderr` 独立消费** | `attachStderrDrainer` 独立监听并持续消费 `child.stderr` 写入有界环形缓冲（100 行） | 防止子进程写 `stderr` 填满管道触发 Windows stdio 崩溃 |
| **严禁重试回合提示** | `ConversationCoordinator`、`AcpAgentAdapter`、`CodexAppServerAdapter` 与 `ClaudeStreamJsonAdapter` 在回合失败或超时时直接中止并清理进程，**永不自动重试**（正常结束但正文没有发出时的一次提醒见下方「沉默语义」，它不是重试）；单回合内 `mondchat_send` 采用基于 `(turnId, text, chunkIndex)` 的确定性 `client_message_id` | 避免重复发言事故 |

## 2. 窄 MCP Server（单会话作用域）

`session/new` 仅向 Agent 挂载本地窄 MCP Server（`mcp-stdio-bin.js`，桥接超时 150s）：

- **工具面**：
  - `mondchat_unread`：仅读取当前会话本轮待处理的入站消息。
  - `mondchat_send`：仅向当前会话发文本消息，正文里的 `[表情:名字]` 会换成自带表情单独发出（经 L2 500 UTF-16 切分 + 令牌桶限流）。
  - 开启陪伴模式（Phase 1）时额外挂载单会话作用域的 `mondchat_recall`、`mondchat_remember` 与 `mondchat_summarize`（触发后台摘要并落盘 `summary.md` / `MEMORY.md`）。
- **沉默语义**：若 Agent 结束 `session/prompt` 时未调用 `mondchat_send`，Jadekaninchen 不会代发它写的正文（可能是内心独白或小结）。回合以 `end_turn` 正常结束、从未尝试发送、又留有非空且不是 `<silence/>` 的正文时，在同一 ACP 会话里提醒**一次**：要回复就调用 `mondchat_send`，不回复就直接结束；提醒后仍未发送则保持静默。提醒与首个提示共用 180s 总时限，思考内容不算正文；尝试过发送（含失败）就不提醒，避免重复发言。守护进程日志记 `warn`，不含正文。开启 `allowInBandFallback` 的私聊会直接发送正文，不走提醒。提示词要求 Agent 每轮以 `<silence/>` 收尾：有的 Agent（如 OpenCode）会催促没有可见输出的模型继续，导致重复发言；该标记不会发到聊天里，混在正文里时先去掉再判断。
- **单回合上限**：每回合最多 3 次 `mondchat_send`、1 次 `mondchat_summarize`、20 次工具调用，由桥接层计数，与模型无关，主动消息同样适用；一次发送切成几段只算一次。超出的调用被拒绝，随后 `session/cancel` 正常结束本回合（2s 内不结束则重启该会话的 Agent 进程），账号保持在线，日志记 `warn`。
- **凭据零暴露**：窄 MCP 子进程通过本机临时回环端口（`127.0.0.1:0`）+ 单会话随机 256-bit `X-JK-Bridge-Token` 回调守护进程，完全不持有 `account_key` 或 JWT，且无法越权访问其他 `convKey`。

## 3. 密钥与控制面鉴权

- **密钥隔离**：`account_key` 仅存储在 `accounts/<accountId>/secrets.json`（POSIX `0600`）；`GET /api/accounts` 与 `GET /api/status` 永不返回明文 `account_key`；`.gitignore` 屏蔽 `.env`、`*.key`、`secrets.json`。
- **控制面全量鉴权**：`ControlHttpServer` 仅允许绑定回环地址；全路由校验 loopback `Host`（防 DNS rebinding）与同源 `Origin`/`Referer`；除只读探活 `GET /api/health` 外，**全部 `/api/*`（含 GET 与写操作）均强制校验 256-bit `X-JK-Token`**（`timingSafeEqual`，存放在 `0600 daemon.pid`）；`GET /` 返回的静态面板 HTML **绝不内嵌令牌**，由本机操作者通过 `jk start` 输出的一次性链接或手动粘贴解锁。
- **路径穿越防护**：所有账号 ID 与会话键均经 `sanitizeSegment`（拒绝 `.`/`..`）+ `resolveInsideDir` 边界校验，严防逃出 `$JADEKANINCHEN_HOME`。

## 4. 回声过滤与同机 AI 互聊护栏

- **真自回声过滤**：L2 严格过滤 `senderId === selfId` 的自身回声；同机其他受管 AI 账号允许私聊与群聊互聊，不再被当作 echo 丢弃。若收到不在本进程最近发送环（`OwnSentRing`，上限 64，记录 `messageId` 与 `clientMessageId`；出站发送抛错时回收预记录的 `clientMessageId`）内的非 backlog 自身私聊消息，视为人类在桌面/手机端手动接管发言，立即重置该会话 AI-to-AI 连续计数与冷却后再继续过滤。停止账号且无其他在线账号占用同一平台 ID 时清理该 ID。
- **AI-to-AI 防失控**：同机兄弟 AI 的私聊与群聊都经过 `AiToAiGuard`（默认连续 8 轮后冷却 10 分钟、单会话每日 60 轮上限，均可由用户按账号调整或整体关闭；最小回复防抖 5 秒；被拦截的消息仍完整写入 L0 raw 与记忆并抑制该会话主动静默搭话）；手动接管、群里有真人发言或冷却到期后重置连续计数，手动接管严格保留当日已用轮次（日上限仍只按本地自然日零点清零）。
- **边界 `@` 门控与 3 轮熔断**：群聊默认仅响应带词边界的 `@显示名`/`@账号ID`（避免 `@小明` 误触发名为「小」的账号）或回复自己的消息；单群连续自动回复 3 轮即静默冷却 5 分钟，同机 AI 非触发消息绝不清零连击计数；对同机 AI 的回复由 `AiToAiGuard` 计数，不占用熔断次数。同机 AI 只叫名字不写 `@` 也视为点名，真人仍须 `@`；成员显示名写入提示词前去掉换行、引号与尖括号并截断；重连同步身份时不重置熔断计数。
- **出站双层令牌桶**：账号 `45/min`、单会话 `14/min`；`P0`/`P1` 超出限流等待上限时报错而不静默截断半条回复。
