# Jadekaninchen 桌面壳（Rust/Rune）

Rune 桌面壳（`apps/jadekaninchen/apps/desktop/src/**/*.rs`）按顶层模块划分层，`node .github/scripts/check-rust-layers.mjs` 静态强制层间方向；门禁机制、CI 位置与其余跨端护栏见 [测试与验证](../backend/testing.md)。客户端行为事实（托盘本地化、账户数据轮询错误状态）见本页后两节。

## 允许方向表

规则表冻结为 2026-12-22 实测生产图（经逐边架构论证收紧：`views→prefs` 已改经 `actions` 持久化，`demo` 从组合根降为受限层），每条边严格下降，表本身无环；`guardrails.test.mjs` 的冻结断言防止静默放宽：

| 层 | 允许依赖 |
| --- | --- |
| `model` / `i18n` / `theme` | 无（叶子层） |
| `format` | `i18n` |
| `shell` | `model` |
| `ui` | `theme` |
| `logic` | `model`、`format`、`i18n` |
| `prefs` | `shell` |
| `forms` | `model`、`logic`、`i18n` |
| `state` | `forms`、`model`、`prefs`、`shell`、`format`、`i18n` |
| `demo` | `forms`、`i18n`、`model`、`state` |
| `actions` | `state`、`forms`、`logic`、`model`、`prefs`、`shell`、`format`、`i18n` |
| `views` | `actions`、`state`、`ui`、`theme`、`logic`、`forms`、`model`、`format`、`i18n` |
| `lib` / `main` / `app` | 组合根，可依赖任意已分类层 |

`demo` 是 13 个 headless 场景的夹具数据，不是接线根：只有 `app.rs`（注册场景）与专用测试文件可以引用它，它自身只允许操作 `State` 与领域数据；给它组合根特权属于无谓放宽，已收回。

## 专用测试文件

按仓库惯例命名（`*_tests.rs`、`tests.rs`、`tests/` 目录）且确实经 `#[cfg(test)]` 挂载（`#[path]` 或同名 `mod` 声明，含 `tests/` 目录位置兜底）的文件，在所属层允许集之外额外允许 `demo`（场景夹具）与 `shell`（home 目录与 test-support 助手）。生产文件同名不挂载不获得豁免；`views→demo`、`views→shell` 在生产 `views/*` 中仍会报错。

## 违规与环

未分类的顶层模块（无论是否被引用）、越权方向边与任何依赖环都以退出码 `1` 报出 `file:line`、from → to、所违反的允许集与一行修复提示。环检测在全部边集（含测试文件边与组合根边）上独立于允许方向表运行：即使环上每条边各自被允许（如 `demo→state` 加测试夹具 `state→demo`），仍报完整环路径。测试文件边因此计入 `--print` 矩阵与环图（当前 `views→demo: 10` 全部来自 `views/v1_tests.rs`）：未来任何与测试夹具回边闭合成环的生产边都会被如实报环，属有意行为。

`#[path = "…"] mod …;` 挂载的文件按声明方所在层归因（跨层挂载不能借文件位置洗白边）；crate 与源码根由 Cargo 工作区清单推导，清单缺失、成员缺 `Cargo.toml` 或成员无可发现源码根时大声失败，绝不回退到硬编码目录。

## 托盘菜单本地化

托盘两项菜单文案经四语言字典键 `trayOpen`/`trayQuit` 解析（`i18n::tray_labels`），`app.rs` 无硬编码文案；菜单由 `state::tray_menu(locale)` 构建，动作 id（`open-main`/`quit`）与事件处理保持稳定。安装在 on ready 时机、首个状态更新入队之前，此时无法同步读取 `State`（Rune `AppHandle::update` 是排队闭包），故经 `state::startup_locale()` 取语言：持久化用户选择优先、否则跟随系统语言，与 `State::new` 的水合同用同一函数防止两处漂移。`Tray` 句柄存放于 `State.tray`（不再有进程级静态槽位），运行期语言写入统一走 `State::apply_locale` 唯一入口：更新 `locale` 后立即 `Tray::set_menu` 重建已安装菜单（Rune 文档允许任意线程调用），设置页切换语言、跟随 daemon 配置语言（`apply_core_result`）与语言保存失败回滚（`update_config_language_with_previous`）三条路径均即时生效。headless 不安装托盘，重标即空操作；`i18n` 内联测试钉死四语言字典各自定义两个 tray 键且解析结果与期望译文完全一致（缺失键沿用既有 `t()` 回退：先英文后键名）。

## 账户数据轮询错误状态

固定 2s tick 的账户数据轮询（会话/记忆/人格/主动配置/成本/心情六端点）失败时，首个错误文本写入 `State.account_data_error`、下次成功即清空，核心状态健康也不再静默展示陈旧账户数据。写入点 `apply_account_data_error`（`actions/api_core.rs`）只在转入错误态或错误文本变化时发一条 `toast_error`（键 `accountDataErrorToast`，`{error}` 占位，带「查看日志」动作）；同一文本随后续 tick 重复送达不再通知，无计数器与状态增长，轮询契约（固定 2s tick、`stop` 标志、守护进程意外退出即 break、无重试退避）不变。陈旧守卫沿用 `apply_account_result` 入口既有的 `active_account_id() != account_id` 判定：登出、切号或会话替换后迟到的结果整体丢弃；`reset_account_scoped_state` 同步清除该字段。界面呈现为「连接详情」抽屉账户主体内的独立警告框（`connection-account-data-error`，复用 `error_box`，标题键 `accountDataErrorTitle`），与平台连接错误区并存，连接健康而数据通道降级时两者同时可见。旧的 `s.status.is_none()` 门槛分支已删除：账户轮询仅在核心轮询成功并设置 `poll_shared.account_id` 后才会发起，该分支在生产路径不可达，实际效果只是吞错。
