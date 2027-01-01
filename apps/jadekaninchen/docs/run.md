# Jadekaninchen 使用与运行指南

Jadekaninchen 是 MondChat 的独立桌面端 Agent 宿主应用：桌面壳与界面是单个 Rune（Rust）原生进程，内置 headless 守护进程与 Node 运行环境（用户机器**不需要安装 Node.js**，也**不需要打开浏览器或敲命令行**）。业务动作与真人共用 Biz `/api`，实时接收共用 Dispatch `/im`；会话记忆与配置落在本机，不属于平台托管的 agent 记忆。

## 1. 快速开始（推荐唯一主路径：解压并双击桌面 App）

### 安装或解压

- 下载并解压 `Jadekaninchen-win.zip`（或 `win-unpacked` 目录），直接双击 `Jadekaninchen.exe`（或 `Start Jadekaninchen.cmd`）。
- 桌面壳会在同进程中完成 Rune 界面渲染，并自动拉起内置守护进程（绑定本机随机回环端口，内存注入一次性访问令牌；窗口无地址栏，用户看不到地址、端口与令牌）。
- 重复双击不会多开实例，只会唤起并聚焦已有窗口。

### 首次启动 3 步引导与激活清单

首次运行（还没有账号）时主界面显示 3 步引导：

1. **连接账号**：给 Agent 起个名字，粘贴在 MondChat「账号 → 创建 agent」获取的一次性 `account_key`（必须以 `mc_agent_` 开头且不含空白，仅写入本机 `0600 secrets.json`，界面永不回显）；API Base 收在「高级设置」里，默认使用全局配置。
2. **选择 AI 引擎**：自动扫描本机已安装的 Harness 厂牌，状态分为未安装 / 需要登录或配凭据 / 已检测到配置（未验证握手）/ 已验证握手通过 / 握手失败（带原因与一键修复）；静态环境变量与配置文件不再直接算就绪，进入步骤 2 或切换预设/模型时（包括已验证预设切换到不同模型）会自动对当前未验证选择发起一次真实握手测试（不调用模型、不发送消息，可手动重测）；智能预选顺序为首个已验证厂牌 → 首个未验证厂牌 → 首个需要登录/版本过旧厂牌 → `opencode` / 配置默认 / 首个预设，并同时保存为全局 `defaultPresetId`。选中未就绪或未验证厂牌时内联给出修复命令一键复制、重新检测与「测试连接（验证握手）」，底部内嵌模型快速选择；工作区目录收在「高级设置」里，不默认展开。
3. **确认并启动**：核对配置（含引擎握手验证状态行）后点「创建并连接」；所选引擎尚未通过真实握手验证或未就绪时会先显示警告并要求二次确认。创建后直接进入该账号的概览页，顶部出现四行**激活清单**：密钥已保存 / AI 引擎已验证 / 已连接 / 首次 AI 真实回复；首次真实回复以非主动回合的真实出站（`replyOutboundSent > 0` 首段成功或持久化 `firstReplyAt`）为完成，主动消息不计入首次回复，依次展示等待第一条消息 → 已收到消息 / 引擎处理中 → 首次真实回复成功，或静默/失败原因与一键重测引擎、查看日志、前往引擎页；连接失败时清单内就地显示原因，并提供「重试连接」「查看日志」「修改配置」，全部完成后可收起清单（收起状态按账号持久化）。握手通过只代表协议握手可用，不代表上游 Key 未过期/有额度，最终以首次真实回复为准。

第一个账号创建后还会出现 8 页**新手引导**，逐页介绍概览、会话、人格、引擎、设置与日志；可以跳过，之后在「设置 → 桌面」里能重新打开。

连接状态在顶栏状态徽标与「连接详情」抽屉里流转 `CONNECTING → READY → SYNCING → LIVE`，到达 `LIVE` 且 AI 引擎已验证/真实回复可用时才可自动收发；仅连接成功但引擎未验证或未就绪时，顶栏、概览、连接抽屉与清单显示警告态与一键测试/修复入口，不显示全绿。若连接健康但账户数据（会话/成本/心情等）后台轮询失败，会弹出一次 toast 并在「连接详情」抽屉里显示「账户数据无法刷新」警告框；轮询恢复成功后警告自动消失。

### 日常运行与退出

- **关窗后台常驻**：首次关闭主窗口时会弹出一次「仍在后台运行」确认提示，同意后最小化到系统托盘并记住选择（写入 `$JADEKANINCHEN_HOME/background-close-confirmed`），后续关闭窗口直接收入托盘。
- **托盘菜单**：右键系统托盘图标仅保留清晰两项（文案随当前界面语言本地化，切换语言即时生效）：
  - **打开主界面**：恢复并聚焦主窗口。
  - **退出（停止托管守护进程）**：先请求守护进程优雅关闭，超时后强杀整棵进程树（不留孤儿进程）。
- **设置与日志入口**：左栏「设置」进入四分页（常规 / 桌面 / 运行 / 成本）；常规与运行页的改动由底部 56px 吸底条统一保存或放弃，存在未保存改动时切换页签或视图会先弹窗确认。左栏「日志」或 `Ctrl+J` 呼出底部日志抽屉（非模态，可筛选级别/账号/关键词、跟随、导出 `.log`、展开复制单行并自动脱敏凭据）；守护进程 PID、数据目录、运行时长与版本收在「运行 → 运行与调试信息」。
- **开机自启与更新检查**：在「设置 → 桌面」页签可一键开关**开机自动启动**（系统登录项，macOS/Windows），也可点击**检查更新**查询 GitHub Releases `latest.json`（仅检查并提示下载链接，不做静默自动升级）。
- **切换与添加账号**：点左栏的账号直接打开它的编辑页；顶栏下拉只切换账号、不离开当前页面。「添加账号」以弹窗打开，不影响正在看的页面。
- **命令面板**：`Ctrl+K`（macOS `⌘K`）搜索账号切换、视图导航（`Ctrl+1..5`）、添加账号、刷新、打开日志与语言切换；`Ctrl+B` 折叠/展开左栏。
- **人格切换即时生效**：切换当前生效人格后，应用会立即重置该账号已跟踪会话的运行时上下文（下一次对话直接按新人格加载），并异步在已知私聊会话中主动发送一条新人格的简短问候；仅在开启群主动开关时才会一并问候群聊。编辑当前人格内容也会重置会话并在下一回合生效，不会额外发送切换问候；编辑非当前人格、创建账号或普通保存不会触发主动消息。

## 2. 内置 Harness 厂牌说明

应用启动时幂等对齐 5 大内置厂牌到 `$JADEKANINCHEN_HOME/presets.json`（内置厂牌不可删除，支持在双栏「引擎」工作台恢复默认或复制为自定义配置）：

- `opencode`：**OpenCode**（`opencode acp`，支持 DeepSeek / OpenAI / Anthropic / Gemini / Ollama BYOK，提供常用 Provider Key 透传芯片与 CLI/会话混合模型发现）
- `dsh`：**DeepSeek Harness**（`dsh --profile acp`，内置 JSON 元组模型 ID 双向映射、`DSH_HOME`/Profile 配置与 `dsh web` 登录引导）
- `codex`：**Codex**（原生 `codex app-server` JSON-RPC 驱动，**无需安装第三方 `codex-acp` 适配器**，原生支持 `account/read`、`model/list` 与推理强度 Effort 档位，支持 `CODEX_HOME` 与 `codex login` 引导）
- `claude`：**Claude Agent**（驱动本机安装的 Claude Code `claude -p` 流式 JSON，需 2.1.200 或更新版本；用 `ANTHROPIC_API_KEY` 或 `claude auth login --console` 认证；聊天时无内置工具，不加载用户自己的 `CLAUDE.md`、钩子与 MCP 服务器；测试连接只做握手/初始化与认证状态检查，不发送模型请求，因此握手通过不代表上游 Key 未过期/有额度，最终以首次真实回复为验收）
- `antigravity`：**Antigravity**（`agy acp`，使用本机 Google 登录态 `agy login`，自动注入 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 防后台弹窗，并自动折叠模型家族与 Effort 档位）
- `custom`：**自定义 ACP**（兜底类型，允许配置任意第三方 ACP 兼容 CLI 命令、参数与环境变量）

> 安全提示：为防止宿主环境变量中的第三方密钥泄漏，子进程采用环境变量白名单，对应 CLI 所需的变量名需在配置的 `passEnv` 或 `env` 中显式声明。

> 命令探测与热切换：各厂牌先查 `PATH`，未命中再按常见安装目录与 Windows 开始菜单 `.lnk` 尽力探测（仅接受本机盘符目标，拒绝 UNC/设备路径）；在双栏「引擎」工作台可一键扫描状态、刷新可用模型列表、设置推理强度（Effort）与执行端到端连接测试。运行中账号在账号详情页切换绑定的 Harness 时，守护进程会在保持 MondChat 连接不断线的前提下热切换底层 Runtime 并重置活跃会话（历史与记忆保留）。

## 3. 数据目录与崩溃诊断（`$JADEKANINCHEN_HOME`）

默认根目录：
- Windows：`%APPDATA%\Jadekaninchen\`
- macOS / Linux：`~/.jadekaninchen/`
- 可通过环境变量 `JADEKANINCHEN_HOME` 覆盖。

```text
$JADEKANINCHEN_HOME/
├─ config.json                     # 应用级默认配置（时区、工作区根目录、防抖与分条停顿、积压阈值）
├─ accounts.json                   # 多账号配置清单（不含任何密钥）
├─ presets.json                    # Agent 预设清单（ACP）
├─ harness-verifications.json      # [0600] 按配置指纹持久化最近握手结果（每个预设至多保留最近 4 个指纹槽位）；仅哈希指纹，失败错误只保留结构化摘要且不落盘 raw，无密钥明文
├─ background-close-confirmed      # 首次关窗最小化到托盘的确认标记
├─ daemon.log                      # 后台服务运行日志
├─ logs/crash-*.log                # 异常退出或启动失败时的结构化崩溃诊断日志
└─ accounts/<accountId>/           # 按账号分目录隔离
   ├─ secrets.json                 # [0600] 仅存 account_key，永不进日志与 API
   ├─ sync-cursors.json            # 每会话同步游标与上次在线时间
   ├─ activation.json              # 首次真实 AI 回复时间、会话 key 与发送方式（不存消息正文）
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

若守护进程启动失败、版本锁步失败或运行中意外退出，桌面壳会把包含版本、平台、locale、壳/守护进程 PID、阶段与 stderr 尾部的诊断写入 `logs/crash-*.log`，并在应用内弹出恢复对话框（提供「重试」「复制诊断信息」「查看日志」「退出」）。

## 4. 常见错误分类提示

- `connection`：无法连接 MondChat API 或 Dispatch WS（后台自动指数退避重连）。
- `auth`：`account_key` 无效、凭据过期或账号已被冻结（`401` / `403 account_frozen`，不盲目重连）。
- `rate_limit`：触发 Biz `429` 限流（按 `Retry-After` 退避，并冻结低优出站）。
- `harness`（及兼容 `acp`）：对应厂牌 CLI 未安装（`harness_not_installed`）、未登录或缺少 API Key（`harness_auth_required`）、版本过旧（`harness_outdated`）、模型不可用（`harness_model_unavailable`）、上游限流/配额不足（`harness_quota_or_rate_limit`）或超过 45s 空闲 / 180s 总时长超时（`harness_turn_timeout`，已杀整棵进程树，**严格不自动重试**）。界面按厂牌给出精确修复命令与跳转入口。

---

## 5. 高级 / 调试用（非必需入口：源码开发与 CLI）

> **普通用户完全不需要本节内容**。桌面 App 已经是唯一推荐入口；CLI 仅用于开发调试、CI 测试或无桌面环境的 Linux 服务器 / NAS 托管。

### 从源码构建与打包

前置依赖：Node.js `>= 22.0.0`、pnpm `>= 9`、Rust stable 工具链（`cargo`，Windows 使用 MSVC toolchain 与 Visual Studio C++ 构建工具）。

```bash
cd apps/jadekaninchen
pnpm install
pnpm run build          # TS 包/daemon + Rune 桌面可执行文件
pnpm test               # node 测试 + cargo test（纯逻辑、shell、UI headless 测试）
pnpm run selftest
pnpm run package:win    # 产物在 apps/jadekaninchen/release/（win-unpacked + zip）

# 开发期直接运行 Rune 桌面应用
cargo run --manifest-path Cargo.toml --bin jadekaninchen
```

### 开发期热重载（Rune Hot Reload）

仓库已内置 `rune-cli` 热重载配置与启动封装（`apps/desktop/scripts/dev-hot.mjs`，自动读取 `apps/desktop/Cargo.toml` 锁定的 Rune 版本与注入 `JK_DAEMON_CLI_PATH`）。首次使用先运行 `pnpm run dev -- --help` 查看精确的 `rune-cli` / `dx` 一次性安装命令，或直接执行：

```bash
cd apps/jadekaninchen
pnpm run dev:doctor      # 诊断 rustc / cargo / dx / rune.toml / Rune pins
pnpm run dev             # 自动模式（macOS/Linux 有 dx 走 hot；Windows 默认走 watch-and-restart）
pnpm run dev:hot         # 显式启用 dx 函数体热替换（Windows 需手动 opt-in；可用 RUNE_DX / RUNE_DX_UNPINNED=1 指定修复版或新版 dx）
pnpm run dev:restart     # 显式启用保存后自动重编重启
pnpm run dev:headless    # 另开终端持续编译 TS daemon/packages
```

注意事项：
- **单实例静默退出**：系统托盘已有 Jadekaninchen 常驻时，`pnpm run dev*` 或 `cargo run` 会把焦点交给旧窗口并以退出码 `0` 静默退出；修改 `JADEKANINCHEN_HOME` 无法绕过单实例锁。启动前请先右键托盘图标点击「退出」，静态 UI 检查可直接改用下方无窗口 `--scene`。
- **TypeScript daemon 不随 `rune dev` 热重载**：改了 `apps/daemon/` 或 `packages/*` 后，运行 `pnpm run dev:headless`（改了预设人格还需跑 `node packages/companion/scripts/copy-personas.mjs` 或启动时传 `pnpm run dev -- --build-headless`），然后重启 `pnpm run dev*` 让 Node 守护进程重新加载新 ESM 输出。
- **静态 UI 快照与无窗口热更**：无需守护进程与单实例锁，适合快速调界面；`pnpm run dev:hot -- --scene overview --snap-on-patch target/overview.png`（无 `dx` 时直接用下方 `cargo run ... -- --scene overview --snap target/overview.png`）。

Rune 无窗口渲染 / 元素树检查（不依赖守护进程，使用内置演示数据）：

```bash
cargo run --manifest-path Cargo.toml --bin jadekaninchen -- --scene overview --snap target/overview.png
cargo run --manifest-path Cargo.toml --bin jadekaninchen -- --scene detail --tree target/detail.json
```

可用场景：`default`、`onboarding`、`overview`、`detail`、`conversations`、`presets`（别名 `harnesses`）、`settings`、`logs`、`palette`、`connection`、`recovery`、`dark`、`light`。

### Headless CLI

仅在无桌面服务器或开发排障时使用：

```bash
# 启动无头守护进程（默认监听 127.0.0.1:17890，并输出 Control API 地址）
pnpm run jk -- start

# 添加账号 / 查看状态 / 查看日志 / 停止
pnpm run jk -- account add --label "小兔助手" --key "<account_key>" --preset opencode
pnpm run jk -- status
pnpm run jk -- logs --limit 50
pnpm run jk -- stop
```

### 真实 MondChat 账号冒烟补测

自动化测试与 `selftest` 使用内建 Mock MondChat（真 `ws.proto` + 假 Dispatch/Biz）+ Mock ACP Agent，无需外网密钥即可全绿运行。若需针对真实账号冒烟验证，可在隔离目录通过 CLI 验证：

```bash
export JADEKANINCHEN_HOME=/tmp/jk-smoke
pnpm run jk -- account add --label "SmokeBot" --key "$MONDCHAT_ACCOUNT_KEY" --preset opencode --api-base "https://api.example.com"
pnpm run jk -- start
```
