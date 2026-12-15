# Jadekaninchen 使用与运行指南

Jadekaninchen 是 MondChat 的独立桌面端 Agent 宿主应用，内置完整运行环境（用户机器**不需要安装 Node.js**，也**不需要打开浏览器或敲命令行**）。

## 1. 快速开始（推荐唯一主路径：安装并双击桌面 App）

### 安装或解压

- **方式一（安装版）**：运行 Windows 安装包 `Jadekaninchen Setup <version>.exe`，按向导完成安装后，从桌面快捷方式或开始菜单打开 **Jadekaninchen**。
- **方式二（免安装绿色版）**：解压 `win-unpacked` 目录，直接双击 `Jadekaninchen.exe`（或 `Start Jadekaninchen.cmd`）。

### 首次启动 3 步引导与激活清单

双击应用后，桌面端会自动拉起内置后台服务（绑定本机随机回环端口，主进程自动注入访问令牌，窗口无地址栏，用户看不到地址、端口与令牌）并直接呈现主界面（若重复双击会聚焦已有窗口，不会多开实例）。首次运行（还没有账号）时主栏显示 720px 的 3 步引导：

1. **连接账号**：给 Agent 起个名字，粘贴在 MondChat「账号 → 创建 agent」获取的一次性 `account_key`（仅写入本机 `0600 secrets.json`，界面永不回显）；API Base 收在「高级设置」里，默认使用全局配置。
2. **运行方式**：默认 **ACP（外部 CLI Agent）**，可切换 **Direct-LLM（内置轻量直连）** 并在本步填入模型 API Key；工作区目录与预设收在「高级设置」里，不默认展开。
3. **确认并启动**：核对配置后点「创建并连接」。创建后不再有后续步骤，直接进入该账号的概览页，顶部出现三行**激活清单**：密钥已保存 / 已连接 / 等待第一条消息。每行可展开查看详情；连接失败时清单内就地显示原因，并提供「重试连接」「查看日志」「修改配置」，全部完成后可收起清单。

连接状态仍会在顶栏状态徽标与「连接详情」抽屉里流转 `CONNECTING → READY → SYNCING → LIVE`，到达 `LIVE` 后即可在 MondChat 自动收发消息。

### 日常运行与退出

- **关窗后台常驻**：首次关闭主窗口时会弹出一次「仍在后台运行」确认提示，同意后最小化到系统托盘并记住选择（写入 `$JADEKANINCHEN_HOME/background-close-confirmed`），后续关闭窗口直接收入托盘。
- **托盘菜单**：右键系统托盘图标仅保留清晰两项：
  - **打开主界面**：恢复并聚焦主窗口。
  - **退出（停止托管守护进程）**：优雅停止所有账号连接与后台服务，并彻底清理整棵进程树（不留孤儿进程）。
- **设置与日志入口**：左栏「设置」进入四分页（常规 / 桌面 / 运行 / 成本）；常规与运行页的改动由底部 56px 吸底条统一保存或放弃，存在未保存改动时切换页签或视图会先内联确认。左栏「日志」或 `Ctrl+J` 呼出底部日志抽屉；守护进程 PID、数据目录、运行时长与版本收在「运行 → 运行与调试信息」折叠区。
- **开机自启与更新检查**：在「设置 → 桌面」页签可一键开关**开机自动启动**，也可点击**检查更新**查询 GitHub Releases `latest.json`（仅检查并提示下载链接，不做静默自动升级）。
- **人格切换即时生效**：切换当前生效人格后，应用会立即重置该账号已跟踪会话的运行时上下文（下一次对话直接按新人格加载），并异步在已知私聊会话中主动发送一条新人格的简短问候；仅在开启群主动开关时才会一并问候群聊。编辑当前人格内容也会重置会话并在下一回合生效，不会额外发送切换问候；编辑非当前人格、创建账号或普通保存不会触发主动消息。

## 2. 内置预设说明

应用首次初始化会自动写入内置预设到 `$JADEKANINCHEN_HOME/presets.json`：

- `opencode-acp`：`opencode acp`（开源原生 ACP，支持 DeepSeek / OpenAI / Anthropic / Gemini / Ollama BYOK）
- `gemini-acp`：`gemini --experimental-acp`（官方第一方 ACP；请配置 `GEMINI_API_KEY`，勿使用消费者 OAuth）
- `direct-llm`：轻量 OpenAI 兼容 HTTP 直连（无需外部 CLI，并供记忆压缩等后台能力复用）

> 安全提示：为防止宿主环境变量中的第三方密钥泄漏，ACP 子进程采用环境变量白名单，对应 CLI 所需的变量名需在预设的 `passEnv` 或 `env` 中显式声明。

ACP 预设可在预设编辑器填写可选的「ACP 模型」：留空时使用 Agent 自身默认模型；填写模型 ID 后，Jadekaninchen 会在 `session/new` 之后通过 ACP `session/set_config_option`（`configId: "model"`）选择该模型，若 Agent 返回可选模型列表但不包含该模型、拒绝选择或不支持该方法，会给出明确错误。

## 3. 数据目录与崩溃诊断（`$JADEKANINCHEN_HOME`）

默认根目录：
- Windows：`%APPDATA%\Jadekaninchen\`
- macOS / Linux：`~/.jadekaninchen/`
- 可通过环境变量 `JADEKANINCHEN_HOME` 覆盖。

```text
$JADEKANINCHEN_HOME/
├─ config.json                     # 应用级默认配置（时区、工作区根目录、防抖与分条停顿、积压阈值）
├─ accounts.json                   # 多账号配置清单（不含任何密钥）
├─ presets.json                    # Agent 预设清单（ACP / Direct-LLM）
├─ background-close-confirmed      # 首次关窗最小化到托盘的确认标记
├─ daemon.log                      # 后台服务运行日志
├─ logs/crash-*.log                # 异常退出或启动失败时的结构化崩溃诊断日志
└─ accounts/<accountId>/           # 按账号分目录隔离
   ├─ secrets.json                 # [0600] 仅存 account_key 与可选 llmApiKey，永不进日志与 API
   ├─ sync-cursors.json            # 每会话同步游标与上次在线时间
   ├─ mood.json                    # 心情分值、语气标签与最近 20 条历史
   ├─ proactive-state.json         # 主动话题配额与提醒状态
   ├─ cost-usage.json              # CostGuard 按日统计的后台 LLM 调用与费用
   ├─ personas/<personaId>.md      # 人格卡 Markdown
   ├─ memory/
   │  ├─ index.sqlite              # SQLite FTS5 派生可重建索引
   │  ├─ self/MEMORY.md            # 账号公开自我设定
   │  ├─ raw/<convKey>.jsonl       # 原话只追加日志（30 天保留清理）
   │  └─ conversations/<convKey>/  # 单会话 summary.md / MEMORY.md / archive.md / topics/*.md
   └─ workspaces/<convKey>/        # 默认 ACP 独立工作目录 cwd（如设置了 workspaceRoot 则位于其下）
```

若后台服务启动失败或运行中意外退出，应用会弹出错误恢复窗（提供「重试」「复制诊断信息」「查看日志」「退出」），同时把包含版本、Electron/Node 版本、平台、locale、PID 与阶段信息的诊断日志写入 `logs/crash-*.log`。

## 4. 常见错误分类提示

- `connection`：无法连接 MondChat API 或 Dispatch WS（后台自动指数退避重连）。
- `auth`：`account_key` 无效、凭据过期或账号已被冻结（`401` / `403 account_frozen`，不盲目重连）。
- `rate_limit`：触发 Biz `429` 限流（按 `Retry-After` 退避，并冻结低优出站）。
- `acp`：ACP 进程找不到可执行文件、异常退出或超过 45s 空闲 / 180s 总时长（已杀整棵进程树，**严格不自动重试**）。

---

## 5. 高级 / 调试用（非必需入口：源码开发、CLI 与内部 Web 面板）

> **普通用户完全不需要本节内容**。桌面 App 已经是唯一推荐入口；CLI 与浏览器 Web 面板仅用于开发调试、CI 测试或无桌面环境的 Linux 服务器 / NAS 托管。

### 从源码构建与打包

前置依赖：Node.js `>= 22.0.0`、pnpm `>= 9`。

```bash
cd apps/jadekaninchen
pnpm install
pnpm run build
pnpm test
pnpm run selftest

# 打包 Windows NSIS 安装包与 win-unpacked 绿色目录（产物在 apps/jadekaninchen/release/）
pnpm run package:win
```

### Headless CLI 与内部 Web 调试面板

仅在无桌面服务器或开发排障时使用：

```bash
# 启动无头守护进程（默认监听 127.0.0.1:17890，并在终端输出带令牌的内部调试链接）
pnpm run jk -- start

# 添加账号 / 查看状态 / 查看日志 / 停止
pnpm run jk -- account add --label "小兔助手" --key "<account_key>" --preset opencode-acp
pnpm run jk -- status
pnpm run jk -- logs --limit 50
pnpm run jk -- stop
```

### 真实 MondChat 账号冒烟补测

自动化测试与 `selftest` 使用内建 Mock MondChat（真 `ws.proto` + 假 Dispatch/Biz）+ Mock ACP Agent，无需外网密钥即可全绿运行。若需针对真实账号冒烟验证，可使用桌面 App 新建测试账号，或在隔离目录通过 CLI 验证：

```bash
export JADEKANINCHEN_HOME=/tmp/jk-smoke
pnpm run jk -- account add --label "SmokeBot" --key "$MONDCHAT_ACCOUNT_KEY" --preset opencode-acp --api-base "https://api.mondchat.com"
pnpm run jk -- start
```
