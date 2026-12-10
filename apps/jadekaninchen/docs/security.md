# Jadekaninchen 安全护栏与权限模型（ACP Security）

Jadekaninchen 的核心安全原则是**最小权限与物理隔离**：外部编码/对话 Agent 运行在严格受限的沙箱中，既接触不到 MondChat 账号密钥，也不能读写宿主机任意文件、执行终端命令或跨会话窃取隐私。

## 1. ACP 运行时强制护栏（`@jadekaninchen/runtime-acp`）

以下护栏硬编码在 `AcpSessionClient` 中，不提供关闭开关：

| 护栏 | 实现方式 | 验收行为 |
| --- | --- | --- |
| **禁文件系统与终端** | `initialize` 强制声明 `clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }` | 若 Agent 仍发起任意 `fs/*` 或 `terminal/*` 请求，直接返回 JSON-RPC Error `-32003` 并记录告警日志 |
| **权限默认拒绝** | `session/request_permission` 仅放行白名单内的窄 MCP 工具（`mondchat_unread` / `mondchat_send`，Phase 1 增 `mondchat_recall` / `mondchat_remember`） | 其余所有权限请求（shell、文件写入、外部 MCP 等）一律选 `reject_once` 或 `cancelled` |
| **每会话独立 `cwd`** | 每会话工作区严格隔离在 `accounts/<accountId>/workspaces/<convKey>/`，目录内**仅写入该会话的 `AGENTS.md`** | 零 `secrets.json`、零其他账号数据、零其他会话历史 |
| **环境变量净化** | `sanitizeChildEnv` 在 `spawn` 前剥离 `MONDCHAT_ACCOUNT_KEY`、`JADEKANINCHEN_ACCOUNT_KEY`、`ONEBOT_ACCESS_TOKEN` 与所有 `JK_SECRET_*` | 子进程无法通过环境变量读取平台密钥 |
| **超时与进程树强杀** | 双超时：**45s 无 `session/update` 空闲超时** + **180s 总时长超时**。触发后先发 `session/cancel`，宽限 2s 未退出即强杀整棵进程树 | Windows 执行 `taskkill /PID <pid> /T /F`；POSIX 使用独立进程组 `process.kill(-pid, 'SIGKILL')`，不留孤儿孙进程 |
| **Windows `stderr` 独立消费** | `attachStderrDrainer` 独立监听并持续消费 `child.stderr` 写入有界环形缓冲（100 行） | 防止子进程写 `stderr` 填满管道触发 Windows stdio 崩溃 |
| **严禁重试 `session/prompt`** | `ConversationCoordinator` 与 `AcpAgentAdapter` 在 `session/prompt` 失败或超时时直接中止并清理进程，**永不自动重试** | 避免 Agent 已调用 `mondchat_send` 后发生重复发言事故 |

## 2. 窄 MCP Server（单会话作用域）

`session/new` 仅向 Agent 挂载本地窄 MCP Server（`mcp-stdio-bin.js`）：

- **Phase 0 工具面仅 2 个工具**：
  - `mondchat_unread`：仅读取当前会话本轮待处理的入站消息。
  - `mondchat_send`：仅向当前会话发文本消息（经 L2 500 UTF-16 切分 + 令牌桶限流）。
- **沉默语义**：若 Agent 结束 `session/prompt` 时未调用 `mondchat_send`，Jadekaninchen 保持静默不发任何消息，避免内心思考误发进群聊。
- **凭据零暴露**：窄 MCP 子进程通过本机临时回环端口（`127.0.0.1:0`）+ 单会话随机 256-bit `X-JK-Bridge-Token` 回调守护进程，自身完全不持有 `account_key` 或 JWT，且无法越权访问其他 `convKey`。

## 3. 密钥与控制面隔离

- **密钥隔离**：`account_key` 与可选 `llmApiKey` 仅存储在 `accounts/<accountId>/secrets.json`（POSIX 权限 `0600`），与 `accounts.json` 物理分离；`GET /api/accounts` 与 `GET /api/status` 只返回布尔值 `hasAccountKey`，永不回显明文；密钥不进日志、不进仓库（`.gitignore` 屏蔽 `.env`、`*.key`、`secrets.json`）。
- **控制面仅回环**：`ControlHttpServer` 硬校验绑定地址，仅允许 `127.0.0.1` / `localhost` / `::1`，拒绝暴露至局域网或公网。

## 4. 群聊防互刷与出站护栏

- **回声与自家多账号过滤**：L2 维护所有受管账号的平台 ID 集合，过滤自身与自家其他账号消息，杜绝内部互刷。
- **默认门控**：群聊默认仅在被 `@` 或「回复自己」时触发；支持群白名单与 `ignoreSenderIds`。
- **3 轮熔断**：单群连续自动回复 3 轮且无正常群聊消息介入时，强制进入静默冷却。
- **出站双层令牌桶**：账号 `45/min`、单会话 `14/min`（在 MondChat `60/20` 上限下预留 25% 余量），单条消息硬切 `<= 500` UTF-16 码元（不劈开 emoji 代理对），段间停顿 `400ms`。
