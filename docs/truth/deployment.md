# 部署与运行

公仓只保存通用自托管编排模板、只读校验与公开发布流水线；真实生产编排、服务器配置、SSH 凭据与站点部署都保留在私有 Ops 仓库。Biz 与 Dispatch 使用同一仓库版本成对发布，不做新旧版本滚动兼容矩阵。

## 自托管参考编排

[infra/compose.example.yaml](../../infra/compose.example.yaml) 是通用自托管模板，提供四个常驻容器：

| 容器 | 宿主端口 | 用途 |
| --- | --- | --- |
| `postgres` | 无 | 业务与消息真相 |
| `redis` | 无 | 路由/账号索引与 Biz 限流；同用 DB0，key 前缀隔离；`mem_limit: 256m`，`--maxmemory 192mb --maxmemory-policy noeviction` |
| `mondchat-biz` | `127.0.0.1:8080` | Spring MVC REST、PG、提交后通知 |
| `mondchat-dispatch` | `127.0.0.1:10510` | WS 接入；gRPC `10511` 仅在 Compose 内网 |

- `10511` 与 Redis 不发布宿主机端口。
- `10510` 仅绑定宿主机回环，由宿主反向代理转发 `/im`。
- 两个服务可独立启动、重启；同一版本成对发布。
- 日志使用每容器 `3 × 10MB` json-file。
- Biz 容器健康检查使用 Actuator `health`（默认仅暴露 `health` 并关闭 `/actuator` 根发现索引，`/v3/api-docs` 默认经 `MONDCHAT_OPENAPI_ENABLED=false` 关闭）；Dispatch 在已发布的 `10510` 上提供只读 `/health`，容器探针与部署方都用它，不依赖 Alpine `nc`，也不探内网 `10511`。`/health` 不是业务接口。Biz 的 readiness 不依赖 OSS：内置头像同步在后台虚拟线程执行，对象存储挂住也不会拖慢启动。
- 模板中所有凭据、OSS 桶名与 OSS 端点均无默认值，必须通过环境变量显式提供；缺少必填项时模板启动失败，缺少 OSS 配置（AK/SK、bucket 或 endpoint）时应用仍可启动但图片接口返回 `503 upstream_unavailable`。

## 环境变量

自托管部署通过环境变量或本地未跟踪的 `.env` 注入配置，变量名示例见仓库 [`.env.example`](../../.env.example)；真实生产值只存在于私有 Ops 仓库或部署环境，不进入公仓。

| 变量 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | PG 与 Biz 连接密码，无默认值 |
| `MONDCHAT_AUTH_JWT_SECRET` | Biz 登录与 Dispatch WS 验签的 HMAC256 密钥，至少 32 字节，无默认值 |
| `MONDCHAT_AUTH_ISSUER` / `MONDCHAT_AUTH_AUDIENCE` | 可选，两端必须一致；默认 `mondchat` / `mondchat-client` |
| `MONDCHAT_AGENT_KEY_PEPPER` | agent 账号密钥 pepper，无默认值 |
| `MONDCHAT_OSS_ACCESS_KEY_ID` / `MONDCHAT_OSS_ACCESS_KEY_SECRET` | 私有 OSS 桶 AK/SK，无默认值；`MONDCHAT_OSS_*` 优先于本地用户级 `OSS_*` |
| `MONDCHAT_OSS_BUCKET` / `MONDCHAT_OSS_ENDPOINT` | 私有桶名与 OSS 端点，均无默认值，必须显式提供 |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` / `OSS_BUCKET` / `OSS_ENDPOINT` | 兼容旧名；`MONDCHAT_OSS_*` 存在时优先 |
| `MONDCHAT_MAIL_MODE` | 注册验证码发信模式：`log`（默认，只写日志）或 `directmail`（阿里云 DirectMail SMTP）；需要真实发信的自托管部署必须设为 `directmail` |
| `MONDCHAT_MAIL_HOST` / `MONDCHAT_MAIL_PORT` | 部署方提供的 SMTP 主机与端口（SSL） |
| `MONDCHAT_MAIL_USERNAME` / `MONDCHAT_MAIL_PASSWORD` | 登录的发信地址与该地址的 SMTP 密码，无默认值 |
| `MONDCHAT_MAIL_FROM` | 发件人；必须就是上面的发信地址本身，带显示名会被 DirectMail 以 535 拒绝 |
| `MAIL_MODE` / `MAIL_HOST` / `MAIL_PORT` / `MAIL_USERNAME` / `MAIL_PASSWORD` / `MAIL_FROM` | 兼容旧名；`MONDCHAT_MAIL_*` 未设置或为空时由自托管编排映射，直接跑 Biz 不认这组旧名 |
| `MONDCHAT_BIZ_IMAGE` | Biz 镜像全名 |
| `MONDCHAT_BIZ_TAG` | 同一版本 tag；Biz 与 Dispatch 共用 |
| `MONDCHAT_DISPATCH_IMAGE` | Dispatch 镜像全名 |
| `MONDCHAT_DISPATCH_GATEWAY_URL` | 客户端入口，例如 `wss://<your-domain>/im` |
| `MONDCHAT_CAPTCHA_PREFIX` / `MONDCHAT_CAPTCHA_EKEY` / `MONDCHAT_CAPTCHA_SCENE_ID` | 阿里云验证码 2.0 场景配置；缺省不阻塞启动，发码接口回 `503 captcha_unavailable` |
| `MONDCHAT_CAPTCHA_AK_ID` / `MONDCHAT_CAPTCHA_AK_SECRET` | 服务端调用 `VerifyIntelligentCaptcha` 的 RAM AK/SK；缺省回 `503 captcha_unavailable` |
| `MONDCHAT_LIMIT_EMAIL_CODE_COOLDOWN_SECONDS` / `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_EMAIL` / `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_IP` | 可选；注册发码限频，默认 `60` 秒、`5` 次/邮箱/小时、`300` 次/IP/小时 |
| `MONDCHAT_OPENAPI_ENABLED` | 可选；是否启用 `/v3/api-docs`，默认 `false`（生产保持关闭，测试按需开启） |
| `MONDCHAT_LIMIT_ACCOUNT_PROFILE_PER_MINUTE` | 可选；登录内按账号读取资料页限频，默认 `60` 次/分钟 |

自托管编排为 Biz 配置 `MONDCHAT_DISPATCH_TARGETS=mondchat-dispatch:10511`，与 Dispatch 路由中的 `grpc_target` 完全一致。Biz 与 Dispatch 必须使用同一个 Redis 逻辑库（DB0）才能查到路由；路由、限流、去重与授权正向缓存（`mondchat:authz:v1:*`）key 前缀不同，互不覆盖。

头像与表情使用私有 OSS 桶：AK/SK 只从环境变量读，桶名与端点同样由环境变量显式提供，桶 ACL 保持私有，读取由 Biz 代理。缺少 OSS 配置（AK/SK、bucket 或 endpoint）时 Biz 仍能启动，只有图片上传/读取接口回 `503 upstream_unavailable`。桶的 CORS、预签名与对象 key 规则见[图片与表情](backend/media.md)。

自托管编排对 `MONDCHAT_OSS_*` 与旧名 `OSS_*` 做嵌套回退（如 `${MONDCHAT_OSS_ACCESS_KEY_ID:-${OSS_ACCESS_KEY_ID:-}}`），但不再为任何凭据、桶名或端点填写默认值；未配置时保持为空。

注册邮箱验证码走同一套管道：编排把 `MONDCHAT_MAIL_*` 以嵌套回退传入 Biz，`mode` 缺省 `log`。`mode=log` 只把验证码写日志，注册仍能完成但不发信；需要真实发信时部署方必须提供 SMTP 凭据并设为 `directmail`。DirectMail 硬性要求 `MONDCHAT_MAIL_FROM` 就是登录的发信地址本身，写成带显示名会被 535 拒绝。SMTP 凭据缺失或错误时 Biz 照常启动，发码接口回 `503 mail_send_failed`，启动日志不打印密码。

注册发信的配置必须与注册验证码业务代码同批或更早到位：业务代码先上而配置没到位时 `mode` 会停在 `log`，注册流程看似正常但用户收不到验证码。上线后应先用真实邮箱跑一次注册验证收信。

注册人机验证（阿里云验证码 2.0）同样从环境变量读取；`MONDCHAT_CAPTCHA_REGION` 与 `MONDCHAT_CAPTCHA_ENDPOINT` 可由编排默认值（`cn` / `captcha.cn-shanghai.aliyuncs.com`）兜底，`MONDCHAT_LIMIT_EMAIL_CODE_*` 与 `MONDCHAT_MAIL_CODE_*` 均有安全默认值。

## 反向代理

对外入口需要把 `/api/` 原样转发到 Biz `127.0.0.1:8080`，并把 `/im` 转发到 Dispatch `127.0.0.1:10510` 且开启 HTTP/1.1 Upgrade 升级 WebSocket；不应向公网暴露 `/actuator`、`/v3/api-docs` 或 `/swagger-ui`。`/api/` 必须保留前缀；生产不开 CORS；`/im` 的读写超时需要覆盖长连接（例如 3600 秒）。`X-Forwarded-For` 由受信反向代理追加，直连来源为回环或私有/内网地址时限流取最右端，公网来源忽略该头。具体域名、证书与站点配置属于部署方私有环境，不在公仓。

## 持续交付与公私仓边界

公仓包含 4 条职责分离的 GitHub Actions 流水线：

- [`ci.yml`](../../.github/workflows/ci.yml)（只读权限 `contents: read`）在 `pull_request`、`push` 到 `main` 与手动触发上运行 `test`、`frontend`、`jadekaninchen`、`site`、`docs` 与 `guardrails` 校验，不负责部署、桌面打包或写 Release。
- [`publish-images.yml`](../../.github/workflows/publish-images.yml) 负责构建并推送 Biz、Dispatch 两个镜像到 GHCR 的提交 sha tag（`main` 自动触发与 `main` 手动触发同时更新 `latest`），并为镜像生成 GitHub Artifact Attestations 构建溯源证明。`workflow_dispatch` 仅允许在 `refs/heads/main` 上触发；非 `main` 分支手动触发会在 `detect` 直接失败并打印清晰提示，不运行带写权限或 secrets 的发布 job。`publish-backend-images` 与 `notify-ops-site` 均运行在受保护的 `environment: production-dispatch`（分支策略仅允许 `main`，部署凭据可逐步迁入该 environment secrets，未迁移时仍兼容继承仓库 secrets）。`detect` 通过 workflow `run-name` 中的真实目标提交 SHA 查找上次成功基线（而非误用 `workflow_run` 触发时刻的 `head_sha`），避免连续合入 `main` 时漏发 `backend/` 或 `site/`；基线缺失或不在历史中时安全回退全量发布。只有 `workflow_run`（`main` 自动触发）或 `main` 分支手动触发才通过 `repository_dispatch` 通知私有 Ops 仓；检测到 `site/` 改动时同样发 `deploy-site` 通知。`deploy-backend` payload 同时携带 `sha`、`biz_digest`、`dispatch_digest`，供私仓部署端按镜像 digest 校验来源。GHCR 清理仅在 `main` 触发时执行并兼容用户与组织包端点：用 `--paginate --slurp` 合并全部分页后全局按 `created_at` 倒序保留最近 10 个 SHA 版本，且过滤任何带 `latest` tag 的版本，绝不误删 `latest`。
- [`release-mondchat.yml`](../../.github/workflows/release-mondchat.yml) 与 [`release-jadekaninchen.yml`](../../.github/workflows/release-jadekaninchen.yml) 各自独立负责对应 Windows 客户端的测试版（canary）与正式版（stable）发布。

真实生产编排、服务器 `.env`、SSH 凭据、后端部署与回滚、`mondchat.com` 站点上传都由私有 Ops 仓执行；公仓不保存生产 Compose、服务器路径、真实发信账号、私有 OSS 桶名或部署密钥。Ops 仓消费 GHCR 镜像与 `repository_dispatch` 事件完成生产部署与回滚。公仓发布流水线绿灯只表示 `repository_dispatch` 事件已发出，不代表生产已完成部署或健康；最终部署状态必须在私有 Ops 仓 Actions 运行记录、服务器 `.deployed-sha` 与健康检查中核对。

## 客户端发布与更新通道

两端桌面客户端使用**独立语义化版本线**与**双轨通道（`canary` 测试版 + `stable` 不可变正式归档 + 固定指针通道）**，均仅托管于 GitHub Releases，且每个版本同时产出绿色压缩包（`.zip`）、Inno Setup 6 安装程序（`.exe`）、`.sha256` 校验和与统一 Schema v1 的 `latest.json`。

### 发布信任与更新约束

- Release 流水线按通道区分 GitHub Environment：自动 `canary` 构建运行在 `environment: canary`（不设人工审批，仅限 `main`），正式版 `stable` 构建与 `promote` 指针切换运行在受保护的 `environment: release`（可开启 required reviewers），避免人工审批阻塞 `main` 自动发 canary。
- 官方发行包在构建前强制校验 `vars.OFFICIAL_API_BASE`（可配在 Repository Variables 或对应 Environment Variables）：必须为非空、非 `http://`、非 `127.0.0.1` / `localhost` 的合法 `https://` 地址，缺失或非法时立即失败中断，绝不静默回退到本地地址；源码本地构建仍默认 `http://127.0.0.1:8080`，不硬编码官方生产地址。
- 发布产物附带 GitHub Artifact Attestations 构建溯源证明，可独立验证构建来源与完整性。
- 三端更新器对下载与外链主机实施统一白名单约束：`latest.json`、安装包、压缩包、重定向目标以及 Jadekaninchen 清单 `releaseNotesUrl` 均须为白名单内的 HTTPS 地址，拒绝 `userinfo` 与含反斜杠的 authority，防止清单或重定向被劫持。
- 两条 Release Workflow 各自按产品统一 concurrency group（`release-mondchat-pointer` / `release-jadekaninchen-pointer`，`cancel-in-progress: false`），串行化 tag push、`stable` 与 `promote` 对固定指针资产的写入，避免并发覆盖竞态。
- 正式版不可变：`workflow_dispatch channel=stable` 会先检查目标 Release 是否已存在，已存在则直接报错退出，禁止用 `--clobber` 覆盖已有正式版（提示改发新版本号或用 `channel=promote` 回滚）；`push` Tag 触发 `stable` 时要求 Tag 提交在 `origin/main` 历史上，否则在 `detect` 直接失败。

### 发版与回滚流程

- 本地准备正式版使用 [`.github/scripts/release.mjs`](../../.github/scripts/release.mjs)：
  - `node .github/scripts/release.mjs mondchat <X.Y.Z>`：校验工作区干净且位于 `main`，更新 `desktop/pubspec.yaml`（`version: <X.Y.Z>+<buildCode>`），创建提交与注释 Tag `mondchat-v<X.Y.Z>`（不自动推送）。
  - `--allow-dirty` 只跳过工作树干净校验；要在非 `main` 分支发版必须显式传 `--allow-branch`，错误提示不会再引导用 `--allow-dirty` 绕过分支检查。创建 Tag 前还会用 `git ls-remote --tags origin` 检查远端同名 Tag，已存在则提前失败。
  - `node .github/scripts/release.mjs jadekaninchen <X.Y.Z>`：同步更新 6 个 `package.json`、`apps/desktop/Cargo.toml` 与 `Cargo.lock` 的本地包版本，创建提交与注释 Tag `jadekaninchen-v<X.Y.Z>`。
- 推送 `git push origin main --follow-tags` 后，对应 Release Workflow 在 `detect` job（Ubuntu）先校验 Tag 与源码版本号严格一致，并确认 Tag 提交是 `origin/main` 的祖先，再启动 `windows-latest` 构建、打包与发布。
- 紧急回滚正式版指针无需重编译：在对应 Release Workflow 手动触发 `workflow_dispatch`，选择 `channel: promote` 并填写历史不可变 Tag（如 `mondchat-v1.3.0` / `jadekaninchen-v0.2.0`），即可把固定指针通道的 `latest.json` 与固定名安装包切回目标版本。

### MondChat Windows 客户端（Flutter）

由 [`release-mondchat.yml`](../../.github/workflows/release-mondchat.yml) 驱动：

- **Canary 测试通道（`mondchat-canary` 预发布）**：`CI` 在 `main` push 绿灯后，先在 `detect` job 对比上次 `mondchat-canary` 记录的 commit SHA，仅当 `desktop/**` 或 `backend/mondchat-common/src/main/proto/ws.proto` 发生改动时才启动 Windows 构建，产出 `MondChat-canary-win-x64.zip`、`MondChat-Setup-canary.exe`、`.sha256` 与 `latest.json`，不影响正式版用户。
- **Stable 不可变归档（`mondchat-v<X.Y.Z>`，标记 GitHub `Latest`）**：推 Tag 触发，产出 `MondChat-<X.Y.Z>-win-x64.zip`、`MondChat-Setup-<X.Y.Z>.exe`、对应 `.sha256` 与 `latest.json`，自动生成 Release Notes。
- **Stable 固定指针（`preview`）**：每次 `stable` 发版或 `promote` 回滚时自动同步：
  - `latest.json`（其中 `url` 与 `installerUrl` 指向不可变的 `mondchat-v<X.Y.Z>` 资产，清单地址保持 `https://github.com/flssr/moonchat/releases/download/preview/latest.json` 兼容所有已安装客户端）；
  - 固定文件名副本 `MondChat-win.zip`、`MondChat-Setup.exe` 与对应 `.sha256`（供官网稳定直链使用）。
- **`latest.json` 契约**（由 [`.github/scripts/write-mondchat-manifest.mjs`](../../.github/scripts/write-mondchat-manifest.mjs) 生成）：包含 `schemaVersion: 1`、`product: "mondchat"`、`channel`、`version`、`build`、`publishedAt`、`url`、`sha256`、`size`、`installerUrl`、`installerSha256`、`installerSize`、`releaseNotesUrl`。正式版 `build` 采用确定性单调编码 `major * 1_000_000 + minor * 1_000 + patch`（如 `1.3.0 → 1003000`），确保仍按整数 `build` 比较的老客户端可无缝升级且不受新 workflow `GITHUB_RUN_NUMBER` 重置影响。
- **安装器与原地更新**：
  - 安装器由 [`desktop/installer/build.ps1`](../../desktop/installer/build.ps1) + [`desktop/installer/setup.iss`](../../desktop/installer/setup.iss) 在 CI 自动构建（Inno Setup 6 + 自绘 `uninstall.exe`；若 payload 混入本机 `MondChat\` 数据目录直接报错）。
  - 客户端应用内更新入口位于「设置 → 版本」（`desktop/lib/update_channel.dart` 定义显式状态流契约，`desktop/lib/updater_io.dart` 与 `desktop/lib/updater.dart` 实现，支持正式版 `preview/latest.json` 与测试版 `mondchat-canary/latest.json` 通道切换）：强制全链路 HTTPS（重定向最多 10 跳）、按 `build`（跨通道切换按版本号）判定更新、在应用内流式下载至 `.part` 临时文件并实时汇报字节/百分比进度且支持取消与重试、校验声明大小与 SHA-256（不一致或缺失绝不安装并立即清理半成品）。
  - 校验通过后按安装形态自动选择原地更新策略：检测到 `unins000.exe` / `uninstall.exe` 且清单含 `installerUrl` + `installerSha256` 时走静默 Inno Setup 安装器（`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /FORCECLOSEAPPLICATIONS /DIR="{app}"`），绿色便携包或旧清单走绿色包替换；两类均由复制到 staging 的 detached PowerShell 5.1 helper（源脚本 [`desktop/updater/update-mondchat.ps1`](../../desktop/updater/update-mondchat.ps1)，同时保留「更新 MondChat」快捷方式独立运行兼容）等待进程退出后执行。绿色包覆盖前先备份 `{app}`（严格排除 `{app}\MondChat\` 用户数据与 `updater\staging`），失败自动从备份回滚并记录 `last-result.json`、拉起 intact 原版，下次启动自动清理残留并向用户提示可重试。
  - PowerShell 5.1 约束：`.ps1` 须带 UTF-8 BOM；`Invoke-WebRequest` 读取 `octet-stream` 资产得到 `byte[]`，须先 UTF-8 解码再 `ConvertFrom-Json`；脚本入口在 PS <= 5 时必须先以纯 .NET 路径重置 `$env:PSModulePath` 为 `$PSHOME\Modules` 并用 .NET `SHA256` 校验，客户端拉起 `powershell.exe` 时剔除父进程 `PSModulePath`，避免从 PowerShell 7（`pwsh`）启动时继承的 Core 模块清单污染导致 `Get-FileHash` / `Expand-Archive` 自动加载失败。

### Jadekaninchen Windows 桌面端（Rust/Rune + Node Daemon）

由 [`release-jadekaninchen.yml`](../../.github/workflows/release-jadekaninchen.yml) 驱动，不抢占 MondChat 的 GitHub `Latest` 标记：

- **Canary 测试通道（`jadekaninchen-canary` 预发布）**：`CI` 在 `main` push 绿灯后，由 `detect` job 对比上次 `jadekaninchen-canary` 记录的 commit SHA，仅当 `apps/jadekaninchen/**` 或 `ws.proto` 改动时构建，产出 `Jadekaninchen-canary-win-x64.zip`、`Jadekaninchen-Setup-canary.exe`、`.sha256` 与 `latest.json`。
- **Stable 不可变归档（`jadekaninchen-v<X.Y.Z>`，`--latest=false`）**：推 Tag 触发，先跑完整无头类型检查/单测/自测，再经 `pack-win.mjs`、`generate-third-party-notices.mjs --check`、`smoke-package.mjs`、`build-installer.mjs`（Inno Setup 6，脚本位于 [`apps/jadekaninchen/apps/desktop/installer/setup.iss`](../../apps/jadekaninchen/apps/desktop/installer/setup.iss)，卸载只清 `{app}` 不碰用户数据目录）与 [`write-update-manifest.mjs`](../../apps/jadekaninchen/apps/desktop/scripts/write-update-manifest.mjs) 产出版本化 `.zip`、`.exe`、`.sha256` 与 `latest.json`。
- **Stable 固定指针（`jadekaninchen-latest` 预发布）**：每次 `stable` 发版或 `promote` 回滚时自动同步 `latest.json`（`url` / `installerUrl` 指向不可变 `jadekaninchen-v<X.Y.Z>` 资产，清单地址 `https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json` 兼容所有 `0.1.0+` 客户端）以及固定名 `Jadekaninchen-win.zip`、`Jadekaninchen-Setup.exe` 与对应 `.sha256`。
- **更新清单与原地更新**：保持**仅 semver**（不含 `build` 字段，忽略未知字段），包含 `schemaVersion: 1`、`product: "jadekaninchen"`、`channel`、`version`、`publishedAt`、`url`、`sha256`、`size`、`installerUrl`、`installerSha256`、`installerSize`、`releaseNotesUrl`。`shell/updater.rs`、`shell/updater_install.rs` 与 `shell/updater_sha256.rs`（纯 Rust 零额外依赖 FIPS 180-4 SHA-256）强制全链路 HTTPS 与 10 跳重定向上限，支持正式版（`jadekaninchen-latest`）与测试版（`jadekaninchen-canary`）通道切换，在应用内流式下载至 `{home}\updater\staging\*.part` 并实时推送字节/百分比进度、支持取消与重试、校验大小与 SHA-256（失败即删半成品绝不安装）。Windows 打包版与安装版校验通过后生成 UTF-8 BOM detached PowerShell helper 并优雅退出应用以先关停托管 Node daemon 释放文件锁：安装版（检测到 `unins000.exe` 且含 `installerUrl` + `installerSha256`）静默运行 Inno Setup 并自动重启；绿色便携包先备份 `{app}` 再替换、失败自动从备份回滚并拉回原版、全程不触碰 `{home}` 用户数据；启动时自动清理残留 staging 并回读 `last-result.json` 失败状态，同时在 UI 保留「前往下载」外链兜底。
- **许可与声明**：仓库根目录为 [`LICENSE`](../../LICENSE)（MIT，`Copyright (c) 2026 flssr`），`apps/jadekaninchen` 各 `package.json` 与 `apps/desktop/Cargo.toml` 均声明 `MIT`；所钉 `anomalyco/rune`（`c43facd477adbae0c5ea95717e046e9df0780620`）为 MIT（其中 `rune-svg` 为 `MIT AND BSD-3-Clause`，`rune-text-fonts` 为 `MIT AND OFL-1.1`），与 MIT 分发兼容。根目录 [`THIRD-PARTY-NOTICES.txt`](../../THIRD-PARTY-NOTICES.txt) 与包内同名文件由 `generate-third-party-notices.mjs` 汇总生成。

## 本地开发

前置 JDK 21、Docker Compose v2。

```powershell
.\backend\mvnw.cmd -f backend\pom.xml test
```

Biz 需要 PostgreSQL、Redis 与 `MONDCHAT_AUTH_JWT_SECRET`、`MONDCHAT_AGENT_KEY_PEPPER`。Dispatch 需要 Redis 与同一 JWT 密钥。接口测试由 Testcontainers 注入依赖地址，不依赖生产编排。

本地直接运行 Biz 不需要 SMTP：`MONDCHAT_MAIL_MODE` 默认 `log`，验证码只写日志；需要真实发信的自托管部署才需配置 `directmail` 与真实凭据。

Turms 已从仓库移除，旧 Turms 数据不迁移；PostgreSQL/Redis 数据卷保留。系统不包含 Pub/Sub、Streams、Transactional Outbox、持久通知队列、通知 ACK/重试、全局 `dispatch_id`、路由全库扫描、服务发现、全局锁或 mTLS。
