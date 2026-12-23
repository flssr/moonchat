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

[`ci.yml`](../../.github/workflows/ci.yml) 在 `pull_request`、`push` 到 `main` 与手动触发上运行 `test`、`frontend`、`jadekaninchen`（含 TS 测试、Rust Rune 桌面 `cargo fmt --all --check`、`cargo clippy --all-targets -- -D warnings` 与 `cargo build/test`）、`site`、`docs` 与 `guardrails` 校验；`desktop` 与 `jadekaninchen-release` 只在 `main` 或手动触发构建发布。`push` 到 `main` 的 CI 成功后，[`cd.yml`](../../.github/workflows/cd.yml) 由 `workflow_run` 监听 `CI` 的 `completed` 触发部署：仅当结论为 `success`、事件为 `push` 且 `head_branch` 为 `main` 时执行，PR 的 CI 通过不会触发生产部署；`workflow_dispatch` 保留手动应急触发，直接部署当前 ref。

部署 checkout 与镜像构建、上机 `MONDCHAT_BIZ_TAG` 统一使用 CI 的 `workflow_run.head_sha`（手动触发用 `github.sha`），不混用可能指向默认分支最新提交的 `GITHUB_SHA`。

1. 构建并推送 Biz、Dispatch 两个镜像的 `latest` 与提交 sha tag；部署时显式把 `MONDCHAT_BIZ_TAG` 设为本次提交的 sha，使两个容器使用同一版本，不靠 `latest` 隐式对齐。
2. 从 GitHub secrets 读取 OSS、MAIL 与 CAPTCHA 配置，SSH 把 `.env` 中缺失的 `MONDCHAT_OSS_*`、`MONDCHAT_MAIL_*`、`MONDCHAT_CAPTCHA_*` 追加进去：已有 key 不覆盖、其它行不动；改前备份 `.env.bak.<时间戳>`，改后 `chmod 600`；密钥只经 step env 与 stdin 传输，不进日志。MAIL 与 CAPTCHA 某个 secret 缺失时只跳过那个键，全部缺失时整步跳过。
3. 将最新 `compose.yaml` 复制到 `/opt/mondchat/compose.yaml`。
4. SSH 上机 `docker compose pull` 与 `docker compose up -d --wait --wait-timeout 300 --remove-orphans`。
5. 宿主轮询 Biz `/actuator/health` 与 Dispatch `/health`；`10511` 不发布宿主端口，也不需要宿主探测。两分钟内失败则部署失败。
6. 独立 prune job 在 `deploy` 成功后清理两个 GHCR 包，仅保留 `latest` 与最近 3 个 sha。

部署串行，不取消进行中的任务。回滚把 `MONDCHAT_BIZ_TAG` 改成目标 sha，再执行 `docker compose up -d`。

[`site.yml`](../../.github/workflows/site.yml) 同样由 `workflow_run` 等待 `CI` 在 `main` push 上成功，并 checkout 同一个 `head_sha`；仅当该提交相对父提交改动 `site/` 时才上传静态文件与冒烟，未改动时干净跳过；`workflow_dispatch` 强制部署当前 ref。

## 客户端更新通道

Windows 客户端不靠安装包升级：[`ci.yml`](../../.github/workflows/ci.yml) 的 `desktop` job 在 `main` 构建后把整份 `Release/` 打成 `MondChat-win.zip`，连同 `latest.json` 覆盖到 Release `preview`（该 job 需要 `contents: write`，用自带 `GITHUB_TOKEN`）。资产名固定，所以清单地址稳定：`https://github.com/flssr/moonchat/releases/download/preview/latest.json`。

- `latest.json` 字段：`version`（`desktop/pubspec.yaml` 的版本）、`build`（`GITHUB_RUN_NUMBER`）、`sha256`、`size`、`url`。
- 版本号按改动量进位：小改动第三位 +1（`1.1.1 → 1.1.2`），大改动第二位 +1（`1.1.2 → 1.2.0`），巨大改动第一位 +1（`1.2.0 → 2.0.0`）。客户端只比较 `build`，`version` 只给人看。
- 更新入口是 `{app}\updater\`：`update-mondchat.ps1` 取清单，`build` 大于本机 `build.txt` 才下载；校验 `sha256`；只关同目录的 `MondChat.exe`；`robocopy /E` 覆盖（不是 `/MIR`，绝不删除 `{app}\MondChat\` 里的账号缓存、会话与设置）；再重启。桌面与开始菜单的「更新 MondChat」就是它。
- `desktop/updater/` 是脚本唯一来源：`desktop/build.ps1` 与 `ci.yml` 都会把它复制进产物并写 `version.txt` / `build.txt`，所以整份 `Release/` 目录自带更新能力，解压即可用。
- 客户端内也有入口：设置 → 版本，显示当前版本与「检查更新 / 立即更新」。检查只读同一份清单（`desktop/lib/update_channel.dart` 定义接口，`desktop/lib/updater.dart` 实现）；点「立即更新」拉起同一个脚本后进程退出，脚本等它真的退出再覆盖并重启。
- 安装包只服务两件事：全新安装，以及旧更新器（下载安装包静默重装那版）迁移一次。用 `desktop\installer\build.ps1 -PayloadDir <CI 的 Release 产物> -Version <版本> -Build <build>` 出包（Inno Setup 6；payload 里混进本机 `MondChat\` 数据目录时脚本直接报错），产物 `MondChat-Setup-<版本>.exe` 用 `gh release upload preview` 传到同一个 release；卸载器是自绘的 `desktop\installer\uninstaller\uninstall.exe`（带 logo 与二次确认）。
- PowerShell 5.1 的两个硬约束：`.ps1` 必须带 UTF-8 BOM，否则中文按 ANSI 解析直接语法错；Release 资产按 `octet-stream` 下发，`Invoke-WebRequest` 的 `Content` 是 `byte[]`，要先按 UTF-8 解码再 `ConvertFrom-Json`。

Jadekaninchen（Rune 桌面端）使用独立更新通道，不抢占 `preview` 的 GitHub Latest 标记：

- [`ci.yml`](../../.github/workflows/ci.yml) 的 `jadekaninchen-release` job（`windows-latest`，仅 `main` push 或手动 `workflow_dispatch`，`permissions: contents: write`）先运行 `pnpm install --frozen-lockfile` 与 `pnpm run build:headless`（避免重复编译 debug Rust），再运行 `node apps/desktop/scripts/pack-win.mjs`（生成图标、暂存解引用 `node_modules` 与 Node `>= 22` 的 `node.exe`、生成 `THIRD-PARTY-NOTICES.txt`、编译 `cargo build --release`、校验资源布局并强制用 `tar.exe` 打出 `Jadekaninchen-win.zip`）。
- 打包后依次运行：第三方许可声明核对（仓库与打包产物一致，含 `node.exe` MIT 原文、实时 staged `node_modules` `license` 与 `Cargo.lock` 计数）、打包冒烟（`smoke-package.mjs`：无窗口运行 `Jadekaninchen.exe --scene overview --tree` 校验退出码 0 与非空 JSON，并拉起内置 `node.exe` + daemon 校验 `/api/health`、`/api/status` 鉴权、`daemon.pid` 不含令牌与 `/api/shutdown` 优雅退出）、清单生成（`write-update-manifest.mjs` 输出 `Jadekaninchen-win.zip.sha256` 与 `latest.json`）。
- 发布到预发布 Release `jadekaninchen-latest`（不存在时以 `--prerelease` 自动创建，随后 `gh release upload ... --clobber` 覆盖三份资产）；清单地址：`https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json`。
- 更新清单采用**仅 semver 契约**：字段为 `version`（来自锁步的 `apps/jadekaninchen/package.json`）、`sha256`、`size`、`url`（不含 `build`）。客户端只提示下载链接、不做原地静默替换，界面只展示版本号，因此移除 `shell/updater.rs` 中不可达的 `has_newer_build` 分支；仍强制 HTTPS 与 10 跳重定向上限，遇到包含未知 `build` 字段的旧清单也只会安全忽略。
- 许可与声明：仓库根目录为 [`LICENSE`](../../LICENSE)（MIT，`Copyright (c) 2026 flssr`），`apps/jadekaninchen` 各 `package.json` 与 `apps/desktop/Cargo.toml` 均声明 `MIT`；所钉 `anomalyco/rune`（`c43facd477adbae0c5ea95717e046e9df0780620`）为 MIT（其中 `rune-svg` 为 `MIT AND BSD-3-Clause`，`rune-text-fonts` 为 `MIT AND OFL-1.1`），与 MIT 分发兼容。根目录 [`THIRD-PARTY-NOTICES.txt`](../../THIRD-PARTY-NOTICES.txt) 与包内同名文件由 `generate-third-party-notices.mjs` 汇总生成。

## 本地开发

前置 JDK 21、Docker Compose v2。

```powershell
.\backend\mvnw.cmd -f backend\pom.xml test
```

Biz 需要 PostgreSQL、Redis 与 `MONDCHAT_AUTH_JWT_SECRET`、`MONDCHAT_AGENT_KEY_PEPPER`。Dispatch 需要 Redis 与同一 JWT 密钥。接口测试由 Testcontainers 注入依赖地址，不依赖生产编排。

本地直接运行 Biz 不需要 SMTP：`MONDCHAT_MAIL_MODE` 默认 `log`，验证码只写日志；只有生产 Compose 需要配 `directmail` 与真实凭据。

Turms 已从仓库与生产移除，旧 Turms 数据不迁移；CD 在部署前幂等清理旧 Turms 环境变量、容器、镜像与 Mongo 卷，PostgreSQL/Redis 数据卷保留。系统不包含 Pub/Sub、Streams、Transactional Outbox、持久通知队列、通知 ACK/重试、全局 `dispatch_id`、路由全库扫描、服务发现、全局锁或 mTLS。
