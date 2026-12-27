# 部署与运行

生产是单机 Docker Compose 加宿主机 1Panel OpenResty。仓库编排为 [`infra/prod/compose.yaml`](../../infra/prod/compose.yaml)。Biz 与 Dispatch 使用同一仓库版本成对发布，不做新旧版本滚动兼容矩阵。

## 部署单元

两个可执行 jar、两个进程、两个镜像；同机 Compose 与 PostgreSQL、Redis 共四个常驻容器。

| 容器 | 宿主端口 | 用途 |
| --- | --- | --- |
| `postgres` | 无 | 业务与消息真相 |
| `redis` | 无 | 路由/账号索引与 Biz 限流；同用 DB0，key 前缀隔离；`mem_limit: 256m`，`--maxmemory 192mb --maxmemory-policy noeviction` |
| `mondchat-biz` | `127.0.0.1:8080` | Spring MVC REST、PG、提交后通知 |
| `mondchat-dispatch` | `127.0.0.1:10510` | WS 接入；gRPC `10511` 仅在 Compose 内网 |

- `10511` 与 Redis 不发布宿主机端口。
- `10510` 仅绑定宿主机回环，由 OpenResty 代理 `/im`。
- 两个服务可独立启动、重启；同一版本成对发布。
- 日志使用每容器 `3 × 10MB` json-file。
- Biz 容器健康检查使用 Actuator；Dispatch 在已发布的 `10510` 上提供只读 `/health`，容器探针与宿主 CD 都用它，不依赖 Alpine `nc`，也不探内网 `10511`。`/health` 不是业务接口。Biz 的 readiness 不依赖 OSS：内置头像同步在后台虚拟线程执行，对象存储挂住也不会拖慢启动。

## 环境变量

服务器 `/opt/mondchat/.env`（CD 只追加缺失的 `MONDCHAT_OSS_*`、`MONDCHAT_MAIL_*` 与 `MONDCHAT_CAPTCHA_*`，不覆盖已有值）：

| 变量 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | PG 与 Biz 连接密码 |
| `MONDCHAT_AUTH_JWT_SECRET` | Biz 登录与 Dispatch WS 验签的 HMAC256 密钥，至少 32 字节，无默认值 |
| `MONDCHAT_AUTH_ISSUER` / `MONDCHAT_AUTH_AUDIENCE` | 可选，两端必须一致；默认 `mondchat` / `mondchat-client` |
| `MONDCHAT_AGENT_KEY_PEPPER` | agent 账号密钥 pepper，无默认值 |
| `MONDCHAT_OSS_ACCESS_KEY_ID` / `MONDCHAT_OSS_ACCESS_KEY_SECRET` | 私有 OSS 桶 AK/SK 首选；本地用户级 `OSS_*` 不会盖过 `.env` |
| `MONDCHAT_OSS_BUCKET` / `MONDCHAT_OSS_ENDPOINT` | 可选；默认 `moonchat-flssr` / `https://oss-cn-beijing.aliyuncs.com` |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` / `OSS_BUCKET` / `OSS_ENDPOINT` | 兼容旧名；`MONDCHAT_OSS_*` 存在时优先 |
| `MONDCHAT_MAIL_MODE` | 注册验证码发信模式：`log`（默认，只写日志）或 `directmail`（阿里云 DirectMail SMTP）；生产必须是 `directmail` |
| `MONDCHAT_MAIL_HOST` / `MONDCHAT_MAIL_PORT` | DirectMail 固定 `smtpdm.aliyun.com` / `465`（SSL）；默认值已写在编排里 |
| `MONDCHAT_MAIL_USERNAME` / `MONDCHAT_MAIL_PASSWORD` | 登录的发信地址（如 `noreply@mondchat.com`）与该地址的 SMTP 密码 |
| `MONDCHAT_MAIL_FROM` | 发件人；必须就是上面的发信地址本身，带显示名会被 DirectMail 以 535 拒绝 |
| `MAIL_MODE` / `MAIL_HOST` / `MAIL_PORT` / `MAIL_USERNAME` / `MAIL_PASSWORD` / `MAIL_FROM` | 兼容旧名；`MONDCHAT_MAIL_*` 未设置或为空时由生产 Compose 映射，直接跑 Biz 不认这组旧名 |
| `MONDCHAT_BIZ_IMAGE` | Biz 镜像全名 |
| `MONDCHAT_BIZ_TAG` | 同一版本 tag，默认 `latest`；Biz 与 Dispatch 共用 |
| `MONDCHAT_DISPATCH_IMAGE` | Dispatch 镜像全名 |
| `MONDCHAT_DISPATCH_GATEWAY_URL` | 客户端入口，例如 `wss://api.mondchat.com/im` |
| `MONDCHAT_CAPTCHA_PREFIX` / `MONDCHAT_CAPTCHA_EKEY` / `MONDCHAT_CAPTCHA_SCENE_ID` | 阿里云验证码 2.0 场景配置；缺省不阻塞启动，发码接口回 `503 captcha_unavailable` |
| `MONDCHAT_CAPTCHA_AK_ID` / `MONDCHAT_CAPTCHA_AK_SECRET` | 服务端调用 `VerifyIntelligentCaptcha` 的 RAM AK/SK；缺省回 `503 captcha_unavailable` |
| `MONDCHAT_LIMIT_EMAIL_CODE_COOLDOWN_SECONDS` / `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_EMAIL` / `MONDCHAT_LIMIT_EMAIL_CODE_PER_HOUR_PER_IP` | 可选；注册发码限频，默认 `60` 秒、`5` 次/邮箱/小时、`20` 次/IP/小时 |

Compose 为 Biz 配置 `MONDCHAT_DISPATCH_TARGETS=mondchat-dispatch:10511`，与 Dispatch 路由中的 `grpc_target` 完全一致。Biz 与 Dispatch 必须使用同一个 Redis 逻辑库（DB0）才能查到路由；路由、限流、去重与授权正向缓存（`mondchat:authz:v1:*`）key 前缀不同，互不覆盖。

头像与表情使用私有 OSS 桶：AK/SK 只从环境变量读，桶 ACL 保持私有，读取由 Biz 代理。缺少 AK/SK 时 Biz 仍能启动，只有图片上传/读取接口回 `upstream_unavailable`。桶的 CORS、预签名与对象 key 规则见[图片与表情](backend/media.md)。

CD 用仓库 secrets `MONDCHAT_OSS_ACCESS_KEY_ID`、`MONDCHAT_OSS_ACCESS_KEY_SECRET` 补齐服务器 `.env`；可选 `MONDCHAT_OSS_BUCKET`、`MONDCHAT_OSS_ENDPOINT`，secret 未设置时分别写默认 `moonchat-flssr` 与 `https://oss-cn-beijing.aliyuncs.com`。AK/SK secret 缺失时跳过补齐，部署继续，图片接口仍回 `503 upstream_unavailable`。

生产编排对四个 `MONDCHAT_OSS_*` 做嵌套回退（如 `${MONDCHAT_OSS_ACCESS_KEY_ID:-${OSS_ACCESS_KEY_ID:-}}`）：服务器 `.env` 只写旧名 `OSS_*` 也能进 Biz，不会被「变量存在但为空」遮蔽。

注册邮箱验证码走同一套管道：编排把六个 `MONDCHAT_MAIL_*` 以嵌套回退传入 Biz（如 `${MONDCHAT_MAIL_HOST:-${MAIL_HOST:-smtpdm.aliyun.com}}`），`mode` 缺省 `log`，`host` / `port` 缺省 `smtpdm.aliyun.com` / `465`。`mode=log` 只把验证码写日志，注册仍能完成但不发信；**生产必须是 `directmail`，否则注册用户收不到验证码**。

阿里云侧已就绪：发信域名 `mondchat.com` 已验证，发信地址 `noreply@mondchat.com` 已建好并单独设了 SMTP 密码。DirectMail 硬性要求 `MONDCHAT_MAIL_FROM` 就是登录的发信地址本身（`noreply@mondchat.com`）；写成带显示名的 `MoonChat <noreply@mondchat.com>` 会被 535 拒绝，这一点已实测。SMTP 凭据缺失或错误时 Biz 照常启动，发码接口回 `503 mail_send_failed`，启动日志不打印密码。

CD 用仓库 secrets `MONDCHAT_MAIL_MODE`、`MONDCHAT_MAIL_HOST`、`MONDCHAT_MAIL_PORT`、`MONDCHAT_MAIL_USERNAME`、`MONDCHAT_MAIL_PASSWORD`、`MONDCHAT_MAIL_FROM` 补齐服务器 `.env`。只追加缺失的键：某个 secret 没配就跳过对应键并打印提示，六个都没配时整步跳过，都不让部署失败。注意 CD 不覆盖已有键，服务器上已有的空值或旧值（例如早先写入的 `MONDCHAT_MAIL_MODE=log`）需要人工改成生产值。

注册发信的配置管道必须与注册验证码业务代码同批或更早上线：业务代码先上而管道没到位时 `mode` 会停在 `log`，注册流程看似正常但用户收不到验证码；管道先上、业务代码未上时这些变量只是闲置。上线后先用真实邮箱跑一次注册，确认能收到 `noreply@mondchat.com` 的验证码。

注册人机验证（阿里云验证码 2.0）走同样的 CD 补齐管道：从仓库 secrets `MONDCHAT_CAPTCHA_PREFIX`、`MONDCHAT_CAPTCHA_EKEY`、`MONDCHAT_CAPTCHA_SCENE_ID`、`MONDCHAT_CAPTCHA_AK_ID`、`MONDCHAT_CAPTCHA_AK_SECRET` 追加服务器 `.env` 中缺失的键，已有键不覆盖；单个 secret 缺失跳过并提示，均缺失时整步跳过，不阻塞部署。`MONDCHAT_CAPTCHA_REGION` 与 `MONDCHAT_CAPTCHA_ENDPOINT` 由编排默认值（`cn` / `captcha.cn-shanghai.aliyuncs.com`）兜底，仅在配置了同名 secret 时才写入 `.env`。`MONDCHAT_LIMIT_EMAIL_CODE_*` 与 `MONDCHAT_MAIL_CODE_*` 均有安全默认值，不经 CD 写入。

## OpenResty

站点 `api.mondchat.com` 保留两个 location：

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location /im {
    proxy_pass http://127.0.0.1:10510;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```

`/api/` 必须保留前缀。生产不开 CORS。浏览器与命令行 WebSocket 握手使用 HTTP/1.1；站点开 h2 时探测加 `--http1.1`。

## 持续交付

仓库将持续验证、后端部署、官网部署与两端桌面发布拆分为 5 条独立流水线，避免校验与发包互相阻塞：

- [`ci.yml`](../../.github/workflows/ci.yml)（只读权限 `contents: read`）在 `pull_request`、`push` 到 `main` 与手动触发上运行 `test`、`frontend`、`jadekaninchen`、`site`、`docs` 与 `guardrails` 校验，不负责桌面打包或写 Release。
- [`cd.yml`](../../.github/workflows/cd.yml) 由 `workflow_run` 监听 `CI` 在 `main` push 上 `success` 触发后端部署（PR 通过不触发）；部署前先读取服务器 `/opt/mondchat/.deployed-sha` 并对比与本次 `head_sha` 之间是否改动 `backend/` 或 `infra/prod/`，未改动时跳过构建与重启。`workflow_dispatch` 支持强制部署当前 ref，或填写 `target_sha`（40 位小写 commit SHA）跳过构建并直接回滚到已有 GHCR 镜像。
- [`site.yml`](../../.github/workflows/site.yml) 同样监听 `CI` 在 `main` push 上 `success`，checkout 同一个 `head_sha`；仅当该提交相对父提交改动 `site/` 时才上传静态文件与冒烟，`workflow_dispatch` 强制部署当前 ref。
- [`release-mondchat.yml`](../../.github/workflows/release-mondchat.yml) 与 [`release-jadekaninchen.yml`](../../.github/workflows/release-jadekaninchen.yml) 各自独立负责对应 Windows 客户端的测试版（canary）与正式版（stable）发布。

后端部署 checkout 与镜像构建、上机 `MONDCHAT_BIZ_TAG` 统一使用 CI 的 `workflow_run.head_sha`（手动触发用 `target_sha` 或 `github.sha`），不混用可能指向默认分支最新提交的 `GITHUB_SHA`。

1. 构建并推送 Biz、Dispatch 两个镜像的 `latest` 与提交 sha tag（`target_sha` 回滚模式跳过此步）；部署时显式把 `MONDCHAT_BIZ_TAG` 设为目标 sha，使两个容器使用同一版本，不靠 `latest` 隐式对齐。
2. 从 GitHub secrets 读取 OSS、MAIL 与 CAPTCHA 配置，SSH 把 `.env` 中缺失的 `MONDCHAT_OSS_*`、`MONDCHAT_MAIL_*`、`MONDCHAT_CAPTCHA_*` 追加进去：已有 key 不覆盖、其它行不动；改前备份 `.env.bak.<时间戳>`，改后 `chmod 600`；密钥只经 step env 与 stdin 传输，不进日志。MAIL 与 CAPTCHA 某个 secret 缺失时只跳过那个键，全部缺失时整步跳过。
3. 将目标提交对应的 `compose.yaml` 复制到 `/opt/mondchat/compose.yaml`。
4. SSH 上机 `docker compose pull` 与 `docker compose up -d --wait --wait-timeout 300 --remove-orphans`。
5. 宿主轮询 Biz `/actuator/health` 与 Dispatch `/health`；`10511` 不发布宿主端口，也不需要宿主探测。两分钟内失败则部署失败。健康检查通过后将当前 sha 写入 `/opt/mondchat/.deployed-sha`。
6. 独立 prune job 在实际推送新镜像并部署成功后清理两个 GHCR 包，保留 `latest` 与最近 10 个 sha。

部署串行，不取消进行中的任务。回滚可通过 `cd.yml` 的 `workflow_dispatch` 传入 `target_sha`，或在宿主机把 `MONDCHAT_BIZ_TAG` 改成目标 sha 再执行 `docker compose up -d`。

## 客户端发布与更新通道

两端桌面客户端使用**独立语义化版本线**与**双轨通道（`canary` 测试版 + `stable` 不可变正式归档 + 固定指针通道）**，均仅托管于 GitHub Releases，且每个版本同时产出绿色压缩包（`.zip`）、Inno Setup 6 安装程序（`.exe`）、`.sha256` 校验和与统一 Schema v1 的 `latest.json`。

### 发版与回滚流程

- 本地准备正式版使用 [`.github/scripts/release.mjs`](../../.github/scripts/release.mjs)：
  - `node .github/scripts/release.mjs mondchat <X.Y.Z>`：校验工作区干净且位于 `main`，更新 `desktop/pubspec.yaml`（`version: <X.Y.Z>+<buildCode>`），创建提交与注释 Tag `mondchat-v<X.Y.Z>`（不自动推送）。
  - `node .github/scripts/release.mjs jadekaninchen <X.Y.Z>`：同步更新 6 个 `package.json`、`apps/desktop/Cargo.toml` 与 `Cargo.lock` 的本地包版本，创建提交与注释 Tag `jadekaninchen-v<X.Y.Z>`。
- 推送 `git push origin main --follow-tags` 后，对应 Release Workflow 在 `detect` job（Ubuntu）先校验 Tag 与源码版本号严格一致，再启动 `windows-latest` 构建、打包与发布。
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
  - PowerShell 5.1 约束：`.ps1` 须带 UTF-8 BOM；`Invoke-WebRequest` 读取 `octet-stream` 资产得到 `byte[]`，须先 UTF-8 解码再 `ConvertFrom-Json`。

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

本地直接运行 Biz 不需要 SMTP：`MONDCHAT_MAIL_MODE` 默认 `log`，验证码只写日志；只有生产 Compose 需要配 `directmail` 与真实凭据。

Turms 已从仓库与生产移除，旧 Turms 数据不迁移；CD 在部署前幂等清理旧 Turms 环境变量、容器、镜像与 Mongo 卷，PostgreSQL/Redis 数据卷保留。系统不包含 Pub/Sub、Streams、Transactional Outbox、持久通知队列、通知 ACK/重试、全局 `dispatch_id`、路由全库扫描、服务发现、全局锁或 mTLS。
