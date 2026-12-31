# 图片与表情

## 确认 agent 账号可上传自定义头像

2027-01-01 04:58 CST   [2026-12-31 20:58 UTC]

**决策**：上传分支保持对账号类型无限制，平台内置头像仍按 `account.type` 隔离；补充 `AvatarUploadApiTest` 覆盖 agent 账号的 `upload-ticket` → 确认落库 → `GET /api/accounts/{id}/avatar` 返回字节，以及切回 agent 内置头像后的旧对象清理与读取。

**原因**：客户端此前按类型隐藏上传入口并误以为服务端会拒绝 agent；核对 `AccountServiceImpl` 与 `ImageRules` 后确认只有内置头像按类型校验，用回归测试锁住该行为。

## OSS 客户端超时与重试调宽

2027-01-01 03:43 CST   [2026-12-31 19:43 UTC]

**决策**：`OssObjectStorage` 客户端参数调整为连接超时 3s、读超时 15s、失败重试 2 次；对象不存在返回 `null` 与失败回 `503 upstream_unavailable` 的语义不变。

**原因**：生产 Biz 在新加坡、OSS 桶在 `oss-cn-beijing`，跨境链路偶发 5–20 秒抖动，旧的连接 2s/读 5s/重试 1 次于 5 秒即返回 503 造成误报。调宽后仍保持在客户端 20 秒超时以内，不做缓存或迁移 bucket。

## 平台自带 16 个 Jadekaninchen 表情

2026-12-26 23:12 CET   [2026-12-26 22:12 UTC]

**决策**：`GET /api/sticker-packs` 在个人包之后固定追加只读包 `Jadekaninchen`（`pack_id = 0`），`GET /api/stickers/{stickerId}` 先查内置清单。图片随 Biz 打包在类路径，由 `BuiltinStickers` 从内存返回；列表 `ETag` 混入内置包版本。不给每个账号写库，不新增字段或迁移。

**原因**：默认表情要对新老账号同时生效，按账号落库需要回填且用户删除后无法统一更新；放在服务端下发，收发双方和尚未升级的客户端都能显示。图片只有约 2MB，直接随包发布，不依赖 OSS 是否可用。追加在末尾是为了让旧客户端的管理弹窗仍默认选中可编辑的个人包。

## OSS 超时重试、内置头像后台同步与确认接口重算摘要

2026-12-11 15:47 CET   [2026-12-11 14:47 UTC]

**决策**：
1. `OssObjectStorage` 显式设置连接超时 2s、读超时 5s、失败重试 1 次；对象不存在仍返回 `null`，超时/不可达统一回 `503 upstream_unavailable`，不再拖到客户端 20 秒超时。
2. `BuiltinAvatarInitializer` 的启动同步改到后台虚拟线程，`ApplicationRunner` 立即返回；readiness 不再依赖 OSS，同步失败只记告警。
3. 头像与表情的确认接口在 `HEAD` 校验大小/类型后从 OSS 读回内容重算 SHA-256，与内容寻址 key（及请求声明）不一致回 `400 content_mismatch` 并清理无引用对象；去重仍以 key + HEAD 为准，但「跳过 PUT」不再能绕过内容校验。

**原因**：生产实测跨境链路到 OSS 会随机挂死，`upload-ticket` 的同步 `HEAD` 把客户端拖满 20 秒并误报「连不上服务器」；同一问题让启动同步卡住 readiness，容器被误判 unhealthy。确认接口原先完全信任客户端声明的 SHA-256，伪造摘要可借用同包对象；图片上限只有 2MB/1MB，读回重算成本可接受。

## 表情包支持重命名

2026-12-11 15:25 CET   [2026-12-11 14:25 UTC]

**决策**：新增 `PATCH /api/sticker-packs/{packId}`，请求体只有 `name`（trim，1–20 字符，规则与建包一致），成功 `204` 并在响应头返回最新 `ETag`；归属校验复用 `ownedPack`，非包主或已软删返回 `404 not_found`。

**原因**：管理面板要能整理包名，客户端不必为了改名删包重传；沿用建包的校验与 ETag 版本语义，列表仍靠同一份指纹刷新，不新增第二套版本。

## 图片条件请求按内容寻址 key 提前返回 304

2026-12-10 15:45 CST   [2026-12-10 07:45 UTC]

**决策**：抽取 `MediaEtags` 统一 ETag 生成与 `If-None-Match` 解析，只剥弱前缀与首尾成对引号。头像与表情读取接口先由内容寻址 key 里的 SHA-256 生成强 ETag，命中条件请求时直接 `304`，不再从 OSS `read` 对象；平台内置头像不是内容寻址，仍按读取字节计算。`AccountService.avatarImage` 与 `StickerService.stickerImage` 改为返回带 `notModified` 的结果记录。

**原因**：原实现先下载完整对象再算 SHA-256，304 只节省了客户端流量，服务端仍每次传输并哈希最多 2MB/1MB。内容寻址 key 在上传确认时已与声明的 SHA-256 绑定，直接用 key 摘要即可保持同一 ETag 语义；共享解析器同时修掉 `replace("\"", "")` 会把畸形头折叠成合法摘要的误匹配。

## OSS endpoint 归一化与可用性日志

2026-12-10 02:15 CST   [2026-12-09 18:15 UTC]

**决策**：`OssProperties` 对 `MONDCHAT_OSS_ENDPOINT` 做归一化：空白用默认的私有 OSS endpoint（`<oss-endpoint>`），缺 `http://` / `https://` 时补 `https://`，去掉结尾 `/`。`OssObjectStorage` 启动时记录 OSS 已启用/未启用（含 bucket 与归一化后的 endpoint），操作失败时记录异常类型与 message，均不记录 AK/SK、预签名 URL 或图片内容。新增 `OssPropertiesTest` 覆盖 endpoint 输入。

**原因**：部署记录里出现过 `<oss-endpoint>` 这种不带 scheme 的写法；阿里云 OSS SDK 会把它原样拼进预签名 URL，客户端拿到不可用的地址。上传票据会先 `HEAD`，OSS 报错原先被 `unavailable` 吞掉，线上只剩 503 没有线索；启动日志能直接区分「没配 AK/SK」与「OSS 侧报错」。

## 图片体系第二批次优化：SHA-256 去重、限流、内置头像入桶与 ETag 懒拉取

2026-12-10 01:15 CST   [2026-12-09 17:15 UTC]

**决策**：
1. 头像与表情对象 key 改为按 SHA-256 内容寻址（`avatars/{accountId}/{sha256}.{ext}`、`stickers/{packId}/{sha256}.{ext}`）；`upload-ticket` 接收 `content_sha256`，`HEAD` 命中且大小/类型一致直接返回 `already_exists: true` 跳过直传；确认接口再次 `HEAD` 核对大小/类型并与声明一致；对象删除按引用计数（含表情软删记录），仅归零时删除，内置头像永不删除。新增 `V13__media_optimizations.sql` 迁移既有内置头像 key 并建 `sticker_object_key_idx`。
2. 新增 `MediaUploadRateLimiter`（Redis Lua 原子 1 分钟固定窗口，按账号限频，默认 `60` 次/分钟，`429 rate_limited`），覆盖头像与表情 `upload-ticket` 及表情确认落库。
3. 平台内置 9 张头像并入私有 OSS（`avatars/builtin/human-1..6.webp`、`agent-1..3.webp`），通过 `BuiltinAvatarInitializer` 启动期幂等同步（`HEAD` 存在即跳过），`GET /api/accounts/{id}/avatar` 统一代理返回字节；首字头像（`null`）保持客户端本地生成不入库。
4. `GET /api/sticker-packs` 采用标准 HTTP `ETag` / `If-None-Match`（`304 Not Modified`）版本语义，由单条 SQL 聚合账号包/表情状态指纹计算，增删接口在响应头回传最新 `ETag`。

**原因**：
1. 按账号/包隔离的内容寻址避免重复上传产生冗余对象，同时不跨账号共享 key、不扩大读权限；引用计数防止软删历史表情或多条引用被误删。
2. 沿用 `AccountDeletionRateLimiter` 同一套 Redis Lua 固定窗口与 `rate_limited` 错误码，防止刷预签名与 OSS 元数据请求。
3. 启动期安全初始化把 9 张轻量 WebP（合计 ~41KB）随 Biz 打包，部署新环境或新桶零人工脚本操作，未配 OSS 或暂时不可用时自动降级不阻断启动；旧短名保留归一化兼容保证灰度平滑。
4. 相比 `since` 时间戳，`ETag` / `304` 原生覆盖软删（无需额外回传 tombstone 列表）且避免时钟回拨与同毫秒写漏检，单条索引聚合即可在未变化时零列表查询返回 `304`。

## OSS 变量改用 MONDCHAT_ 前缀

2026-12-10 00:17 CST   [2026-12-09 16:17 UTC]

**决策**：OSS 配置优先读 `MONDCHAT_OSS_ACCESS_KEY_ID` / `MONDCHAT_OSS_ACCESS_KEY_SECRET` / `MONDCHAT_OSS_BUCKET` / `MONDCHAT_OSS_ENDPOINT`，`OSS_*` 只作兼容回退；本地 `.env` 使用 `MONDCHAT_OSS_*`。

**原因**：这台机器上有别的项目在用的用户级 `OSS_*` 环境变量，进程环境优先级高于工作区 `.env`，导致本地跑起来拿到失效 AK。改用仓库既有的 `MONDCHAT_*` 前缀后，专属变量不会与用户级 `OSS_*` 冲突，`.env` 里的值能稳定生效；保留 `OSS_*` 回退让已有部署不必一次性改名。

## 私有 OSS 与预签名上传

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：头像与表情统一存阿里云 OSS 私有桶 `<private-oss-bucket>`（华北2）。上传由 Biz 签发一次性预签名 PUT，客户端直传；读取由 Biz 代理 `GET /api/accounts/{accountId}/avatar` 与 `GET /api/stickers/{stickerId}`，按登录态鉴权后返回字节。AK/SK 只从 `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` 读，没有默认值。

**原因**：桶必须私有，不能生成永久公开 URL；预签名 PUT 让 1–2MB 的图片不经过 Biz 请求体，避免占用业务线程与内存。读取走代理而不是预签名 GET，是因为列表里会同时出现很多头像，短期 URL 会频繁过期并让客户端图片缓存按 URL 反复失效；代理只要求登录，客户端可以用稳定 URL + 对象 key 做缓存失效。缺少 AK/SK 时应用仍启动，只有图片接口返回 `upstream_unavailable`，本地开发不被 OSS 卡住。

## 头像复用 account_info.avatar

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：上传头像的对象 key 仍写入 `account_info.avatar`，与平台内置 key 共用一列；不新增 URL 列，也不建图片表。头像上限 2MB，只收 jpg/png/webp。换头像或清空时，旧上传对象在事务提交后尽力删除。

**原因**：`avatar` 本来就是“头像的稳定标识”，内置 key 与对象 key 只是两种取值；复用列让登录、好友、群成员等既有读接口自动带上头像，不需要改一圈 DTO。旧对象删除放在提交后，保证头像落库结果不被 OSS 失败改写；未确认的上传会留下孤立对象，当前不做周期性清理。

## 表情包软删与文本标记

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：新增 `sticker_pack` 与 `sticker` 两张表，`sticker_id` 为 UUID 文本，对象 key 固定 `stickers/{packId}/{stickerId}.{ext}`。删除包/表情用软删（`deleted_at`），对象保留；发送表情仍走现有消息接口，正文是 `[sticker:{stickerId}]`。

**原因**：消息历史是核心真相，硬删表情会让已经发出的消息变成坏图；软删只影响管理面板，接收人仍能按 id 取图。不新增消息类型或 WS 字段，是为了把本次改动限制在图片能力内，避免同时改消息协议、Protobuf 与所有客户端；标记只匹配整条正文，普通文本不会被误渲染。每个账号最多 20 个包、每包 100 个表情，挡住无界增长。
