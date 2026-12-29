# Dispatch 接入与投递

`mondchat-dispatch` 同时提供 Reactor Netty WebSocket（默认 `10510`）与 gRPC Netty Server（默认 `10511`）。协议定义在 `mondchat-common/src/main/proto`，生成类不手改。

## WS 与认证

`10510` 除 `/im` WebSocket 外只提供只读 `GET /health`（固定返回 `OK`），供容器与 CD 探测；它不是业务接口，也不暴露 JWT 或消息数据。每条二进制 WebSocket 消息是一帧：Protobuf `varint32` 长度前缀 + `ClientFrame`/`ServerFrame` 序列化字节。`MessageCreated` 与 `ConversationState` 携带 `conversation_type`/`conversation_ref` 路由元数据；带引用时 `MessageCreated.reply_to` 携带被引用消息的 `message_id`、`sender_id` 与截断摘要，Biz 已按每个接收人的可见范围裁剪。Biz Push 的 `ServerFrame` 对 Dispatch 仍是 opaque bytes，只有客户端上行的 `TypingSignal` 会读取 `peer_account_id`。首帧只能是 `Authenticate { jwt }`。HMAC256 验签检查 `sub=account_id`、issuer `mondchat`、audience `mondchat-client` 与 `exp`；密钥无默认值。READY 后常规上行是 `Heartbeat` 与私聊 `TypingSignal`。重复认证、非法帧、超大帧按协议关闭。

连接生命周期：`AUTHENTICATING → REGISTERING → READY → CLOSING → CLOSED`。`connectionId` 是单次连接不复用的 UUID。

注册使用 Lua 原子写路由、TTL 与账号索引：

- `mondchat:route:{connectionId}` hash：`account_id`、`node_id`、`grpc_target`。
- `mondchat:account:{accountId}` set：该账号的 connectionId。
- TTL 至少覆盖三个心跳周期。

Lua 成功后回到 EventLoop，重查关闭状态、draining 与 JWT 过期；先 `writeAndFlush(READY)`，再发布 READY。写失败统一关闭。REGISTERING 期间 Push 返回 `MISSING`。READY 前丢失的通知不补偿，客户端 READY 后的完整快照覆盖已提交 PG 消息。

## 租约与关闭

本地用 monotonic clock 保存 `lease_deadline = 最后成功注册/续期 + TTL`，并额外安排一个到该时刻的强制关闭任务。单连接最多一个未完成续期。续期 Lua 只在 key 存在、账号匹配、账号索引成员仍存在时 `EXPIRE`，绝不重建 key 或索引；返回 0 关闭连接。Redis 异常或 offload 拒绝必须消耗租约容忍时间，最迟在 `lease_deadline` 前关闭。READY 后心跳与续期继续检查 JWT `exp`，过期即关闭。每个连接另有 `3 × heartbeat-interval` 的入站 idle deadline；到期未收到任何成功解码的帧即关闭，避免半开连接长期占用路由并持续续租。

关闭 CAS 进入 CLOSING、停止接受 Push、移出 Registry、有界等待在途注册 settle、按精确 connectionId 清理路由与索引，再进入 CLOSED。EventLoop 拒绝回调时也走同一关闭与清理流程，不能直接跳到 CLOSED。清理超时或 Redis 不可用由 TTL 兜底。旧连接清理不得影响新连接。

## 路由读取

Biz 发现 connection hash 缺失时只精确 `SREM` 当前错误索引；hash 存在但账号不匹配时不投递，只清理当前错误索引。`MISSING` 不是删除路由的依据。不做全 Redis SCAN，不设路由 sweeper。

## 内部 gRPC

`PushRequest.server_frame` 是 Biz 已序列化的 WS `ServerFrame`，Dispatch 视为 opaque bytes。`PushRequest.expected_account_id` 是请求级账号，每个 `Target` 只带 `connection_id`。同一请求只有单账号、单 payload；请求级账号为空、空帧、重复 target 或超限返回 `INVALID_ARGUMENT`。`PushBatch` 是多个单账号 `PushRequest` 的传输信封，每个条目仍单账号、单 payload；整批默认最多 64 条请求、2MB、1024 个 target，整批一次校验。

- `ACCEPTED`：READY、账号匹配且 Netty 已接受 `writeAndFlush`。
- `MISSING`：不存在、非 READY、账号不符或明确拒绝入队。
- 节点 draining：整个 RPC `UNAVAILABLE`。

deadline、write future failure 与 `MISSING` 均不重试。`GetConnectionState` 仅用于诊断/验收，返回 lifecycle、账号与节点，不作为 Push 前置条件，不返回 JWT 或正文。

## 私聊输入状态

`TypingSignal { peer_account_id }` 只出现在私聊。Dispatch 校验发送连接已 READY、目标账号格式合法且不是自己，按连接执行两层纯内存节流——最多 1 秒一帧，且时间窗口内（`mondchat.typing-fanout-window`，默认 `60s`）最多向固定数量的不同对端账号（`mondchat.typing-max-distinct-peers`，默认 `10`）转发（同一对端不重复占位，超限静默丢弃且不关闭连接），然后构造：

```text
Typing {
  sender_id = 发送者账号
  sent_at = 服务端当前时间
  expires_in_ms = 5000
}
```

通过本地 `ConnectionRegistry.byAccount(peer)` 写给对端在本节点的 READY 连接；对端离线、在其他节点、连接不可写或写失败都直接丢弃，不重试，也不因输入状态关闭聊天连接。

这条路径不访问 PG、Biz 或 Redis 路由，不校验好友、拉黑与已读。它是纯客户端提示：接收端在入站与渲染两处均仅对当前有效且未拉黑好友生效，非好友或拉黑账号的输入状态直接忽略，解除好友或拉黑时立即清理残留输入状态。`expires_in_ms` 是上限提示，当前客户端最多显示 2 秒。当前部署是单 Dispatch 节点，因此只在本节点生效；未来多节点部署需要新增节点间转发，不能假设输入状态会自动跨节点。

## 背压与 draining

Netty 配置高低水位，并限制待写字节/帧数或最长不可写时间。不可写宽限期内不继续无界入队；超限进入 CLOSING。私聊输入状态在目标连接不可写时只丢弃，不触发关闭。gRPC 不调用 `sync()`，写失败异步关闭。WS EventLoop 不执行阻塞 PG/Redis；Redis 异步或使用有界 offload。WS 写失败、心跳失败等失败路径日志经 Logback `AsyncAppender`（`neverBlock`）输出，不在 EventLoop 上同步等待 stdout IO。

draining 固定顺序：拒绝新认证与新 READY → 新 Push `UNAVAILABLE` → 关闭现有 WS → 有界等待本地关闭与路由清理 → 停止 gRPC → 停止 Reactor Netty、执行器与 Redis client。Redis 故障不能阻塞进程退出。
