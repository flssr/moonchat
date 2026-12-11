# Phase 2 桌面轻壳说明（`apps/desktop`）

`apps/desktop` 是可选的 Electron 薄壳，严格遵循 **「只消费本机 `127.0.0.1` 控制面 API」** 原则：

- **Electron 依赖完全隔离**：`electron` 仅声明在 `apps/desktop/package.json`，Headless 守护进程（`apps/daemon`）与所有核心包（`packages/*`）零 Electron 依赖，可在无桌面环境的服务器 / NAS / Docker 中独立运行。
- **不碰密钥与底层数据**：渲染进程禁用 `nodeIntegration`、启用 `contextIsolation` 与 `sandbox`，仅通过 `preload.cts`（独立编译为 CommonJS `dist/preload.cjs` 以兼容 `sandbox: true`）转发请求到 `127.0.0.1` 控制面 HTTP API（`DesktopControlClient` 拒绝任何非回环地址，并自动从 `0600 daemon.pid` 读取 `X-JK-Token`）。
- **独立 Node 模式拉起守护进程**：主进程拉起同级 `apps/daemon` 时强制设置 `ELECTRON_RUN_AS_NODE=1`，避免误拉起第二个 Electron GUI 实例；若启动失败则弹出错误提示框并干净退出。
- **系统托盘常驻**：关闭窗口时最小化至托盘，保持 7×24 守护进程在线；托盘菜单区分「仅关闭窗口」与「退出并停止托管守护进程」。
- **界面能力**：
  1. 账号与 `account_key` 只写录入、预设切换、启停控制与分类人话报错。
  2. 会话 `MEMORY.md` / `summary.md` 在线编辑与即时 FTS5 检索验证。
  3. 心情分可视化仪表、手动调节与 `CostGuard` 今日预算查看。
  4. Agent 预设浏览与实时日志尾部。

## 启动方式

```bash
cd apps/jadekaninchen
pnpm install
pnpm run build

# 启动桌面壳（若本机 127.0.0.1:17890 尚未运行守护进程，会自动拉起 apps/daemon）
cd apps/desktop
pnpm start
```

也可单独先启动 Headless 守护进程，再打开桌面壳自动附着：

```bash
pnpm run jk -- start
pnpm --filter @jadekaninchen/desktop start
```
