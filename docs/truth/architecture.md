# 系统架构

PostgreSQL 是业务与消息真相，`mondchat-biz` 是控制面，`mondchat-dispatch` 是接入与投递面。客户端经 REST 执行业务动作，经 `/im` WebSocket 接收消息与已读事件；私聊输入状态是唯一的 WS 上行瞬态信号，不写 PG、不进未读与快照。

头像与表情的图片字节存私有 OSS，PG 只存对象 key 或内置 key；平台自带表情包随 Biz 打包，不入库也不进 OSS；Biz 负责预签名上传与鉴权代理读取，客户端不持有长期公开 URL。规则见[图片与表情](backend/media.md)。

## 分层与数据归属

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `mondchat-biz` | 账号、关系、群、授权、限流；消息、历史、已读、可见范围、未读快照；`conv_seq`；提交后路由查询与 gRPC 通知 | 维护 WS 连接、本地推送、PG 外业务投递 |
| `mondchat-dispatch` | JWT 认证、心跳、本地连接注册、Redis 路由租约、Protobuf 帧写出 | PG、消息存储、好友/黑名单/成员判定、未读计算、业务入口 |
| 客户端 / agent | 业务动作走 `/api`；接收实时事件；按完整会话状态归并快照与事件 | 权限判定、服务端消息存储 |
| `mondchat-common` | WS Protobuf、内部 gRPC schema 与生成 stub | Spring、Netty、Redis/PG、业务实体或生命周期实现 |

| 数据 | 真相位置 |
| --- | --- |
| 账号、归属、资料、认证哈希 | PG `account` / `account_info` |
| 好友、群、成员、黑名单 | PG `friendship` / `room_*` / `blocklist` |
| 消息、会话高水位、已读与可见范围 | PG `message` / `conversation` / `account_conversation_state` |
| 连接路由与账号索引 | Redis，可随连接 TTL 过期，不是业务状态 |
| 限流计数与去重 | Biz Redis DB0，与 Dispatch 路由共用逻辑库；key 前缀隔离 |
| 鉴权与授权正向缓存 | Biz Redis DB0（`mondchat:authz:v1:*`），PG 派生层（Lease + Lua + 30s±10% TTL），不是业务真相 |

## 不变量

- **消息唯一写入者是 Biz**。任何服务不得直写 Mongo；Dispatch 不保存、不解释消息。
- 会话内顺序只由 `conv_seq` 表达。`message_id` 是全局消息身份，`client_message_id` 只作发送关联与短期防重，不进入全局或会话排序。
- `conversation.last_seq` 的更新与消息插入在同一短事务内完成；唯一索引 `(conversation_id, conv_seq)` 保证严格可见顺序。Redis、gRPC、WS 均在事务外。
- 未读快照、已读 REST 响应与 `conversation.read` 事件共用完整 `ConversationState`。除内部 `conversation_id` 外，携带 `conversation_type` 与 `conversation_ref`，让客户端能调用对应 REST 路径。`latest_seq` 是会话全局高水位；`latest_message` 是当前用户最新可见消息，可为空；所有字段来自同一 SQL/快照。
- `read_seq` 只前进。未读固定为 `conv_seq > read_seq AND conv_seq >= visibility_start_seq AND sender_id != 当前账号 AND 消息仍可见`。
- READY 前注册期间的 Push 返回 `MISSING`；READY 写成功后才发布允许 Push 的状态。READY 是连接第一条业务帧。
- 一个内部 Push 条目只面向一个账号、一份已序列化 payload。发送者回声 `unread_delta=0`，其他接收人通常为 `1`，分别构造；已读事件不跨账号复用。`PushBatch` 只是传输信封，不合并账号 payload。
- `ACCEPTED` 只表示 Netty 已接受写出，不表示客户端收到或已读。通知失败不重试、不改变已提交 REST 请求结果。
- WS 不提供发消息、建群、历史或已读等业务入口。READY 后常规上行只有心跳与私聊输入状态信号；输入状态只在本 Dispatch 节点转发，不持久化、不分配序号、不改变未读。

## 消息主线

1. 客户端 `POST /api/conversations/{type}/{id}/messages`。
2. Biz 校验账号状态、会话、好友/黑名单或群成员，并执行限流。
3. Biz 在同一 PG 事务内推进 `conversation.last_seq`、插入消息并提交，返回 `201`。
4. 有界 after-commit 执行器读取 Redis 路由，校验账号与 `grpc_target`，按 target 分组后分块调用 gRPC `PushBatch`；每个条目仍单账号、单 payload。
5. Dispatch 只查本地 Registry，校验 READY 与请求级 `expected_account_id` 后异步 `writeAndFlush`。
6. 客户端在 READY 回调中先进入 SYNCING 并缓冲事件，再请求 `/api/conversations/unread-snapshot`；完整快照与缓冲按版本规则归并，详见[客户端同步契约](./frontend/dispatch-sync.md)。

历史与已读接口见[消息](./backend/messaging.md)，连接与路由状态机见[Dispatch](./backend/dispatch.md)。

## 部署

两个可执行 jar、两个进程、两个镜像。同机 Compose 常驻 PostgreSQL、Redis、Biz、Dispatch 四个容器。`10510` 仅绑定宿主机回环供 OpenResty 代理 `/im`；`10511` 与 Redis 不发布宿主机端口。同一仓库版本成对发布，不做新旧版本滚动兼容矩阵。精确配置见[部署](./deployment.md)。

Turms 已从仓库与生产移除，旧 Turms 数据不迁移；Windows 客户端已接 Dispatch。Jadekaninchen 桌面端（[`apps/jadekaninchen`](../../apps/jadekaninchen)）使用 Dispatch `/im` 实时事件 + Biz REST 发送；私聊「正在输入」由它在回复期间沿 agent 的 Dispatch 连接续发 `TypingSignal`（发出回复或超时即停），运行说明见 [Jadekaninchen 使用与运行指南](../../apps/jadekaninchen/docs/run.md)。
