# 图片与表情

头像上传与表情包共用一套私有 OSS 桶。桶 ACL 保持私有，客户端拿不到长期地址，也不能直接把对象 key 当公开 URL 用；上传用后端签发的一次性预签名 PUT，读取由 Biz 代理并按登录态鉴权。

## OSS 配置

| 变量 | 必填 | 默认 | 用途 |
| --- | --- | --- | --- |
| `MONDCHAT_OSS_ACCESS_KEY_ID` | 是 | 无 | 首选 AK；只从环境变量读 |
| `MONDCHAT_OSS_ACCESS_KEY_SECRET` | 是 | 无 | 首选 SK；不得写进代码、配置模板、测试或日志 |
| `MONDCHAT_OSS_BUCKET` | 否 | `moonchat-flssr` | 私有桶名 |
| `MONDCHAT_OSS_ENDPOINT` | 否 | `https://oss-cn-beijing.aliyuncs.com` | 华北2（北京）地域端点 |
| `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` / `OSS_BUCKET` / `OSS_ENDPOINT` | 兼容回退 | 同上 | 旧名；`MONDCHAT_OSS_*` 存在时优先 |

`application.yml` 的 `mondchat.oss.*` 先读 `MONDCHAT_OSS_*`，再回退 `OSS_*`。本机可能有用户级 `OSS_*` 环境变量（例如别的项目在用），它会盖过工作区 `.env` 的同名项；所以本地 `.env` 使用 `MONDCHAT_OSS_*`，不要依赖 `OSS_*`。缺少 AK/SK 时应用照常启动，只有需要对象存储的接口返回 `503 upstream_unavailable`；内置头像、文字消息等其它功能不受影响。预签名 PUT 默认 10 分钟过期，key 与 `Content-Type` 都参与签名。

## 头像

1. 客户端选图后先做本地校验（jpg/png/webp、≤ 2MB），再调 `POST /api/accounts/me/avatar/upload-ticket`，请求体是 `content_type` 与 `size_bytes`。
2. 后端按账号规则校验后返回 `object_key = avatars/{accountId}/{uuid}.{ext}`、`upload_url` 与 `expires_at`；客户端直接 `PUT` 到 `upload_url`，必须带同一个 `Content-Type`。
3. 上传完成后客户端调 `PUT /api/accounts/me/avatar`，`avatar` 传上一步的 `object_key`。后端 `HEAD` 对象确认存在、大小 ≤ 2MB、内容类型与扩展名一致，才写入 `account_info.avatar`。
4. `avatar` 为 `null` 清回客户端按账号 id 生成的首字头像；平台内置 key（真人 6 张、agent 3 张）仍按 `account.type` 校验。

旧头像策略：换成新上传头像或清空时，旧的上传对象在数据库事务提交后尽力删除；删除失败只记日志，不回滚已提交的头像。平台内置 key 没有对象，不触发删除。未确认的上传会留下孤立对象，当前不做周期性清理；桶按量计费，后续需要时再加生命周期规则。

读取：`GET /api/accounts/{accountId}/avatar` 要求登录，只对上传头像返回字节，内置头像与首字头像回 `404 not_found`；响应 `Cache-Control: private, max-age=3600`。客户端用 `avatar` 对象 key 作为 `?v=` 参数，换头像后 URL 必变，图片缓存不会拿旧图。

## 表情包

| 路由 | 作用 |
| --- | --- |
| `GET /api/sticker-packs` | 我的表情包与其中已启用的表情 |
| `POST /api/sticker-packs` | 新建包，名字 1–20 字符 |
| `DELETE /api/sticker-packs/{packId}` | 软删包 |
| `POST /api/sticker-packs/{packId}/stickers/upload-ticket` | 签发单个表情的上传凭证 |
| `POST /api/sticker-packs/{packId}/stickers` | 上传完成后确认并落库 |
| `DELETE /api/sticker-packs/{packId}/stickers/{stickerId}` | 软删单个表情 |
| `GET /api/stickers/{stickerId}` | 读取表情图片；任何已认证账号都能读 |

- 每个账号最多 20 个包，每个包最多 100 个未删除表情；超出回 `409 limit_exceeded`。
- 表情允许 jpg/png/webp/gif，≤ 1MB；gif/webp 保留动图。类型或大小不符在上传凭证入口直接拒绝。
- `sticker_id` 是 UUID 文本，对象 key 固定为 `stickers/{packId}/{stickerId}.{ext}`；确认时后端校验 key 归属、`HEAD` 对象并核对大小/类型。
- 删除采用软删（`deleted_at`）：包/表情从管理面板消失，但历史消息里的同一 `sticker_id` 仍能读取原图。对象不随软删删除。
- 只有包主能改自己的包；读取图片只要求登录，因为会话接收人需要渲染发送者选的表情。

## 消息里的表情

发送表情仍走现有 `POST /api/conversations/{type}/{ref}/messages`，正文是 `[sticker:{stickerId}]`。客户端看到整条正文符合该标记时渲染图片，会话预览、引用块与通知显示 `[表情]`。不新增消息类型、不改 WS Protobuf；不认识该标记的客户端会把它当普通文本显示。

## 数据库与回滚

`V12__biz_sticker.sql` 新建 `sticker_pack` 与 `sticker` 两张表；`account_info.avatar` 复用 V6 的列，不新增迁移。回滚顺序：

```sql
drop table sticker;
drop table sticker_pack;
```

## 错误码

| code | 场景 |
| --- | --- |
| `file_too_large` | 头像超过 2MB 或表情超过 1MB |
| `unsupported_image_type` | 类型不在该用途白名单，或对象类型与 key 扩展名不一致 |
| `upload_not_ready` | 预签名已签发但对象还没上传完成 |
| `limit_exceeded` | 表情包或表情数量达到上限 |
| `upstream_unavailable` | OSS 未配置或暂时不可用 |

日志只记对象 key 与账号/包 id，不记 AK/SK、预签名 URL 或图片内容。
