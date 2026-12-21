# 测试与验证

后端测试使用 Testcontainers 启动真 PostgreSQL 与 Redis；不依赖 Docker 的单元测试覆盖纯状态、协议和拒绝策略。测试不启动 Turms 或任何外部消息服务。

## Dispatch 验收底线

- READY 顺序：REGISTERING 返回 `MISSING`，READY 是第一条业务帧。
- 注册/关闭竞态：认证、注册、READY 各时点关闭或 draining，不出现关闭后 READY，也不让旧清理影响新连接。
- 租约：续期返回 0、Redis 故障、offload 拒绝均在 `lease_deadline` 前关闭；续期不重建路由。
- 空闲回收：连接超过 `3 × heartbeat-interval` 没有成功解码的入站帧时关闭；任意认证或心跳帧都会重置计时。
- 跨账号隔离：篡改 route/account/target 时 Biz 与 Dispatch 两层都阻断。
- 账号级 payload：发送者 delta=0，其他接收人 delta=1；已读事件不跨账号。
- 提交边界：队列满、执行器关闭、Redis/gRPC 超时时已提交 REST 仍成功，PG 数据正确。
- 批量推送：`PushBatch` 保持每个条目单账号、单 payload；整批超限或任一条非法整批拒绝，超时只关闭未完成的连接。
- 慢连接：无无界出站增长、无 `.sync()`，超限关闭。
- 安全与关闭：非法 JWT、超大帧、重复认证按协议关闭；draining 全过程有超时界。
- 依赖约束：ArchUnit（`DispatchArchitectureTest`）约束主源码分层，`service` 不依赖 access/runtime/config、Netty/gRPC/Reactor/Protobuf/Spring Data Redis 或生成 proto；生成类型只在 `access..`；Runtime 不被下层注入；整个 Dispatch 生产代码禁止引入 `java.sql..`、`javax.sql..`、`org.postgresql..`、`org.apache.ibatis..`、`com.baomidou..`、`com.mongodb..`、`org.springframework.jdbc..`、`org.springframework.data.mongodb..`、`jakarta.persistence..`、`org.hibernate..`、`com.zaxxer.hikari..`、`org.flywaydb..`，禁止 `@Autowired` 字段注入与 `System.out`/`System.err`/`printStackTrace()`。

## Biz 数据与一致性

接口与持久层测试覆盖：

- `conv_seq` 同会话唯一、分配与插入同事务、回滚无可见空洞。
- 完整 `ConversationState` 来自同一 SQL/快照，`read_seq <= latest_seq`。
- `visibility_start_seq > 1`、无可见历史、`latest_message` 为空时不产生虚假缺口。
- 批量未读快照、`before_seq`/`after_seq` 历史、已读校验与只前进。
- 群消息在发送事务内为全部成员批量建立 `account_conversation_state`。
- 群人数接口要求有效成员，返回当前 `room_member` 有效行数。
- 路由 hash 缺失的精确索引清理、账号/target 篡改阻断、按账号构造事件 payload。
- 批量路由查询按账号返回，错误 connectionId 只从当前账号索引移除。
- 头像上传：预签名参数、内容类型参与签名、类型/大小校验、对象 key 归属、上传确认、读取代理与旧对象清理；测试用内存对象存储替代真实 OSS。
- 表情包：建包/列表/上传确认/读取/软删与跨账号拒绝；`ImageRules` 单测锁住 key 形状与上限。

客户端 SYNC 的规则见[同步契约](../frontend/dispatch-sync.md)。`desktop/test/flow_test.dart` 覆盖快照未读、历史不改变未读、已读上报失败保留角标、`conv_seq` 跳档收敛，以及重登后打开会话补到缓存尾部之后的离线消息。TS 侧 `apps/jadekaninchen/packages/core/src/test/sync-engine.property.test.ts` 基于 `fast-check` 对 `SyncEngine` 执行随机命令序列属性测试，校验合法状态迁移、单调无重无跳 `conv_seq`、`read_seq` 只前进、断连缓冲清零与 `disconnectedAt` 保留、输入态绕过缓冲与陈旧丢弃以及有界缓冲溢出回调。用户视角能力与验收锚点汇总见[Feature Map](../feature-map.md)。

Jadekaninchen 的自动化测试位于 `apps/jadekaninchen`，由 `pnpm typecheck`、`pnpm build`（TS packages/daemon + `cargo build` Rune 桌面可执行文件）、`pnpm test`（node 测试 + `cargo test`）与 `pnpm run selftest` 覆盖 headless daemon、ACP/Direct-LLM、Control API、Rune 桌面壳（daemon 启动/版本锁步/回环令牌注入/崩溃诊断/关窗标记/更新检查）、i18n 与纯逻辑状态机、Headless UI 风格组件 headless 测试以及端到端 Mock MondChat 闭环；Rune headless 场景可用 `--scene <name> --snap/--tree` 离线渲染与检查元素树。CI 的 `jadekaninchen` job 在无 GUI 的 `ubuntu-latest` 上安装 Rust stable 与 Linux 构建依赖后执行这些命令，运行说明见 [`apps/jadekaninchen/docs/run.md`](../../../apps/jadekaninchen/docs/run.md)。

头像与表情的客户端冒烟在 `desktop/test/avatar_test.dart`、`desktop/test/stickers_test.dart` 与 `desktop/test/sticker_panel_test.dart`：上传三步链路、对象 key 本机缓存、表情标记解析、面板列表/发送回调与管理面板新建包。

## 真实后端联调（opt-in）

默认测试不依赖外部后端。以下联调测试只在显式设置 `MONDCHAT_E2E_API_BASE` 后执行；普通 CI 不设置，因此不会依赖外部环境。前置是真实 Biz + Dispatch + PostgreSQL + Redis，建议使用可丢弃的联调库。

- Windows 客户端：`desktop/test/real_backend_e2e_test.dart`，使用真实 `ApiClient` 与 `DispatchClient` 覆盖登录、好友、REST 发送、结构化引用回复（响应、WS `reply_to`、历史与非法引用拒绝）、WS READY/`MessageCreated`、未读快照、历史与已读，以及 agent 创建/删除、删除后旧密钥失效与消息历史保留。未设置变量时测试显示 skip。

```powershell
$env:MONDCHAT_E2E_API_BASE = 'http://127.0.0.1:28080'

# Flutter
cd desktop
flutter test test/real_backend_e2e_test.dart
```

`MONDCHAT_E2E_API_BASE` 指向 Biz，Dispatch 网关由 `/api/sessions` 返回。普通 `flutter test` 与 `apps/jadekaninchen` 的 `pnpm test` 仍只跑无外部依赖的测试。

## 代码格式与 CI 门禁

全仓通过根目录 `.editorconfig` 统一 UTF-8、LF、末尾换行与缩进基线（默认 2 空格，Java 4 空格，Markdown 保留行尾空白，`*.bat`/`*.cmd` 保留 CRLF，`*.ps1`/`*.isl` 保留 UTF-8 BOM 以兼容 Windows PowerShell 5.1 与 Inno Setup）。三端均采用官方默认格式化器，CI 在 PR 与 `main` 上强制校验，不阻断 `cd.yml` / `site.yml` 的 `workflow_run` 链条：

- **Java（`backend/`）**：`backend/pom.xml` 配置 `spotless-maven-plugin` `3.12.0` 与 `palantir-java-format` `2.103.0`（4 空格），仅扫描 `src/main/java/**/*.java` 与 `src/test/java/**/*.java`（不触碰 `target/**` 生成源码，无 Java 源码的 `mondchat-common` 正常通过）。本地运行 `.\mvnw.cmd -B spotless:apply` / `.\mvnw.cmd -B spotless:check`；CI `test` job 在 `./mvnw -B test` 前执行 `./mvnw -B spotless:check`。
- **Rust / Rune（`apps/jadekaninchen/apps/desktop/src/**/*.rs`）**：采用官方 `rustfmt` 默认配置；CI `jadekaninchen` job 安装 Rust stable（显式 `components: rustfmt, clippy`）与缓存后、安装依赖与编译前，在 `apps/jadekaninchen` 工作目录依次执行 `cargo fmt --all --check` 与 `cargo clippy --all-targets -- -D warnings`（仓库根等价命令为 `cargo clippy --manifest-path apps/jadekaninchen/Cargo.toml --all-targets -- -D warnings`）；本地同样先跑这两项再跑 `cargo test --manifest-path apps/jadekaninchen/Cargo.toml`。
- **TS / JS / CSS / JSON（`apps/jadekaninchen/` 的 daemon 与 packages、`site/`、`.github/scripts/`、`.github/guardrails/`）**：`apps/jadekaninchen/package.json` 锁定 `@biomejs/biome` `2.6.11`，由根目录 `biome.json` 开启 `formatter`（`useEditorconfig: true`，2 空格缩进、LF 与末尾换行）与 `linter`（`preset: "none"`，仅启用客观正确性、安全与反逃逸规则，如 `noExplicitAny`、`useHookAtTopLevel`、`noUnreachable`、`noDoubleEquals`、`noDangerouslySetInnerHtml`、`noGlobalEval`）。桌面壳与界面已改为 `apps/desktop/src/**/*.rs`（Rune），不再包含 React/Vite Web 源码；旧 `apps/web` 路由约束随目录删除。排除 `node_modules`、`dist`、`build`、`release`、`coverage`、`staged-resources`、`docs/openapi.json`、`*.lock`、`pnpm-lock.yaml`、`*.html`、`*.md`/`*.markdown`、`*.yml`/`*.yaml` 与 `*.svg`。本地在 `apps/jadekaninchen` 下运行 `pnpm run format` / `pnpm run format:check` / `pnpm run lint`（同时运行 `check-boundaries.mjs`）；CI `jadekaninchen` job 执行 `format:check`、`lint`、`typecheck`、`build`、`pnpm test`（含 `cargo test`）与 `selftest`。
- **Flutter / Dart（`desktop/`）**：`.github/scripts/check-dart-format.mjs` 枚举 `desktop/lib` 与 `desktop/test` 下的手写 `.dart` 文件，排除 `desktop/lib/dispatch/proto/` 与 `*.{pb,pbenum,pbjson,pbserver,g,freezed}.dart`，调用官方 `dart format --output=none --set-exit-if-changed`（传入 `--write` 可本地格式化）。`desktop/analysis_options.yaml` 在排除生成物后开启 `strict-casts`、`strict-inference`、`strict-raw-types` 与 12 条低噪音正确性 lint（含 `avoid_print`、`cancel_subscriptions`、`close_sinks`、`unawaited_futures` 等）。CI `frontend` job 在 `flutter pub get` 之后执行 `check-dart-format.mjs`、`flutter analyze` 与 `flutter test`。
- **Blame 噪声隔离**：仓库根目录 `.git-blame-ignore-revs` 记录纯全仓自动格式化 squash 提交 SHA（`bdc94e3d46ce7d689f46750400e3c4731fa8facf`），避免掩盖历史业务修改归属。

## 架构边界与静态护栏

不依赖 Docker 的架构与静态护栏在 PR 与 `main` 上强制执行：

- **Biz / Dispatch 架构与配置守护**：`BizArchitectureTest`（ArchUnit `1.5.1`）校验 `controller..` 不依赖 `mapper..`/`entity..`、禁止 `@Autowired` 字段注入、禁止 `System.out`/`System.err`/`printStackTrace()`、`entity..` 顶层类必须标注 `@TableName`，以及 `im.mondchat.biz.(*)..` 顶层包 0 豁免严格无环。`BizConfigGuardTest` 与 `DispatchConfigGuardTest` 按多文档独立扁平化静态校验 `application*.yml` 与生产 `@Value` 不得为密钥/凭据键设置明文非空默认值，且 `BizConfigGuardTest` 同时校验 `application*.yml`（含 `log-impl`/`logImpl` 与嵌套默认值）与 `logback*.xml`（含 `${VAR:-DEBUG}`）不得开启 MyBatis 明文 SQL 参数日志。
- **共享 JS/TS 词法器与跨端边界（`.github/scripts/js-lexer.mjs`、`.github/scripts/check-boundaries.mjs`）**：由共享词法器统一处理注释、单/双引号字符串、嵌套模板插值与正则字面量并输出等长偏移 `code` 与 token 流；`check-boundaries.mjs` 扫描 `apps/jadekaninchen`、`site/` 与 `.github/scripts/` 中现有 JS/TS 源码，禁止非测试源码注释中出现 `@ts-ignore`、`@ts-nocheck`、无理由 `biome-ignore`（须带规则名与具体原因）以及无注释空 `catch {}`；桌面壳与界面已为 Rust/Rune，`apps/web` 与 Electron/React renderer 约束均已移除。
- **协议单真相源（`.github/scripts/check-proto-sync.mjs`）**：断言仓库仅存在 `backend/mondchat-common/src/main/proto/ws.proto`，并核验 Flutter `desktop/lib/dispatch/proto/ws.pb*.dart`（message/enum/field/tag 双向一致）与 Jadekaninchen `apps/jadekaninchen/packages/core/src/transport/proto.ts` + `dispatch-client.ts` 覆盖全部协议字段与枚举值。
- **反杂草棘轮（`.github/scripts/check-ratchet.mjs` + `.github/guardrails/baseline.json`）**：对非生成源码的 10 项指标（`jadekaninchen.setTimeout`、`desktop.dynamic`、`desktop.timer`、`backend.emptyCatch`、`todosAndWorkarounds`、分语言 `cjkCommentLines.{java,dart,ts,rs}`、`dartIgnoreDirectives`）以及单文件 `800` 行上限（既有超长文件按当前行数锁定白名单）执行只降不升检查；Rust 扫描 `apps/jadekaninchen/apps/desktop/src/**/*.rs`（含测试模块）的 `cjkCommentLines.rs`、`todosAndWorkarounds` 与神文件上限，既有 6 个超 800 行文件按当前行数 954–1168 锁定白名单；超标时以退出码 `1` 失败并输出 `file:line` 与修复指引。
- **Rust 分层边界（`.github/scripts/check-rust-layers.mjs`）**：从 `apps/jadekaninchen/Cargo.toml` 的 `workspace.members` 与各成员 `Cargo.toml` 的 `[lib]`/`[[bin]]` path（缺省 `src/lib.rs`、`src/main.rs`）推导 crate 与源码根，不硬编码单一目录；工作区清单缺失、成员缺 `Cargo.toml` 或成员无可发现源码根时以退出码 `1` 大声失败。边提取复用棘轮的 Rust 感知词法器（`scanCStyleTokens`，`allowRust: true`），字符串与注释内的路径不产生边；`crate::`、lib 名与 `super::` 路径按顶层模块归并为层间边，`super::` 解析计入内联 `mod` 嵌套，`#[path]` 挂载导致的歧义目标只在拼写无歧义（`crate::`）时报告。允许方向表冻结为 2026-12-22 实测生产图（严格下降、无环、0 豁免），并由 `guardrails.test.mjs` 的冻结断言防止静默放宽：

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
  | `actions` | `state`、`forms`、`logic`、`model`、`prefs`、`shell`、`format`、`i18n` |
  | `views` | `actions`、`state`、`ui`、`theme`、`logic`、`forms`、`model`、`format`、`i18n` |
  | `lib` / `main` / `app` / `demo` | 组合根，可依赖任意已分类层 |

  专用测试文件（`*_tests.rs`、`tests.rs`、`tests/` 目录，`#[cfg(test)]` 挂载）在所属层的允许集之外额外允许 `demo`（场景夹具）与 `shell`（home 目录与 test-support 助手）。实测图中唯一的 `views→prefs` 边（`views/overview.rs` 对清单卡片 dismiss 标记的两处直接磁盘读写）经架构论证判定为表现层越权 IO：已按机械、行为保持的方式移入 `actions/nav.rs` 的 `ui_state_get`/`ui_state_set`，表随之收紧为 45 条层间边，0 豁免。环检测在全部边集上独立于允许方向表运行：即使环上每条边都被方向表允许（如组合根 `demo` 与 `views` 经测试夹具互引），仍报出完整环路径。未分类的顶层模块、越权方向边与任何依赖环都以退出码 `1` 报出 `file:line`、from → to 方向、所违反的允许集与一行修复提示；`--print` 输出层间矩阵 JSON 供人工核对。
- **CI `guardrails` job**：在 `ubuntu-latest`（Node 22）运行 `check-boundaries.mjs`、`check-proto-sync.mjs`、`check-ratchet.mjs`、`check-rust-layers.mjs` 及自测 `node --test .github/scripts/guardrails.test.mjs`，与现有 `test`/`frontend`/`jadekaninchen`/`site`/`docs` job 并列，不改动 `cd.yml` / `site.yml` 的 `workflow_run` 触发链条。

## OpenAPI 与前端

`/v3/api-docs` 由 controller 与 DTO 生成；`docs/openapi.json` 由 `OpenApiDocTest` 生成并逐字节校验，不手改。

Windows 客户端已接 Dispatch；`flutter analyze`、`flutter test` 与 Windows build 是客户端合并门槛。
