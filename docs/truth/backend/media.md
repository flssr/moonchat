# 图片与表情

头像上传、平台内置默认头像与个人表情包共用一套私有 OSS 桶。桶 ACL 保持私有，客户端拿不到长期地址，也不能直接把对象 key 当公开 URL 用；上传用后端签发的一次性预签名 PUT（按 SHA-256 内容寻址去重），读取统一由 Biz 代理并按登录态鉴权。

## OSS 与限流配置

| 变量 | 必填 | 默认 | 用途 |
| --- | --- | --- | --- |
| `MONDCHAT_OSS_ACCESS_KEY_ID` | 是 | 无 | 首选 AK；只从环境变量读 |
| `MONDCHAT_OSS_ACCESS_KEY_SECRET` | 是 | 无 | 首选 SK；不得写进代码、配置模板、测试或日志 |
| `MONDCHAT_OSS_BUCKET` | 是 | 无 | 私有桶名，无默认值 |
| `MONDCHAT_OSS_ENDPOINT` | 是 | 无 | OSS 端点，无默认值；按部署地域显式提供 |
| `MONDCHAT_OSS_INIT_BUILTIN_AVATARS` | 否 | `true` | 启动时是否幂等同步 9 张平台内置头像到桶 |
| `MONDCHAT_LIMIT_MEDIA_UPLOAD_PER_MINUTE` | 否 | `60` | 头像/表情上传签发与确认的按账号每分钟限流上限 |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` / `OSS_BUCKET` / `OSS_ENDPOINT` | 兼容回退 | 同上 | 旧名；`MONDCHAT_OSS_*` 存在时优先 |

`application.yml` 的 `mondchat.oss.*` 先读 `MONDCHAT_OSS_*`，再回退 `OSS_*`。本机可能有用户级 `OSS_*` 环境变量（例如别的项目在用），它会盖过工作区 `.env` 的同名项；所以本地 `.env` 使用 `MONDCHAT_OSS_*`，不要依赖 `OSS_*`。自托管编排在注入前先做同样的嵌套回退（`MONDCHAT_OSS_*` 为空时取 `OSS_*`），避免未设置的变量以空串进入进程后遮蔽回退；凭据、桶名与端点均无默认值。`MONDCHAT_OSS_ENDPOINT` 可以只写主机名：启动时缺 `http://` / `https://` 会自动补 `https://`，结尾 `/` 会被去掉。缺少 OSS 配置（AK/SK、bucket 或 endpoint）时应用照常启动并跳过内置头像初始化，只有需要对象存储的接口返回 `503 upstream_unavailable`；文字消息等其它功能不受影响。预签名 PUT 默认 10 分钟过期，key 与 `Content-Type` 都参与签名；所有文件上限均在 2MB 以内，不做分片上传。

OSS 客户端显式设置连接超时 `3s`、读超时 `15s`、失败重试 `2` 次：跨境链路偶发 5–20 秒慢时由 Biz 兜底重试并回 `503 upstream_unavailable`，整体仍保持在客户端 20 秒超时以内，不让 `upload-ticket` 拖到客户端超时后误报「连不上服务器」。对象不存在与超时/不可达分开处理：前者返回 `null`（继续走正常「未上传」分支），后者回 503。

### 上传限流

`MediaUploadRateLimiter` 使用 Redis Lua 原子自增与 1 分钟固定窗口（key 前缀 `mondchat:ratelimit:media-upload:{accountId}`，所有账号来源生效，默认 `60` 次/分钟）。作用于：

- `POST /api/accounts/me/avatar/upload-ticket`
- `POST /api/sticker-packs/{packId}/stickers/upload-ticket`
- `POST /api/sticker-packs/{packId}/stickers`

超限时返回 `429 rate_limited`，与账号级/会话级/注销限流桶使用同一套错误码。

## 头像

真人账号与 agent 账号都可以选择平台内置头像或上传自己的自定义头像；平台内置头像选择时按 `account.type` 隔离（见[身份与账号](identity.md#资料)），上传分支只校验内容寻址 key 属于本人账号，不按账号类型限制。

### 平台内置头像与首字头像

- 平台内置 9 张默认头像（真人 6 张 `avatars/builtin/human-1.webp`…`human-6.webp`，agent 3 张 `avatars/builtin/agent-1.webp`…`agent-3.webp`）作为私有对象存入 OSS 桶，选择时按 `account.type` 校验；兼容旧客户端短名（`female_01`…`agent_gold`），落库与响应统一归一化为 `avatars/builtin/{type}-{n}.webp`。
- `BuiltinAvatarInitializer` 在 `mondchat-biz` 启动时幂等同步这 9 张打包在类路径下的 WebP：逐张 `HEAD`，已存在即跳过，不存在才 `PUT`。同步跑在独立虚拟线程里，`ApplicationRunner` 立即返回，OSS 挂住也不会拖住 readiness；未配置 OSS 或 OSS 暂不可用时仅记告警，不阻塞启动。
- **平台内置头像对象永不删除**（业务层、引用清理与 `OssObjectStorage.delete` 三重拦截）。
- `account_info.avatar = null` 表示按账号 id 在客户端本地生成的「首字头像」，不入库、不存桶。

### 用户上传头像与 SHA-256 去重

1. 客户端选图后在本地居中裁成 512×512 并编码 WebP（质量 80；若仍超限降尺寸降质重试一次，仍超按 `file_too_large` 拒绝），对最终字节计算小写 64 位 SHA-256。
2. 调 `POST /api/accounts/me/avatar/upload-ticket`，请求体是 `content_type`、`size_bytes` 与 `content_sha256`。
3. 后端限流与校验通过后生成内容寻址 key：`avatars/{accountId}/{sha256}.{ext}`，先对 OSS 做 `HEAD`：
   - 命中且 `Content-Type`、`Content-Length` 与本次声明一致：返回 `already_exists: true`、`upload_url: null`、`expires_at: null`，客户端跳过 `PUT` 直接复用已有对象。
   - 未命中：签发一次性预签名 PUT（`already_exists: false`），客户端带同一 `Content-Type` 直传。
4. 确认落库调 `PUT /api/accounts/me/avatar`，携带 `avatar` 及可选校验字段 `content_sha256`、`content_type`、`size_bytes`。后端校验 key 归属本人、声明字段与 key 一致，并再次 `HEAD` 校验对象存在、大小在 2MB 内且与声明一致、内容类型与扩展名一致；随后从 OSS 读回内容重算 SHA-256，与 key（及声明）不一致回 `400 content_mismatch` 并清理无引用对象，一致才写入 `account_info.avatar`。

旧头像清理：换头像、清空或注销账号时，仅当旧对象是用户上传头像（非内置）且在事务提交后 `account_info` 中引用计数为 `0` 时，才尽力删除 OSS 对象；删除失败只记日志，不回滚已提交事务。校验失败时清理无效上传也同样先判引用计数，不误删已有引用。

### 读取

`GET /api/accounts/{accountId}/avatar` 要求登录，对用户上传头像与平台内置头像走同一条鉴权代理路径返回字节；首字头像（`null`）与不存在对象回 `404 not_found`；响应带强 `ETag`：上传头像直接取内容寻址 key 里的 SHA-256，平台内置头像读字节后计算。`If-None-Match` 命中时在读取 OSS 对象之前返回 `304`，带 `?v={key}` 版本参数时返回 `Cache-Control: private, max-age=31536000, immutable`（不带版本号时回退 `private, max-age=3600`）。桌面客户端对平台内置 9 张头像直接渲染随包资源，用户上传头像按 `accountId + avatarKey` 持久化缓存到本地磁盘。

## 表情包

| 路由 | 作用 |
| --- | --- |
| `GET /api/sticker-packs` | 我的表情包与其中已启用的表情；支持 `ETag` / `If-None-Match` 条件请求（未变化回 `304 Not Modified`） |
| `POST /api/sticker-packs` | 新建包，名字 1–20 字符；响应头带最新 `ETag` |
| `PATCH /api/sticker-packs/{packId}` | 重命名包，名字规则同新建；只有包主能改，响应头带最新 `ETag` |
| `DELETE /api/sticker-packs/{packId}` | 软删包；响应头带最新 `ETag` |
| `POST /api/sticker-packs/{packId}/stickers/upload-ticket` | 签发单个表情的上传凭证（支持 SHA-256 去重复用） |
| `POST /api/sticker-packs/{packId}/stickers` | 上传完成后确认并落库；响应头带最新 `ETag` |
| `DELETE /api/sticker-packs/{packId}/stickers/{stickerId}` | 软删单个表情；响应头带最新 `ETag` |
| `GET /api/stickers/{stickerId}` | 读取表情图片；任何已认证账号都能读 |

- **平台内置表情包**：每个账号的列表末尾都带一个只读包 `Jadekaninchen`（`pack_id` 固定为保留值 `0`，16 张 320×320 WebP）。清单与图片随 Biz 打包在类路径 `stickers/builtin/`，由 `BuiltinStickers` 直接返回，不入库、不存 OSS，未配置 OSS 也能用；改名、删除、添加对它一律 `404 not_found`，也不占 20 个包的额度。`sticker_id` 由固定名字派生，历史消息与客户端不可变缓存都依赖它：换图必须换新名字，已发布的名字不得删除或原地换图。列表 `ETag` 计入内置包版本，内置包变化后旧副本会自动刷新。
- 每个账号最多 20 个包，每个包最多 100 个未删除表情；超出回 `409 limit_exceeded`。
- 表情允许 jpg/png/webp/gif，≤ 1MB；客户端对静态图将长边缩到 ≤512 并编码 WebP（质量 80，超限重试一次），**GIF 与 WebP 动图不重编码**，保留原文件仅做大小与类型校验。
- `sticker_id` 仍是 UUID 文本（作为消息引用的稳定身份）；对象 key 改为内容寻址 `stickers/{packId}/{sha256}.{ext}`。同包重复上传同图时 `upload-ticket` 经 `HEAD` 命中返回 `already_exists: true`，直接复用同一对象不再产生第二份文件。
- 确认接口 `POST /api/sticker-packs/{packId}/stickers` 接收 `sticker_id`、`object_key`、`content_sha256`、`content_type`、`size_bytes`，校验 key 归属与声明一致并 `HEAD` 核对对象大小/类型；随后从 OSS 读回内容重算 SHA-256，与 key（及声明）不一致回 `400 content_mismatch` 并清理无引用对象，一致才落库。
- 删除采用软删（`deleted_at`），历史消息里的同一 `sticker_id` 仍能读取原图。对象清理严格按引用计数（计入有效与软删记录），**引用计数归零时才删除 OSS 对象**。
- 版本语义：`GET /api/sticker-packs` 用单条索引聚合 SQL 计算账号下包/表情状态指纹并输出强 `ETag`（`"sp-<16hex>"`），`Cache-Control: private, no-cache`。客户端带 `If-None-Match` 静默确认版本，未变化时直接回 `304` 且不查完整列表；增删包/表情在响应头返回新 `ETag`，供客户端本地即时更新而无需整表重拉。
- 只有包主能改自己的包；读取图片只要求登录，因为会话接收人需要渲染发送者选的表情。去重不扩大读权限，他人无法凭 key 绕过鉴权代理。`GET /api/stickers/{stickerId}` 因表情不可变带强 `ETag`：直接取内容寻址 key 里的 SHA-256，`If-None-Match` 命中时在读取 OSS 对象之前返回 `304`；`Cache-Control: private, max-age=31536000, immutable`。

## 消息里的表情

发送表情仍走现有 `POST /api/conversations/{type}/{ref}/messages`，正文是 `[sticker:{stickerId}]`。客户端看到整条正文符合该标记时渲染图片，会话预览、引用块与通知显示 `[表情]`。不新增消息类型、不改 WS Protobuf；不认识该标记的客户端会把它当普通文本显示。

Jadekaninchen 接入的 AI 用中文名收发自带表情，名字与 `sticker_id` 的对应见[陪伴能力说明](../../../apps/jadekaninchen/docs/companion.md)。

## 数据库与回滚

- `V12__biz_sticker.sql` 新建 `sticker_pack` 与 `sticker` 两张表；`account_info.avatar` 复用 V6 的列。
- `V13__media_optimizations.sql` 将 `account_info.avatar` 中既有平台内置短名迁移为 `avatars/builtin/{type}-{n}.webp`，并为 `sticker(object_key)` 建索引 `sticker_object_key_idx` 支撑按引用计数查询。

`V13` 回滚 SQL：

```sql
drop index if exists sticker_object_key_idx;

update account_info
set avatar = case avatar
    when 'avatars/builtin/human-1.webp' then 'female_01'
    when 'avatars/builtin/human-2.webp' then 'female_02'
    when 'avatars/builtin/human-3.webp' then 'female_03'
    when 'avatars/builtin/human-4.webp' then 'male_01'
    when 'avatars/builtin/human-5.webp' then 'male_02'
    when 'avatars/builtin/human-6.webp' then 'male_03'
    when 'avatars/builtin/agent-1.webp' then 'agent_blue'
    when 'avatars/builtin/agent-2.webp' then 'agent_pink'
    when 'avatars/builtin/agent-3.webp' then 'agent_gold'
    else avatar
end
where avatar like 'avatars/builtin/%';
```

全量回滚 `V12` 需在回滚 `V13` 后执行：

```sql
drop table sticker;
drop table sticker_pack;
```

## 错误码

| code | 场景 |
| --- | --- |
| `file_too_large` | 头像超过 2MB 或表情超过 1MB |
| `unsupported_image_type` | 类型不在该用途白名单，或对象类型与 key 扩展名/声明不一致 |
| `upload_not_ready` | 预签名已签发但对象还没上传完成 |
| `content_mismatch` | 确认落库时对象内容与 key/声明的 SHA-256 不一致（HTTP 400） |
| `limit_exceeded` | 表情包或表情数量达到上限 |
| `rate_limited` | 上传签发或确认超出账号每分钟限流上限（HTTP 429） |
| `upstream_unavailable` | OSS 未配置或暂时不可用 |

日志只记对象 key、账号/包 id 与压缩前后大小，不记 AK/SK、预签名 URL 或图片内容。Biz 启动时会记录 OSS 已启用/未启用（含 bucket 与归一化后的 endpoint）；OSS 操作失败只记异常类型与 message，便于定位 `upstream_unavailable`。
