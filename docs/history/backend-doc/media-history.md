# 图片与表情

## OSS 变量改用 MONDCHAT_ 前缀

2026-12-10 00:17 CST   [2026-12-09 16:17 UTC]

**决策**：OSS 配置优先读 `MONDCHAT_OSS_ACCESS_KEY_ID` / `MONDCHAT_OSS_ACCESS_KEY_SECRET` / `MONDCHAT_OSS_BUCKET` / `MONDCHAT_OSS_ENDPOINT`，`OSS_*` 只作兼容回退；本地 `.env` 使用 `MONDCHAT_OSS_*`。

**原因**：这台机器上有别的项目在用的用户级 `OSS_*` 环境变量，进程环境优先级高于工作区 `.env`，导致本地跑起来拿到失效 AK。改用仓库既有的 `MONDCHAT_*` 前缀后，专属变量不会与用户级 `OSS_*` 冲突，`.env` 里的值能稳定生效；保留 `OSS_*` 回退让已有部署不必一次性改名。

## 私有 OSS 与预签名上传

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：头像与表情统一存阿里云 OSS 私有桶 `moonchat-flssr`（华北2）。上传由 Biz 签发一次性预签名 PUT，客户端直传；读取由 Biz 代理 `GET /api/accounts/{accountId}/avatar` 与 `GET /api/stickers/{stickerId}`，按登录态鉴权后返回字节。AK/SK 只从 `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` 读，没有默认值。

**原因**：桶必须私有，不能生成永久公开 URL；预签名 PUT 让 1–2MB 的图片不经过 Biz 请求体，避免占用业务线程与内存。读取走代理而不是预签名 GET，是因为列表里会同时出现很多头像，短期 URL 会频繁过期并让客户端图片缓存按 URL 反复失效；代理只要求登录，客户端可以用稳定 URL + 对象 key 做缓存失效。缺少 AK/SK 时应用仍启动，只有图片接口返回 `upstream_unavailable`，本地开发不被 OSS 卡住。

## 头像复用 account_info.avatar

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：上传头像的对象 key 仍写入 `account_info.avatar`，与平台内置 key 共用一列；不新增 URL 列，也不建图片表。头像上限 2MB，只收 jpg/png/webp。换头像或清空时，旧上传对象在事务提交后尽力删除。

**原因**：`avatar` 本来就是“头像的稳定标识”，内置 key 与对象 key 只是两种取值；复用列让登录、好友、群成员等既有读接口自动带上头像，不需要改一圈 DTO。旧对象删除放在提交后，保证头像落库结果不被 OSS 失败改写；未确认的上传会留下孤立对象，当前不做周期性清理。

## 表情包软删与文本标记

2026-12-09 23:40 CST   [2026-12-09 15:40 UTC]

**决策**：新增 `sticker_pack` 与 `sticker` 两张表，`sticker_id` 为 UUID 文本，对象 key 固定 `stickers/{packId}/{stickerId}.{ext}`。删除包/表情用软删（`deleted_at`），对象保留；发送表情仍走现有消息接口，正文是 `[sticker:{stickerId}]`。

**原因**：消息历史是核心真相，硬删表情会让已经发出的消息变成坏图；软删只影响管理面板，接收人仍能按 id 取图。不新增消息类型或 WS 字段，是为了把本次改动限制在图片能力内，避免同时改消息协议、Protobuf 与所有客户端；标记只匹配整条正文，普通文本不会被误渲染。每个账号最多 20 个包、每包 100 个表情，挡住无界增长。
