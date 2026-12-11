# Jadekaninchen 运行与配置指南

Jadekaninchen 是脱离 DSH 与 OneBot 12 跳板的 MondChat 独立常驻 Agent 宿主。采用四层解耦架构（L1 Transport / L2 Orchestration / L3 Companion / L4 Runtime），以 Headless 守护进程为核心，提供 `127.0.0.1` 本机控制面 API、极简 Web 面板与 `jk` CLI。

## 1. 环境要求与安装

- Node.js `>= 22.0.0`
- pnpm `>= 9`（或 `npx pnpm@9`）

```bash
cd apps/jadekaninchen
pnpm install
pnpm test
pnpm run selftest
```

## 2. 快速启动

### 方式 A：CLI + 本机 Web 面板（推荐）

```bash
# 1. 启动守护进程（默认监听 http://127.0.0.1:17890）
node apps/daemon/dist/cli.js start
# 或 pnpm run jk -- start
```

打开 `jk start` 终端打印的带令牌链接（`http://127.0.0.1:17890/?token=...`，面板会自动存入 `sessionStorage` 并从地址栏移除），或访问 `http://127.0.0.1:17890` 后粘贴 `$JADEKANINCHEN_HOME/daemon.pid` 中的 `token` 解锁控制面。首次启动会展示 3 步引导：
1. 填入 MondChat 归属者建号时获取的一次性 `account_key`（只写不回显，落盘到账号隔离目录的 `secrets.json`）。
2. 选择 Agent 预设（内置 `opencode-acp`、`gemini-acp`、`direct-llm`）。注意：为防止宿主环境变量中的第三方 API Key 意外泄漏，ACP 子进程采用环境变量白名单，对应 CLI 所需的 API Key 请显式写入该预设的 `env` 字段。
3. 点击「创建并启动」，观察状态流转 `CONNECTING → READY → SYNCING → LIVE`。

### 方式 B：纯 CLI 配置与管理

```bash
# 添加账号（account_key 写入隔离目录 0600 secrets.json）
pnpm run jk -- account add --label "小兔助手" --key "<account_key>" --preset opencode-acp

# 添加自定义 ACP 预设
pnpm run jk -- preset add --id my-acp --name "Custom ACP" --type acp --command opencode --args "acp"

# 查看状态、日志、停止守护进程
pnpm run jk -- status
pnpm run jk -- logs --limit 50
pnpm run jk -- stop
```

## 3. 内置预设示例

预设示例位于 `apps/jadekaninchen/presets/`，守护进程首次初始化时会自动写入 `$JADEKANINCHEN_HOME/presets.json`：

- `opencode-acp`：`opencode acp`（开源原生 ACP，支持 DeepSeek / OpenAI / Anthropic / Gemini / Ollama BYOK）
- `gemini-acp`：`gemini --experimental-acp`（官方第一方 ACP；请配置 `GEMINI_API_KEY`，勿使用消费者 OAuth）
- `direct-llm`：轻量 OpenAI 兼容 HTTP 直连（支持无 ACP 场景，并供 Phase 1 后台能力复用）

## 4. 数据目录布局（`$JADEKANINCHEN_HOME`）

默认根目录：
- Windows：`%APPDATA%\Jadekaninchen\`
- macOS / Linux：`~/.jadekaninchen/`
- 可通过环境变量 `JADEKANINCHEN_HOME` 覆盖。

```text
$JADEKANINCHEN_HOME/
├─ config.json                     # 全局默认配置（端口、时区、防抖与分条停顿、积压阈值）
├─ accounts.json                   # 多账号配置清单（不含任何密钥）
├─ presets.json                    # Agent 预设清单（ACP / Direct-LLM）
├─ daemon.pid                      # [0600] 运行时 PID、控制面端口与 256-bit 访问令牌
├─ daemon.log                      # 守护进程日志
└─ accounts/<accountId>/           # 按账号分目录隔离
   ├─ secrets.json                 # [0600] 仅存 account_key 与可选 llmApiKey，永不进日志与 API
   ├─ sync-cursors.json            # L1 每会话同步游标与 __meta.lastOnlineAt
   ├─ mood.json                    # Phase 1 心情标量、toneTag、reason 与最近 20 条历史
   ├─ proactive-state.json         # Phase 1 主动话题配额、unansweredStreak、silentStreak 与提醒
   ├─ cost-usage.json              # Phase 1 CostGuard 按本地日期统计的后台 LLM 调用与费用
   ├─ personas/<personaId>.md      # Phase 1 人格卡 Markdown（与心情解耦）
   ├─ memory/
   │  ├─ index.sqlite              # Phase 1 SQLite FTS5 派生可重建索引
   │  ├─ self/MEMORY.md            # 账号公开自我设定（人工维护、跨会话只读）
   │  ├─ raw/<convKey>.jsonl       # 原话只追加日志（自动按 30 天保留清理，保留最近 12 条）
   │  └─ conversations/<convKey>/  # 单会话 summary.md / MEMORY.md / archive.md / topics/*.md
   └─ workspaces/<convKey>/        # ACP 独立工作目录 cwd，仅含该会话的 AGENTS.md（上下文隔离；OS 级强隔离请配合专用系统用户/容器）
```

## 5. 常见错误提示说明

控制面与 Web 面板会对错误进行分类人话化提示：
- `connection`：无法连接 MondChat API 或 Dispatch WS（守护进程自动指数退避重连）。
- `auth`：`account_key` 无效、凭据过期或账号已被冻结（`401` / `403 account_frozen`，不盲目重连）。
- `rate_limit`：触发 Biz `429` 限流（按 `Retry-After` 退避，并冻结低优出站）。
- `acp`：ACP 进程找不到可执行文件、异常退出或超过 45s 空闲 / 180s 总时长（已杀整棵进程树，**严格不自动重试**）。

## 6. 真实 MondChat 账号冒烟补测

自动化测试与 `selftest` 使用内建 Mock MondChat（真 `ws.proto` + 假 Dispatch/Biz）+ Mock ACP Agent，无需外网密钥即可全绿运行。若需使用真实账号冒烟验证：

```bash
export JADEKANINCHEN_HOME=/tmp/jk-smoke
pnpm run jk -- account add --label "SmokeBot" --key "$MONDCHAT_ACCOUNT_KEY" --preset opencode-acp --api-base "https://api.mondchat.com"
pnpm run jk -- start
```

用归属者客户端向该 Agent 发一条私聊，确认日志出现 `LIVE`、对端看到输入态并收到回复，同时检查 `$JADEKANINCHEN_HOME/accounts/*/sync-cursors.json` 游标已推进。
