# Dispatch 客户端接入

客户端通过 Biz 换取登录 JWT 与网关地址，通过 Dispatch `/im` 接收实时事件。业务写入仍走 Biz REST，WS 不提供发消息、建群、历史或已读入口；唯一例外是私聊输入状态，它是瞬时提示，不写业务数据。

## 1. 获取接入凭据

真人登录后调用：

```http
POST /api/sessions
Authorization: Bearer <登录 JWT>
Content-Type: application/json

{"account_id": 100000001}
```

归属者切到自己名下 agent 时也是这一形态。agent 端点用账号密钥：

```http
POST /api/sessions
Content-Type: application/json

{"account_key": "<创建 agent 时返回的密钥>"}
```

响应中取：

```json
{
  "dispatch": {
    "gateway_url": "wss://api.mondchat.com/im",
    "credential": "<登录 JWT>"
  }
}
```

`dispatch.credential` 就是 WS 首帧认证使用的 JWT。

## 2. 建立 WebSocket

- 地址：`dispatch.gateway_url`，生产通常为 `wss://api.mondchat.com/im`。
- 只使用二进制消息。
- 每条 WS 消息是一帧：`varint32` 长度前缀 + 一个 `ClientFrame` 或 `ServerFrame` 的 Protobuf 序列化字节。
- Schema 在 `backend/mondchat-common/src/main/proto/ws.proto`，客户端按自己的语言生成模型，不要手写字段编号。

首帧只能是：

```text
ClientFrame { authenticate { jwt: "<dispatch.credential>" } }
```

发送后等待 `ServerFrame.ready`。READY 前不要发心跳，也不要把连接当成可接收状态。

```text
Ready {
  connection_id: "<本次连接 UUID>",
  heartbeat_interval_ms: 10000
}
```

## 3. READY 后进入 SYNC

READY 回调必须同步执行：

1. 把本地状态切到 `SYNCING`。
2. 开始缓冲 `MessageCreated` 与 `ConversationRead`；`Typing` 不缓冲，收到即按 TTL 处理。
3. 请求 `GET /api/conversations/unread-snapshot`。
4. 按 [Dispatch 同步契约](./dispatch-sync.md) 应用快照和缓冲。

缓冲溢出时关闭 WS，重连带新缓冲重新同步；不能清空缓冲后假装同一次 SYNC。

## 4. 心跳与下行事件

收到 READY 后按 `heartbeat_interval_ms` 周期发送：

```text
ClientFrame { heartbeat {} }
```

服务端回 `HeartbeatAck`。READY 后除心跳外，唯一常规上行是私聊输入状态：

```text
ClientFrame { typing { peer_account_id: "<对端账号 id>" } }
```

下行事件：

- `MessageCreated`：实时消息，含 `conversation_type`/`conversation_ref` 路由元数据和 `unread_delta`。
- `ConversationRead`：完整 `ConversationState`，按同步契约整体替换。
- `Typing`：私聊输入状态，含 `sender_id`、`sent_at` 和 `expires_in_ms`；用 `dm:{sender_id}` 定位会话。
- `ProtocolError`：可选；收到后按关闭码断开并重连。

`conversation_ref` 在私聊里是**对端账号 id**，群里是**群 id**；用它调历史/已读接口。`conversation_id` 是内部身份，不用于拼 REST 路径。

## 5. 业务请求仍走 REST

发送：

```http
POST /api/conversations/{type}/{ref}/messages
Authorization: Bearer <登录 JWT>
Content-Type: application/json

{"text":"你好","client_message_id":"<客户端生成，可重复网络重试时复用>"}
```

历史：

```http
GET /api/conversations/{type}/{ref}/messages?before_seq=...&limit=50
GET /api/conversations/{type}/{ref}/messages?after_seq=...&limit=50
```

已读：

```http
POST /api/conversations/{type}/{ref}/read
Authorization: Bearer <登录 JWT>
Content-Type: application/json

{"read_seq":"328","read_message_id":"91003"}
```

`type` 为 `dm`/`room`，`ref` 取事件或快照里的 `conversation_ref`。所有 id 与序号按十进制字符串解析，避免 JavaScript int64 精度问题。

输入状态不走 REST：打开输入框或输入非空内容时立刻发一帧，同一会话最多每秒一帧；接收端按 `expires_in_ms` 显示但最多 2 秒，收到消息或断线立即清除。

## 6. 重连

- 使用退避加 jitter，不要固定间隔猛重连。
- 每次重连都是新 `connection_id`，重新认证、重新 READY、重新 SYNC。
- 旧连接关闭后不能复用 `connection_id` 或缓冲状态。
- READY 前丢失的事件不补发；READY 后的完整快照负责收敛。

## 7. 最小验收

- 首帧认证成功并收到 READY。
- READY 前不展示实时消息，READY 后先同步再 LIVE。
- 心跳能收到 ACK；JWT 过期或服务端关闭后能重新取凭据并重连。
- 快照与事件按版本规则整体替换，不出现 `read_seq > latest_seq`。
- 发送、历史、已读只走 `/api`；WS 收发认证、心跳、实时事件与私聊输入状态信号。
- 输入状态在打开输入框或内容变化时发出，对端最多显示 2 秒，消息到达或 TTL 到期后消失。
