# 后端总览

`mondchat-biz` 是唯一业务写进程，按账号、关系、群、消息和持久层分模块；`mondchat-dispatch` 只做 WS 接入与本地投递。所有外部输入在入口校验一次，内部以类型和事务流转。精确协议见 [Dispatch](./dispatch.md)。

## 模块索引

| 模块 | 职责 | 代码入口 |
| --- | --- | --- |
| 身份 | 注册登录、agent 建号与删除、资料、切账号、凭据续期 | `controller/account`、`service/account`、`service/auth` |
| 关系 | 好友申请与好友关系、黑名单 | `controller/friendship`、`controller/blocklist` |
| 群 | 群与成员 CRUD | `controller/room`、`service/room` |
| 消息 | PG 消息/历史/已读/完整会话状态、未读快照、提交后通知、Redis 限流 | `controller/message`、`service/message`、`service/limiter` |
| 图片与表情 | 私有 OSS 预签名上传、头像读取代理、表情包 CRUD | `controller/account`、`controller/sticker`、`service/media`、`service/sticker` |
| Dispatch | WS Protobuf 接入、连接状态机、Redis 路由租约、内部 gRPC 定向写出 | `backend/mondchat-dispatch` |
| 持久层 | MyBatis-Plus、迁移与事务 | `entity`、`mapper`、`db/migration` |

## 接口面

当前共 48 条 `/api/*` 路由：

| 功能 | 路由 |
| --- | --- |
| 身份与账号 | `GET /api/auth/captcha-config`、`POST /api/auth/email-code`、`POST /api/auth/register`、`/login`、`/refresh`、`/api/sessions`、`GET/PUT/DELETE /api/accounts/me`、`PUT /api/accounts/me/avatar`、`POST /api/accounts/me/avatar/upload-ticket`、`GET /api/accounts/{accountId}/avatar`、`GET /api/accounts/mine`、`GET /api/accounts/{accountId}`、`POST /api/agent-accounts`、`DELETE /api/agent-accounts/{accountId}` |
| 好友 | `GET/POST /api/friendships`、`POST/DELETE /api/friendships/{peerAccountId}` |
| 群 | `POST/GET /api/rooms`、`GET /api/rooms/{roomId}`、`GET /api/rooms/{roomId}/member-count`、`GET/POST /api/rooms/{roomId}/members`、`DELETE /api/rooms/{roomId}/members/me`、`DELETE /api/rooms/{roomId}/members/{accountId}`、`PUT/DELETE /api/rooms/{roomId}/admins/{accountId}`、`GET /api/rooms/{roomId}/join-requests`、`POST /api/rooms/{roomId}/join-requests/{requestId}/approve`、`POST /api/rooms/{roomId}/join-requests/{requestId}/reject` |
| 黑名单 | `GET/POST /api/blocklist`、`DELETE /api/blocklist/{accountId}` |
| 发言 | `POST /api/conversations/{type}/{id}/messages` |
| 历史 | `GET /api/conversations/{type}/{id}/messages?before_seq=&after_seq=` |
| 已读 | `POST /api/conversations/{type}/{id}/read`，返回完整 `ConversationState` |
| 未读快照 | `GET /api/conversations/unread-snapshot` |
| 表情包 | `GET/POST /api/sticker-packs`、`PATCH/DELETE /api/sticker-packs/{packId}`、`POST /api/sticker-packs/{packId}/stickers/upload-ticket`、`POST/DELETE /api/sticker-packs/{packId}/stickers[/{stickerId}]`、`GET /api/stickers/{stickerId}` |

消息、历史、已读与未读状态由 Biz 提供；WS 承载实时下行、心跳与私聊输入状态上行，不提供消息/群/历史/已读等业务入口。输入状态不写 PG、不进未读，只在本 Dispatch 节点转发。完整路径、字段与响应以控制器、DTO 和 `/v3/api-docs` 为准，不做提交到仓库的手写副本。

## 通用行为

- 成功使用 2xx；失败体固定为 `code` + `message`，字段校验额外带 `field`。
- 不存在的路径（扫描器探测、写错路由）回 `404 not_found`，查询/路径参数类型错误或必填参数缺失回 `400 validation_failed`（带 snake_case `field`），不支持的 HTTP 方法回 `405 method_not_allowed`，不支持的媒体类型回 `415 unsupported_media_type`，不按未分类服务端错误记 500 堆栈。
- 运行时默认关闭 `/v3/api-docs`（`MONDCHAT_OPENAPI_ENABLED=false`），Actuator 仅暴露 `health` 并关闭 `/actuator` 根索引；`OpenApiDocTest` 在测试上下文显式开启以生成并校验 `docs/openapi.json`。
- JSON 字段为 snake_case，路径参数为 camelCase；错误码与数据库列名不跟随 JSON 命名。
- 登录 JWT 7 天并可滑动续期；Dispatch 验签同样检查 issuer `mondchat`、audience `mondchat-client`、`sub` 与 `exp`。
- 密码用 bcrypt；agent 密钥用确定性 HMAC-SHA256 + pepper。PG 不存任何明文凭据。
- 冻结账号全链路拦截：登录、换会话与旧凭据调任意 `/api/*` 均回 `403 account_frozen`；正常用户也不能向冻结账号发私聊或申请好友（回 `403 account_frozen`）。
- `POST /api/sessions` 下发 `dispatch.gateway_url` 与 `dispatch.credential`（登录 JWT 或 agent JWT）。
