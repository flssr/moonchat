# Jadekaninchen 桌面壳（Rust/Rune）分层边界

Rune 桌面壳（`apps/jadekaninchen/apps/desktop/src/**/*.rs`）按顶层模块划分层，`node .github/scripts/check-rust-layers.mjs` 静态强制层间方向；门禁机制、CI 位置与其余跨端护栏见 [测试与验证](../backend/testing.md)。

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

未分类的顶层模块（无论是否被引用）、越权方向边与任何依赖环都以退出码 `1` 报出 `file:line`、from → to、所违反的允许集与一行修复提示。环检测在全部边集（含测试文件边与组合根边）上独立于允许方向表运行：即使环上每条边各自被允许（如 `demo→state` 加测试夹具 `state→demo`），仍报完整环路径。测试文件边因此计入 `--print` 矩阵与环图（当前 `views→demo: 9` 全部来自 `views/v1_tests.rs`）：未来任何与测试夹具回边闭合成环的生产边都会被如实报环，属有意行为。

`#[path = "…"] mod …;` 挂载的文件按声明方所在层归因（跨层挂载不能借文件位置洗白边）；crate 与源码根由 Cargo 工作区清单推导，清单缺失、成员缺 `Cargo.toml` 或成员无可发现源码根时大声失败，绝不回退到硬编码目录。
