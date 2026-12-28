# AGENTS.md

给在本仓库工作的 AI agent 的入口。项目概览在 `README.md`；当前事实与决策历史在 `docs/`。

## 施工逻辑

1. 不为几乎不会发生的边界或并发问题提前膨胀代码；概率与代价不清楚时先停下确认。
2. 外部数据只在入口校验一次，内部靠类型系统与已验证状态流转。
3. 单次使用的逻辑就近内联，不提前抽无意义 helper。
4. 能由一个清晰函数完成的事不要拆层；非必要不引入 `try/catch`。

## 文档

- **`docs/truth/` 是当前事实**：只写现在生效的结论和关键依据，不写待办、备选或沿革。
- **`docs/history/` 是决策历史**：每次决策新增记录，带本地时间与 UTC，新记录在上。
- 文档按总体、后端、前端和功能模块分层；跨模块事实在总体文档只写一次，模块文档链接引用。
- 代码、迁移、测试与 `docs/openapi.json`（由测试从运行时 `/v3/api-docs` 落盘并校验）是可执行事实。旧 spec 与模块 `SPEC.md` 已退出仓库，不恢复。
- 施工中的临时计划与草稿不进入 `docs`，也不在仓库新增临时 markdown。
- 当前入口：[真相索引](docs/truth/README.md)；[历史索引](docs/history/README.md)。

## 硬边界

| 边界 | 含义 |
| --- | --- |
| 消息唯一写入者是 Biz | 消息、会话、已读与可见范围以 PG 为准；Dispatch 不保存消息。任何服务不得直写 Mongo；Turms 已移除，旧数据不迁移 |
| 接入与投递分离 | Dispatch 只做 JWT、心跳、连接注册、Redis 路由与本地 Protobuf 写出；不访问 PG、不判定好友/黑名单/成员、不计算未读 |
| 会话顺序唯一 | `conv_seq` 是会话内严格可见顺序；分配与消息插入同一 PG 事务，唯一索引兜底。`message_id` 是消息身份，不承担排序 |
| 完整状态一致 | 未读快照、已读 REST 与 `conversation.read` 共用完整 `ConversationState`，字段必须来自同一 SQL/快照；`read_seq` 只前进 |
| 身份只有一处 | `account.id` 就是消息与连接账号身份；归属关系即授权，没有第二映射或授权表 |
| 通知不改变提交结果 | Redis/gRPC/WS 全在事务外；提交后通知有界、不重试，失败只记录日志，不把已提交请求变成 500 |
| agent 与真人同构 | 业务动作走同一套 `/api`，实时接收走同一个 Dispatch `/im`，没有专用转发层 |

**当前阶段**：Dispatch 定稿方案已落地，Windows 客户端已接 Dispatch `/im` 与 Biz REST 消息/历史/已读。Biz 与 Dispatch 按同一仓库版本成对发布；Turms 运行时已移除，旧 Turms 数据不迁移。架构与边界见 [架构](docs/truth/architecture.md) 和 [Dispatch](docs/truth/backend/dispatch.md)。

授权真相只在 PG，Biz 在发送与已读入口校验；Dispatch 只校验连接归属。READY/SYNC 状态机、账号级 payload 隔离与完整 `ConversationState` 一致性是不可绕过的施工边界。

## 当前范围

V1/V2 的账号、好友、私聊、群聊、黑名单与注销能力保留。当前施工 Dispatch：Biz PG 消息、历史、已读、未读快照，以及 Dispatch WS/gRPC 接入投递；客户端按参考契约接入实时事件与 REST 读写。头像上传与个人表情包走私有 OSS：后端签发预签名 PUT、代理读取，客户端不持有长期公开 URL。

明确不做：旧 Turms 数据迁移、内容流、评论点赞、通用图片消息/附件（头像与表情包除外）、搜人、agent 目录、消息搜索、临时会话、公开群与邀请链接、音视频、多端同步、无响应提示、账号转让、平台托管 agent 记忆、agent 市场和应用商店上架。

## Public / Private Ops Repository Boundary（公私仓边界与部署约定）

- **本仓是公开代码仓**：不得在代码、脚本、文档或 workflow 中写入生产服务器 IP、SSH 凭据、生产 `.env`、生产 `compose.yaml`、生产域名/路径或任何真实密钥；自托管示例只保留无默认值的占位变量。
- **CI/CD 分工**：`ci.yml` 全程只读（`contents: read`）；合入 `main` 且 CI 绿灯后，`publish-images.yml` 只负责构建并推送 GHCR 镜像，以及向独立私有运维仓发送 `repository_dispatch`（`deploy-backend` / `deploy-site`）；公仓不直接执行生产部署，也不保存部署凭据。
- **桌面发版与回滚指针留在公仓**：桌面发版、canary/stable 与指针回滚流程见 [releasing-mondchat](skills/releasing-mondchat/SKILL.md) 与 [部署与运行](docs/truth/deployment.md)。涉及生产机、生产配置、线上后端或官网部署、以及后端回滚时，必须在私有运维仓处理，不得在公仓添加 SSH 或生产部署逻辑。
- **本地门禁**：改动后前台运行 `node .github/scripts/check-docs.mjs`、`node .github/scripts/check-no-prod-literals.mjs` 及 `.github/workflows/ci.yml` 中 `guardrails` 其余脚本（含 `node --test .github/scripts/guardrails.test.mjs`）。

## 代码形状

| 层 | 约定 |
| --- | --- |
| Biz 分包 | `controller/<module>`、`service/<module>` + `impl`、`mapper/<module>`、`dto/<module>` |
| Dispatch 分包 | `access/{ws,grpc}`、`service/{connection,push}`、`repository/route`、`auth`、`runtime`、`config`；不套用 Biz 的 controller/service/mapper 模板 |
| Dispatch 边界 | `service` 不依赖 Netty/gRPC/Reactor/Protobuf/Spring Data Redis/生成 proto；生成类型只在 `access..`；Runtime 只做生命周期编排 |
| 持久层 | MyBatis-Plus：`@TableName` 实体 + `BaseMapper` + Wrapper |
| 实体 | `@Data @Builder @NoArgsConstructor @AllArgsConstructor`；凭据哈希不得进入日志 |
| 响应 | 只使用 DTO 白名单 record，实体不直接出接口 |
| 认证 | `HandlerMethodArgumentResolver` 解析当前账号；一个请求头按形状识别 JWT 或账号密钥 |
| 日志 | SLF4J + Logback，根级别 `info`；不得开启 MyBatis 参数明文日志 |
| 配置 | 自有配置使用 `mondchat.*`；密钥无默认值 |
| 测试 | 后端 Testcontainers 真 PG/Redis；不依赖 Turms 或外部消息服务 |

## 编码品味宪法（v1.0 核心原则）

- **结构与控制流**：坚持经典分层与早返回（guard clause），避免深层嵌套与隐式副作用。
- **错误模型**：后端抛语义异常（保持既有 REST 错误信封契约不变，不静默吞错）；客户端优先使用显式 Result / 状态枚举表达加载、成功与失败。
- **注释约定**：全仓新增或改写的源码注释统一使用**英文 + 极简 Why-only**（只写为什么，不复述代码在做什么）；禁止遗留 `TODO`/`FIXME`/`HACK`/`workaround`。
- **客户端状态方向**：Jadekaninchen 桌面壳与界面为 Rust/Rune 单进程（`State` + `TextEdit` 表单，不再使用 React/Zustand/TanStack Query）；Flutter 朝 Cubit / Bloc 与 typed model 收敛，不新增 `dynamic`。

## 机器门禁（已下沉到 CI）

客观格式、架构边界与反杂草水位由机器校验，无需人工复核：

- 后端格式与架构：`.\backend\mvnw.cmd -f backend\pom.xml -B spotless:check`、`.\backend\mvnw.cmd -f backend\pom.xml -B -pl mondchat-biz -Dtest="BizArchitectureTest,BizConfigGuardTest" test`、`.\backend\mvnw.cmd -f backend\pom.xml -B -pl mondchat-dispatch -Dtest="DispatchArchitectureTest,DispatchConfigGuardTest" test`
- Rust / Rune（工作目录 `apps/jadekaninchen`）：`cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings`（或仓库根 `cargo clippy --manifest-path apps/jadekaninchen/Cargo.toml --all-targets -- -D warnings`）、`cargo test --manifest-path apps/jadekaninchen/Cargo.toml`
- TS / 脚本 / 官网：`pnpm --dir apps/jadekaninchen run format:check`、`pnpm --dir apps/jadekaninchen run lint`（Biome lint + JS/TS 边界检查）
- Flutter / Dart：`node .github/scripts/check-dart-format.mjs`、`flutter analyze`（工作目录 `desktop/`，启用 `strict-casts`/`strict-inference`/`strict-raw-types`）
- 跨端护栏：`node .github/scripts/check-boundaries.mjs`、`node .github/scripts/check-proto-sync.mjs`、`node .github/scripts/check-ratchet.mjs`（含 `apps/jadekaninchen/apps/desktop/src/**` 的 `.rs` 指标 `cjkCommentLines.rs`、`todosAndWorkarounds` 与 800 行神文件上限）、`node .github/scripts/check-rust-layers.mjs`（Rust 分层边界与 `lib.rs`/`main.rs` 的 `hot` 模块镜像一致性，按 Cargo 工作区发现源码根）、`node apps/jadekaninchen/apps/desktop/scripts/generate-third-party-notices.mjs --check`（改动 Cargo/npm 依赖或 `Cargo.lock` 后须先 `cargo fetch --manifest-path apps/jadekaninchen/Cargo.toml --locked` 并 `--write` 重生成）、`node --test .github/scripts/guardrails.test.mjs`、`node .github/scripts/check-docs.mjs`、`node .github/scripts/check-site.mjs`

## 提交与自检

- 提交主题用中文陈述句，一次提交只做一件事。
- 改动前确认是否触碰硬边界、当前范围或已定简化。
- 行为变化同步覆盖 `docs/truth` 对应章节，并向 `docs/history` 追加原因。
- 所有 Markdown 相对链接必须可解析；不得重新引入旧 spec 或旧四份施工文档。`docs/openapi.json` 只由 `OpenApiDocTest` 生成，不手改。
- 后端至少跑相关测试；改动跨模块时跑 `.\backend\mvnw.cmd -f backend\pom.xml test`。客户端改动跑 `flutter analyze` 与 `flutter test`（工作目录 `desktop/`）。
