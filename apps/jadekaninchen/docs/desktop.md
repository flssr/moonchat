# Jadekaninchen 桌面应用说明（`apps/desktop`）

**桌面 App 是面向用户的唯一正式入口**。用户双击安装包或 `win-unpacked\Jadekaninchen.exe` 即可直接进入界面并完成引导，无需安装 Node.js、无需命令行、无需打开浏览器、无需接触端口或令牌。

## 核心架构与安全边界

- **回环地址 + 主进程注入令牌（用户看不到端口与令牌）**：
  - 主进程使用 `ELECTRON_RUN_AS_NODE=1` 拉起打包内置的后台服务（`resources/daemon/dist/cli.js`），监听操作系统随机分配的 `127.0.0.1:0` 临时端口，并在主进程内存中生成一次性 256-bit `X-JK-Token`（通过环境变量注入后台服务，不落 `daemon.pid`、不进命令行参数、永不暴露给渲染进程）。
  - 健康检查与版本锁步通过后，主进程通过 `session.defaultSession.webRequest.onBeforeSendHeaders` 仅对精确匹配 `http://127.0.0.1:<port>`（严格按 host + port 校验）的请求注入 `X-JK-Token`，随后直接 `win.loadURL('http://127.0.0.1:<port>/')`。Electron 窗口无地址栏，用户看不到地址与端口；若后台服务异常重启并换用新端口，主进程先 `onBeforeSendHeaders(null)` 卸载旧监听再按新端口重装。
  - **导航护栏**：`will-navigate` 仅允许当前回环 origin，越界导航一律拦截；`setWindowOpenHandler` 一律拒绝应用内开新窗（显式 `https://` 外链交由系统浏览器打开）。
  - **最小化预加载桥**：渲染进程启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，CommonJS 预加载桥 `preload.cjs` 仅暴露启动元数据（版本号、开机自启）与原生对话框/更新检查，不转发 HTTP、不向 `window`/`sessionStorage`/`localStorage`/IPC 暴露令牌。
- **单实例锁**：启动时立即调用 `app.requestSingleInstanceLock()`；重复双击只唤醒并聚焦已有主窗口，绝不拉起第二个后台服务。
- **版本锁步**：桌面壳与内置后台服务共享同一根 `package.json` 版本号；启动健康检查时强校验 `daemon.version === shell.version`，不一致直接记录诊断日志并拒绝运行。
- **干净生命周期**：
  - 首次点击窗口关闭按钮时弹出一次「仍在后台运行」确认，同意后写入 `$JADEKANINCHEN_HOME/background-close-confirmed` 并最小化到托盘，之后关窗不再重复打扰。
  - 系统托盘菜单仅保留清晰两项：**「打开主界面」** 与 **「退出（停止托管守护进程）」**。
  - 退出时先发优雅关闭指令，超时或失败则强杀整棵进程树（Windows 使用 `taskkill /PID <pid> /T /F`，POSIX 使用进程组 `SIGKILL`），不留孤儿进程。
- **结构化崩溃诊断**：后台服务启动失败、版本锁步失败或运行中意外退出时，自动写入 `$JADEKANINCHEN_HOME/logs/crash-*.log`（含 `appVersion / electronVersion / nodeVersion / platform / locale / shellPid / daemonPid / phase`），并在恢复弹窗提供**重试 / 复制诊断信息 / 查看日志 / 退出**。
- **开机自启与轻量更新检查**：
  - 「设置 → 桌面」页签提供「开机自动启动」开关（调用 `app.setLoginItemSettings`）。
  - 「设置 → 桌面」页签提供「检查更新」按钮，读取 GitHub Releases 的 `latest.json`（与 MondChat 更新清单同构）；仅展示「已是最新 / 发现新版本（附下载页按钮）/ 检查失败」，不做静默自动升级。
  - 「设置 → 运行」页签的「运行与调试信息」折叠区展示本机守护进程 PID、数据目录、运行时长与版本。
- **Electron 依赖隔离**：`electron` 与 `electron-builder` 仅声明在 `apps/desktop/package.json`，`apps/daemon` 与 `packages/*` 保持零 Electron 依赖。

## 打包与分发

```bash
cd apps/jadekaninchen
pnpm install

# 构建并打包 Windows NSIS 安装包 + 免安装 win-unpacked 目录
pnpm run package:win

# 仅构建免安装 win-unpacked 目录
pnpm run package:dir
```

打包流程由 `apps/desktop/scripts/prepare-resources.mjs` 与 `apps/desktop/scripts/pack-win.mjs` 驱动：
1. 校验 workspace 各包版本号与根 `package.json` 严格一致。
2. 从 `integrations/jadekaninchen/icon.svg` 自动生成 `apps/desktop/build/icon.png`（256×256）与多分辨率 `apps/desktop/build/icon.ico`。
3. 将 `apps/web/dist`、`apps/daemon/dist`、`packages/*/dist`、解引用后的运行期 `node_modules` 与 `ws.proto` 一并装入 `resources/`，运行环境完全自包含。`pnpm run build` 会把 `packages/companion/personas/*.md` 复制到 `packages/companion/dist/personas/`，保证打包后的示例人格仍能按语言读取。
4. 调用 `electron-builder`（复用本地 `node_modules/electron/dist`）输出产物到 `apps/jadekaninchen/release/`（已加入 `.gitignore`，不进仓库）；若环境网络受限导致 `nsis` / `winCodeSign` 下载失败，脚本会自动回退产出可双击运行的 `release/win-unpacked/` 与 `Start Jadekaninchen.cmd`。

## 开发调试与高级用法（非必需入口）

开发期如需直接运行未打包桌面壳：

```bash
cd apps/jadekaninchen
pnpm run build
pnpm --filter @jadekaninchen/desktop start
```

如需临时附着到手工启动的固定端口调试守护进程（例如 `127.0.0.1:17890`），可设置 `JK_CONTROL_PORT=17890` 后启动桌面壳；日常使用无需设置此变量。
