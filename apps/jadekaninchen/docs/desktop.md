# Jadekaninchen 桌面应用说明（`apps/desktop`）

**桌面 App 是面向用户的唯一正式入口**。用户双击 `win-unpacked\Jadekaninchen.exe` 即可直接进入界面并完成引导，无需安装 Node.js、无需命令行、无需打开浏览器、无需接触端口或令牌。

桌面壳与界面已改写为单个 Rust 原生进程（Rune 框架，pin `anomalyco/rune` rev `c43facd477adbae0c5ea95717e046e9df0780620`），不再使用 Electron、Chromium、React 或 Vite。界面的视觉与交互范式参考 Headless UI（headlessui.com）：浅灰页面底、白色卡片、细灰描边、圆角、极轻阴影、靛蓝强调色、Inter 字体，并支持深色模式；所有控件具备 ARIA 角色、可聚焦与键盘操作语义。

## 核心架构与安全边界

- **单进程原生壳 + 托管守护进程**：
  - 桌面壳（`apps/desktop`，Rust crate `jadekaninchen-desktop`，lib `jadekaninchen_desktop`，bin `jadekaninchen`）使用 `rune::single_instance("com.mondchat.jadekaninchen")` 保证单实例；重复启动只唤起并聚焦已有窗口。
  - 启动后由后台任务用内置 `node.exe` 拉起打包的 headless daemon（`resources/daemon/dist/cli.js start --host 127.0.0.1 --port 0 --home <home>`），监听系统随机分配的 `127.0.0.1` 临时端口，并在内存中生成一次性 256-bit hex `X-JK-Token`，通过环境变量 `JK_CONTROL_TOKEN` 注入 daemon（`JK_OMIT_PID_TOKEN=1`，不落 `daemon.pid`、不进命令行参数、不打印、不写入诊断日志）。
  - 壳内 `ControlClient` 只允许回环地址、禁用重定向，且只对精确 `http://127.0.0.1:<port>` 的 `/api/*` 请求附加 `X-JK-Token`；界面与网络调用同进程，没有 renderer/JS 注入层，用户看不到端口与令牌。
  - 统一由 `cargo` 管理版本：壳版本（`Cargo.toml`）与内置 daemon 版本（root `package.json` / `packages/*`）严格锁步；启动健康检查不一致直接写崩溃诊断并拒绝运行。
- **生命周期与托盘**：
  - 首次点击窗口关闭按钮时弹出一次「仍在后台运行」确认（最小化到托盘 / 直接退出）；选择最小化会写入 `$JADEKANINCHEN_HOME/background-close-confirmed` 并隐藏窗口，之后关窗直接隐藏。
  - 系统托盘图标右键菜单仅保留清晰两项：**「打开主界面」** 与 **「退出（停止托管守护进程）」**（此为中文文案；菜单文字经 `trayOpen`/`trayQuit` 字典键按当前界面语言解析，运行中切换语言会即时重建菜单）；托盘图标与窗口标题由程序内生成。
  - 退出时先请求 `/api/shutdown` 等待 3 秒，再强杀整棵进程树（Windows `taskkill /PID <pid> /T /F`，POSIX 杀进程组），不留孤儿守护进程或 ACP 子进程。
  - 同一数据目录只允许一个守护进程，否则两个进程会各收一遍消息、各回一条：
    - 桌面壳持有守护进程的 stdin 管道（`JK_EXIT_ON_STDIN_CLOSE=1`），壳以任何方式退出（含崩溃）时管道关闭，守护进程随即停止。
    - 守护进程启动时按 `daemon.pid` 核验 PID、命令行与启动时间；遗留的桌面托管进程会被停止并替换，用 `jk start` 启动的进程则保留，新进程拒绝启动并提示先执行 `jk stop`。
  - 运行中守护进程意外退出或启动失败：在 `$JADEKANINCHEN_HOME/logs/crash-<timestamp>.log` 写入结构化诊断（`appVersion / platform / locale / shellPid / daemonPid / phase / detail / stderr tail`），界面弹出恢复对话框，提供**重试 / 复制诊断信息 / 查看日志 / 退出**。
- **桌面集成**：
  - 「设置 → 桌面」页签提供「开机自动启动」开关（Rune `login_item_status` / `set_login_item`，后台线程调用，不阻塞 UI 线程）与「检查更新」（读取 GitHub Releases `latest.json`，仅提示下载页链接，不做静默自动升级；外链仅允许 HTTPS 并经系统浏览器打开）。
  - 「设置 → 运行」页签展示守护进程 PID、数据目录、运行时长与版本；工作区目录选择使用 Rune 原生文件夹对话框。
- **Rune 依赖隔离**：Rust 壳的 `rune`、`serde`、`serde_json`、`ureq`、`time`、`getrandom` 依赖仅在 `apps/jadekaninchen/apps/desktop/Cargo.toml`（workspace `apps/jadekaninchen/Cargo.toml`）；`apps/daemon` 与 `packages/*` 保持零 Electron / 零 Rust 依赖。

## 目录形状

```text
apps/desktop/
├─ Cargo.toml                 # Rust crate（bin jadekaninchen）
├─ assets/locales/*.json      # zh/en/ja/de 四语言字典（离线内嵌）
├─ package.json               # 版本锁步与脚本入口（无 Electron 依赖）
├─ scripts/                   # 图标生成、资源暂存、Windows 打包
└─ src/
   ├─ main.rs / app.rs        # Rune App 生命周期、tray、关窗/退出钩子、快捷键
   ├─ state.rs / forms/       # 单份 State 与 TextEdit 表单模型
   ├─ model.rs                # Control API DTO
   ├─ i18n.rs / format.rs     # 字典与本地化格式化
   ├─ logic/                  # 纯状态机/校验/过滤逻辑与单元测试
   ├─ shell/                  # ControlClient、daemon launcher、诊断、更新、生命周期
   ├─ theme.rs / ui/          # Headless UI 风格主题令牌与可组合无障碍组件
   ├─ actions/                # 导航守卫、后台 API 动作与轮询
   ├─ views/                  # 壳布局、概览、引导、账号详情、会话记忆、双栏引擎工作台、设置、日志等
   └─ demo.rs                 # headless 场景演示数据
```

## 打包与分发

```bash
cd apps/jadekaninchen
pnpm install

# 构建 TS 包/daemon + Rust 桌面可执行文件
pnpm run build

# 打包 Windows 绿色目录与 zip（产物在 apps/jadekaninchen/release/）
pnpm run package:win

# 仅构建免安装 win-unpacked 目录
pnpm run package:dir
```

打包流程由 `apps/desktop/scripts/prepare-resources.mjs` 与 `apps/desktop/scripts/pack-win.mjs` 驱动：
1. 校验 workspace 各包版本号与根 `package.json`、`apps/desktop/Cargo.toml` 严格一致。
2. 从 `apps/desktop/assets/icon.ico` 提取 256×256 图像为 `apps/desktop/build/icon.png`。
3. 暂存 `resources/`：`daemon/dist`、`packages/*/dist` 与解引用后的运行期 `node_modules`、`proto/ws.proto`、`assets/icon.png`，内置 Node 运行时 `node/node.exe`（来自当前 `node.exe` 或 `JK_NODE_PATH`，要求 Node `>= 22.0.0` 并验证可执行），以及由 `generate-third-party-notices.mjs` 生成的 `THIRD-PARTY-NOTICES.txt`（含钉死的 Node.js MIT 原文、实时 `node_modules` `license` 与 `Cargo.lock` 依赖清单）。`pnpm run build` 会把 `packages/companion/personas/*.md` 复制到 `packages/companion/dist/personas/`，保证示例人格仍能按语言读取。
4. 调用 `cargo build --release --manifest-path apps/jadekaninchen/Cargo.toml`（尊重 `CARGO_TARGET_DIR`），把 `release/jadekaninchen.exe` 复制为 `release/win-unpacked/Jadekaninchen.exe`，附带 `resources/`、`THIRD-PARTY-NOTICES.txt` 与 `Start Jadekaninchen.cmd`；非 `--dir` 模式下强制调用系统 `tar.exe` 生成 `release/Jadekaninchen-win.zip`（缺失 `tar.exe` 时直接报错退出）。
5. [`release-jadekaninchen.yml`](../../../.github/workflows/release-jadekaninchen.yml) 进一步运行 `smoke-package.mjs`、`build-installer.mjs`（Inno Setup 6 安装器）与 `write-update-manifest.mjs`（生成 Schema v1 仅 semver 的 `latest.json` 与 `.sha256`）：`main` 改动 `apps/jadekaninchen/**` 或 `ws.proto` 时发布至 `jadekaninchen-canary` 预发布，推送 `jadekaninchen-v<X.Y.Z>` Tag 时创建不可变正式 Release 并同步更新 `jadekaninchen-latest` 固定指针。

## 开发调试与 headless 验证（非必需入口）

```bash
cd apps/jadekaninchen
pnpm run build
cargo run --manifest-path Cargo.toml --bin jadekaninchen
```

构建启用 Rune `tooling` 能力（调试与发布构建均可用），可离线渲染每个场景与检查元素树（不启动 daemon）：

```bash
cargo run --manifest-path Cargo.toml --bin jadekaninchen -- \
  --scene overview --snap target/overview.png
cargo run --manifest-path Cargo.toml --bin jadekaninchen -- \
  --scene overview --tree target/overview.json
```

可用场景：`default`、`onboarding`、`overview`、`detail`、`conversations`、`presets`（别名 `harnesses`）、`settings`、`logs`、`palette`、`connection`、`recovery`、`dark`、`light`。

如需临时附着到手工启动的固定端口调试守护进程（例如 `127.0.0.1:17890`），可设置 `JK_CONTROL_PORT=17890` 后启动桌面壳；日常使用无需设置此变量。环境变量 `JADEKANINCHEN_HOME` 可覆盖数据目录，`JK_UPDATE_FEED_URL` 可覆盖更新清单地址。
