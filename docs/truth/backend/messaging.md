# 消息、历史与已读

消息由 Biz 独占写入 PG，Dispatch 只做接入与定向投递。协议与状态机见[Dispatch](./dispatch.md)，客户端归并规则见[同步契约](../frontend/dispatch-sync.md)。

## 发送

`POST /api/conversations/{type}/{id}/messages`，`dm` 的 id 是对端账号 id，`room` 的 id 是业务群 id。

固定顺序：认证凭据 → 发送者状态 → 会话解析 → PG 授权 → 账号与会话限流 → 事务内分配 `conv_seq` 与插入消息 → 提交 → 返回 `201`。

- 私聊要求好友关系、双方均未拉黑对方且对端未冻结；群聊要求有效成员（群内某成员被冻结不影响其他正常成员发言）。授权真相只在 PG，Biz 在前面挂一层 Redis 正向缓存（`mondchat.authz-cache.*`，可开关降级）：
  - 三组独立 key 收口于 `AuthzKeys`：`mondchat:authz:v1:account:{accountId}:active`、`mondchat:authz:v1:dm:{minAccountId}:{maxAccountId}`（数值升序）、`mondchat:authz:v1:room:{roomId}:{accountId}`。只缓存允许态 `"1"`，绝不缓存拒绝态；TTL 默认 30s±10%（27–33s），命中不续期。
  - JWT 发送 DM 时，认证入口查 `account:{me}:active`，发送授权在校验 `id != senderId` 后 `MGET [account:{peer}:active, dm:{min}:{max}]`；群聊发送、群历史与群已读在 PG 事务外统一复用 `room:{roomId}:{accountId}` 缓存。热路径原生 `GET`/`MGET` 零 Lua、落库前 0 次授权 PG 读。
  - 冷路径与防 Stale-Set：先用单次 Lua 原子 All-or-Nothing 抢 Lease（`L:<uuid>`，默认 5s；任一键被占则不占新 Lease，防多键死锁），未抢到时做有界抖动自旋（默认最多 3 轮，每轮 `15ms + random(0..15ms)`）后仍未果则无 Lease 直查 PG 单 SQL；PG 放行后 Lua 校验 Lease 仍属自己才写入 `"1"`，PG 拒绝则立即释放自身 Lease。
  - 写后失效在 PG `afterCommit` 同步执行 `DEL`（异常只记 warn，不把已提交 2xx 变 500）：拉黑/取消拉黑/删好友删 `dm:{min}:{max}`；退群/踢人删 `room:{roomId}:{accountId}`；注销真人/删 agent 删整棵 `accountIds` 树的 `account:{id}:active`；加好友/入群/拉人不删。Redis 任意故障自动降级回源 PG 单 SQL（`dmSendAuthz`/`roomSendAuthz`），保持私聊错误码优先级不变：调用方不存在（`401`）→ 调用方冻结（`403 account_frozen`）→ 给自己发私聊（`400`）→ 对端不存在（`404`）→ 双向拉黑（`403 blocked`）→ 非好友（`403 not_friend`）→ 对端冻结（`403 account_frozen`，置于拉黑与非好友之后防止探测）。
- 冻结账号在认证入口即被拦截（无法登录、换会话、发消息、读历史、上报已读或注销），一律回 `403 account_frozen`。
- `client_message_id` 只用于 Redis 短期防重，PG 无唯一约束；重复返回冲突，不重复入库。
- `message_id` 是数据库身份；`conv_seq` 是会话内严格可见顺序。
- 发送可带可选 `reply_to_message_id`（十进制字符串）。只接受本会话内、当前账号可见的消息；不存在、跨会话或早于 `visibility_start_seq` 一律回 `400 invalid_reply`，不能借引用越权读取。
- 引用摘要 `reply_to = {message_id, sender_id, text}` 只带短文本（最多 80 字），按每个接收人自己的可见范围现算，不把正文复制进消息行。
- 成功 `201` 返回完整消息、`conversation` 路由对象与 `conversation_type`/`conversation_ref`；只表示 PG 已提交，不表示对端收到或已读。

提交后通知由独立、小型、有界执行器完成：Redis deadline 内按账号批量查路由 → 校验 `route.account_id` 与 `grpc_target` → 按 target 分组、按 64 条请求 / 1MB / 512 targets 分块 → gRPC `PushBatch`；每个条目单账号、单 payload。禁 `CallerRunsPolicy`，不重试、不建立离线通知队列。队列拒绝、执行器关闭、Redis/gRPC 失败只记录日志，不把已提交请求变成 500。

事件 payload 按账号构造：发送者回声 `unread_delta=0`，其他接收人通常为 `1`。`conversation.read` 永远是单账号事件。Dispatch 对 opaque `ServerFrame` 不解析未读业务。

## 私聊输入状态

输入状态不经过本模块：客户端通过 Dispatch `/im` 的上行 `TypingSignal` 触发，由 Dispatch 在本节点直接转发；不写 `message`/`conversation`/`account_conversation_state`，不分配 `conv_seq`，也不改变未读。协议与单节点限制见 [Dispatch](./dispatch.md)。

## 历史

`GET /api/conversations/{type}/{id}/messages`：

- `before_seq` 向更早翻页。
- `after_seq` 修复缺口、向新同步。
- 每条消息与快照 `latest_message` 使用同一形状：没有引用时 `reply_to = null`；有引用时带被引用消息的 `message_id`、`sender_id` 与截断摘要。看不到被引用消息的账号拿到 `reply_to = null`，历史与实时事件一致。
- 普通历史翻页只 upsert UI，不改变未读、不上报已读、不弹桌面通知。

未读快照只提供状态，不负责补齐整段消息历史。

私聊历史与已读保持既有可见语义：删除好友、拉黑或对端被冻结后，正常用户仍可读取既有会话并上报已读清角标；发送消息仍按当前好友、拉黑与对端状态校验。群历史与已读要求当前有效成员。

## 完整 ConversationState

未读快照、已读 REST 响应与 `conversation.read` 事件使用同一种完整状态：

```text
conversation_id
conversation_type
conversation_ref
read_seq
latest_seq
unread_count
latest_message?
```

`conversation_id` 是 PG 内部身份；`conversation_type` 为 `dm`/`room`，`conversation_ref` 分别是对端账号 id/群 id，客户端直接用后两者调用已读与历史接口。实时 `MessageCreated` 也携带相同路由元数据。

`latest_seq = conversation.last_seq` 是会话全局高水位；`latest_message` 是当前用户最新可见消息，可为空。保证 `read_seq <= latest_seq`，所有字段来自同一条 SQL、同一 CTE 或同一一致性快照。新成员的 `visibility_start_seq` 为入群时的 `last_seq + 1`，加群前消息不可见，`read_seq` 可为 0；全局 `latest_seq` 仅用于判断事件缺口，不暴露加群前历史。这与 QQ/微信的可见范围一致。

未读条件固定：

```text
conv_seq > read_seq
conv_seq >= visibility_start_seq
sender_id != 当前 account_id
消息仍对当前用户可见
```

`GET /api/conversations/unread-snapshot` 批量返回当前账号全部有效会话状态，避免逐会话请求与 N+1。

## 已读

`POST /api/conversations/{type}/{id}/read`：

```json
{"read_seq":"328","read_message_id":"91003"}
```

Biz 校验当前用户仍有可见权限、消息属于该会话、`read_seq` 与消息匹配且消息在可见范围内。执行 `read_seq = max(old_read_seq, candidate_read_seq)`，返回完整 `ConversationState`。冻结账号自身在认证入口即被拦截；正常用户仍可对与冻结好友的既有私聊上报已读。

无 body 的旧调用仅在开发期兼容：它把 `read_seq` 推进到全局 `last_seq`，`latest_read_message_id` 可能指向更旧的可见消息，两者不要求对应。该字段不进入 Web 协议；上线前清理库，正式调用只使用带请求体的新契约。

客户端只在打开会话且目标消息实际渲染、当前可见会话收到新消息并完成渲染、后台回前台存在已展示未上报位置时上报；合并多次触发，只上报最大位置。

## 限流

真人（`owner`）与 `agent` 来源统一执行账号级（默认 60 次/分钟）与会话级（默认 20 次/分钟）Redis 固定窗口限流，计数与首次过期用 Lua 原子完成（好友申请、群拉人与拉黑复用账号级限流桶）。已读不进限流桶。精确阈值由 `mondchat.limit.*` 配置。

## 失败语义

- PG 回滚：请求失败，无可见消息或序号空洞。
- 提交后通知失败：请求仍成功，PG 数据正确；客户端通过快照与后续事件收敛。
- 历史缺口：客户端不先应用增量，进入/保持 SYNCING，用 `after_seq` 修复。
- 最后事件丢失且无后续 seq：周期快照仍校准未读与预览。
