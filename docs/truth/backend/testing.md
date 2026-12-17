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
- 依赖约束：ArchUnit 约束主源码分层，`service` 不依赖 access/runtime/config、Netty/gRPC/Reactor/Protobuf/Spring Data Redis 或生成 proto；生成类型只在 `access..`；Runtime 不被下层注入。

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

客户端 SYNC 的规则见[同步契约](../frontend/dispatch-sync.md)。`desktop/test/flow_test.dart` 覆盖快照未读、历史不改变未读、已读上报失败保留角标、`conv_seq` 跳档收敛，以及重登后打开会话补到缓存尾部之后的离线消息；随机乱序、重复与 READY/快照/HTTP 边界注入仍属于参考客户端验收项。

Jadekaninchen 桌面端的自动化测试位于 `apps/jadekaninchen`，由 `pnpm typecheck`、`pnpm build` 与 `pnpm test` 覆盖 headless daemon、ACP/Direct-LLM、Web 面板与桌面壳隔离；CI 的 `jadekaninchen` job 在无 GUI 的 `ubuntu-latest` 上执行这些命令，运行说明见 [`apps/jadekaninchen/docs/run.md`](../../../apps/jadekaninchen/docs/run.md)。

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
- **TS / React / JS / CSS / JSON（`apps/jadekaninchen/`、`site/`、`.github/scripts/`）**：`apps/jadekaninchen/package.json` 锁定 `@biomejs/biome` `2.6.11`，由根目录 `biome.json` 仅开启 `formatter` 并启用 `useEditorconfig: true`（复用根 `.editorconfig` 的 2 空格缩进、LF 与末尾换行，其余保持 Biome 官方默认；`linter`、`assist` 与 HTML 格式化关闭），覆盖 `biome.json` 及上述三个目录下的 JS/TS/TSX/CTS/MJS/CSS/JSON，排除 `node_modules`、`dist`、`dist_electron`、`build`、`release`、`coverage`、`staged-resources`、`docs/openapi.json`、`*.lock`、`pnpm-lock.yaml`、`*.html`（避免改动 `site/index.html` 影响 `site.yml` 的 `sed` 指纹替换）、`*.md`/`*.markdown`、`*.yml`/`*.yaml` 与 `*.svg`。本地在 `apps/jadekaninchen` 下运行 `pnpm run format` / `pnpm run format:check`；CI `jadekaninchen` job 在 `pnpm install --frozen-lockfile` 后复用同一次安装执行 `pnpm run format:check`（`ci.yml` 无 `paths` 过滤，改动 `site/` 或 `.github/scripts/` 同样触发）。
- **Flutter / Dart（`desktop/`）**：`.github/scripts/check-dart-format.mjs` 枚举 `desktop/lib` 与 `desktop/test` 下的手写 `.dart` 文件，排除 `desktop/lib/dispatch/proto/` 与 `*.{pb,pbenum,pbjson,pbserver,g,freezed}.dart`，调用官方 `dart format --output=none --set-exit-if-changed`（传入 `--write` 可本地格式化）。CI `frontend` job 在 `flutter pub get` 之后执行 `node ../.github/scripts/check-dart-format.mjs`。
- **Blame 噪声隔离**：仓库根目录 `.git-blame-ignore-revs` 记录纯全仓自动格式化提交 SHA，避免掩盖历史业务修改归属。

## OpenAPI 与前端

`/v3/api-docs` 由 controller 与 DTO 生成；`docs/openapi.json` 由 `OpenApiDocTest` 生成并逐字节校验，不手改。

Windows 客户端已接 Dispatch；`flutter analyze`、`flutter test` 与 Windows build 是客户端合并门槛。
