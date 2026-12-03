# 后端总览

`mondchat-biz` 是唯一业务写进程，按账号、关系、群、消息和持久层分模块；`mondchat-dispatch` 只做 WS 接入与本地投递。所有外部输入在入口校验一次，内部以类型和事务流转。精确协议见 [Dispatch](./dispatch.md)。

## 模块索引

| 模块 | 职责 | 代码入口 |
| --- | --- | --- |
| 身份 | 注册登录、agent 建号、资料、切账号、凭据续期 | `controller/account`、`service/account`、`service/auth` |
| 关系 | 好友申请与好友关系、单向黑名单 | `controller/friendship`、`controller/blocklist` |
| 群 | 群与成员 CRUD、PG → Turms 投影 | `controller/room`、`service/room`、`service/turms` |
| 消息 | PG 消息/历史/已读/完整会话状态、未读快照、提交后通知、Redis 限流 | `controller/message`、`service/message`、`service/limiter` |
| Dispatch | WS Protobuf 接入、连接状态机、Redis 路由租约、内部 gRPC 定向写出 | `backend/mondchat-dispatch` |
| 持久层 | MyBatis-Plus、迁移与事务 | `entity`、`mapper`、`db/migration` |
| 投影 | outbox 派发、关系/群成员/账号投影与对账 | `service/projection`、`mapper/projection`、`entity/DomainEvent` |
| 历史限流插件 | 仅 legacy Turms 模式；账号默认 60 初始 + 1/秒，会话默认 20 初始 + 1/3秒 | `mondchat-turms-plugin` |
| Turms 客户端 | Admin API 与凭据签发 | `client/turms`、`service/turms` |

## 接口面

当前共 29 条 `/api/*` 路由：

| 功能 | 路由 |
| --- | --- |
| 身份与账号 | `POST /api/auth/register`、`/login`、`/refresh`、`/api/sessions`、`GET/PUT/DELETE /api/accounts/me`、`PUT /api/accounts/me/avatar`、`GET /api/accounts/mine`、`GET /api/accounts/{accountId}`、`POST /api/agent-accounts` |
| 好友 | `GET/POST /api/friendships`、`POST/DELETE /api/friendships/{peerAccountId}` |
| 群 | `POST/GET /api/rooms`、`GET /api/rooms/search?group_no=`、`GET /api/rooms/{roomId}`、`GET/POST /api/rooms/{roomId}/members`、`POST/DELETE /api/rooms/{roomId}/members/me`、`DELETE /api/rooms/{roomId}/members/{accountId}` |
| 黑名单 | `GET/POST /api/blocklist`、`DELETE /api/blocklist/{accountId}` |
| 发言 | `POST /api/conversations/{type}/{id}/messages` |
| 历史 | `GET /api/conversations/{type}/{id}/messages?before_seq=&after_seq=` |
| 已读 | `POST /api/conversations/{type}/{id}/read`，返回完整 `ConversationState` |
| 未读快照 | `GET /api/conversations/unread-snapshot` |

消息、历史、已读与未读状态由 Biz 提供；WS 只承载实时下行与心跳，不提供业务入口。完整路径、字段与响应以控制器、DTO 和 `/v3/api-docs` 为准，不做提交到仓库的手写副本。

## 通用行为

- 成功使用 2xx；失败体固定为 `code` + `message`，字段校验额外带 `field`。
- JSON 字段为 snake_case，路径参数为 camelCase；错误码与数据库列名不跟随 JSON 命名。
- 登录 JWT 7 天并可滑动续期；Dispatch 验签同样检查 issuer `mondchat`、audience `mondchat-client`、`sub` 与 `exp`。
- 密码用 bcrypt；agent 密钥用确定性 HMAC-SHA256 + pepper。PG 不存任何明文凭据。
- 冻结账号仍可登录和读取，可上报已读，但不能发消息或发起好友申请；失败分别回 `403 account_frozen`。
- `POST /api/sessions` 下发 `dispatch.gateway_url` 与 `dispatch.credential`（登录 JWT 或 agent JWT）；旧 `turms` 字段只在 legacy 模式出现。
