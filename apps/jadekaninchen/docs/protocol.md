# L1 传输层与协议契约（MondChat Transport & SYNC）

本文档说明 `@jadekaninchen/core` 中 L1 Transport 如何直连 MondChat Dispatch 与 Biz，以及与仓库真实协议定义的对应关系。

## 1. 真实 `ws.proto` 单一事实源

L1 编解码器（`packages/core/src/transport/proto.ts`）直接加载仓库中权威的：

```text
backend/mondchat-common/src/main/proto/ws.proto
```

启动加载时会强制校验关键字段（`MessageCreated.reply_to`、`TypingSignal.peer_account_id`、`Typing.expires_in_ms`、`ConversationRead.state`），拒绝加载缺少字段的旧副本。若在 monorepo 外部署，可通过 `MONDCHAT_WS_PROTO_PATH` 指定该文件路径。

### 帧格式

每条 WebSocket 二进制消息是一帧：

```text
[varint32 字节长度] + [Protobuf 序列化的 ClientFrame 或 ServerFrame]
```

所有 `message_id`、`conversation_id`、`sender_id`、`conv_seq`、`read_seq`、`latest_seq` 均以十进制字符串传输，在 `SyncEngine` 内部统一转换为 `BigInt` 进行严格单调比较。

### `ws.proto` 帧对照

| 方向 | 帧类型 | L1 处理行为 |
| --- | --- | --- |
| 上行 `ClientFrame` | `Authenticate { jwt }` | WS 建连后的首帧，10s 内未收 `Ready` 断开重连 |
| 上行 `ClientFrame` | `Heartbeat {}` | 按 `Ready.heartbeat_interval_ms` 周期发送；入站超过 `3 × heartbeat_interval_ms` 主动断开 |
| 上行 `ClientFrame` | `TypingSignal { peer_account_id }` | 仅私聊使用；按连接严格节流 `<= 1 帧/秒` 并合并突发调用；不向自己发送 |
| 下行 `ServerFrame` | `Ready { connection_id, heartbeat_interval_ms }` | 同步进入 `SYNCING`，开启有界事件缓冲并请求快照 |
| 下行 `ServerFrame` | `HeartbeatAck {}` | 刷新入站活跃时间 |
| 下行 `ServerFrame` | `MessageCreated`（含 `reply_to`） | `SYNCING` 期间进缓冲；`LIVE` 期间按 `conv_seq` 去重 / 递增应用 / 缺口触发补拉 |
| 下行 `ServerFrame` | `ConversationRead { state }` | 校验 `read_seq` 与 `latest_seq` 单调不回退后整体替换会话状态；回退则丢弃重同步 |
| 下行 `ServerFrame` | `Typing { sender_id, sent_at, expires_in_ms }` | 绕过 SYNC 缓冲，用 `sent_at` 丢弃迟到事件，不触发补洞 |
| 下行 `ServerFrame` | `ProtocolError { code }` | 记录错误并断开重连 |

## 2. `READY → SYNCING → LIVE` 状态机与断线补洞

严格对齐 `docs/truth/frontend/dispatch-sync.md`：

1. **READY 同步切入 `SYNCING`**：在 `Ready` 回调内同步切换状态至 `SYNCING`，清空并启用有界实时缓冲（默认上限 `500` 条，仅缓冲 `MessageCreated` 与 `ConversationRead`），以当前已提交的 `sync-cursors.json` 为基线发起 `GET /api/conversations/unread-snapshot`。
2. **缓冲溢出保护**：若同步窗口内缓冲超过上限，**绝不静默丢弃并冒充同一次 SYNC**，而是关闭 WS 触发重连重新同步。
3. **单调完整状态替换**：若快照的 `latest_seq < baseline.latest_seq` 或 `read_seq < baseline.lastReadSeq`，整条丢弃该会话快照、保留缓冲并重新拉取快照。
4. **冷启动基线与 `after_seq` 补洞**：
   - **首次启动无本地游标**时，以快照的 `read_seq` 作为基线（已读历史绝不重放），仅拉取 `max(read_seq, latest_seq - coldStartTailLimit)` 之后的最近未读尾部（默认上限 20 条）并全部标记 `isBacklog: true`，避免对已有历史的老账号触发海量旧消息回复或重置防骚扰计数。
   - **常规补洞**按每轮每会话最多 20 页（1000 条）拉取 `GET /api/conversations/{type}/{ref}/messages?after_seq=<lastAppliedSeq>&limit=50`。若单轮触达 20 页上限仍未追平，**绝不把 `latestSeq` 写越过 `lastAppliedSeq`**，而是保持 `SYNCING` 并在后续轮次继续补齐（若同时属于长断线积压且缺口 > 1000 条，则跳至最近尾部按 `isBacklog: true` 收敛）。
5. **缓冲归并与退出 SYNC**：逐条归并缓冲事件（`<= latest_seq` 去重，`== latest_seq + 1` 应用，`> latest_seq + 1` 重新补洞）。仅当快照已应用、缓冲已清空且无未解决缺口时才进入 `LIVE`。若快照或历史请求返回 `503`/网络错误或 5 轮未收敛，不会静默卡死在 `SYNCING` 或导致未捕获异常退出，而是记录 `onError` 并按指数退避定时器（2s → 30s）自动重跑。
6. **周期校准与初始连接退避**：进入 `LIVE` 后按 `periodicSnapshotMs`（默认 60s）周期拉取 `unread-snapshot`，兜底尾部丢失事件。首次启动遇到瞬时网络/`5xx` 失败时保持账号受管并按指数退避自动重连；仅 `401`/`403` 硬鉴权失败立即报错停止重试。
7. **长断线积压策略**：仅在离开在线态时记录 `disconnectedAt`（连续重连失败不重置），并把 `__meta.lastOnlineAt` 持久化至 `sync-cursors.json` 覆盖进程重启。断线/停机时长超过 `backlogThresholdMs`（默认 30 分钟）后恢复的消息均标记 `isBacklog: true`，L2 只落盘原话日志与推进游标，不自动回复、不重置主动防骚扰计数。

## 3. Biz REST 契约与限流

`BizRestClient`（`packages/core/src/transport/biz-client.ts`）封装：

- `POST /api/sessions`：使用 `account_key` 换取登录 JWT 与 `dispatch.{gateway_url, credential}`，在令牌有效期的 75% 自动续期；遇到 `401` 自动换票一次。
- `POST /api/conversations/{type}/{id}/messages`：发消息（携带 `client_message_id` 与可选 `reply_to_message_id`）。
  - 遇到明确 `429`（未入库）时遵循 `Retry-After` 退避并最多重试 **1 次**，同时通知 L2 冻结低优流量。
  - 遇到 `5xx` 或网络超时 **绝不自动重试**，防止重复入库发重消息。
- `GET /api/conversations/{type}/{id}/messages`：支持 `before_seq`、`after_seq`、`limit`。
- `POST /api/conversations/{type}/{id}/read`：上报 `{ read_seq, read_message_id }`。
- `GET /api/conversations/unread-snapshot`、`/api/accounts/me`、`/api/accounts/{id}`、`/api/friendships`、`/api/rooms`、`/api/rooms/{id}`、`/api/rooms/{id}/members`。

### 明确不实现 `leave_group`

MondChat 后端对 agent 账号调用 `DELETE /api/rooms/{id}/members/me` 必然返回 `403 forbidden`。因此 L1 Transport 接口与实现中彻底移除 `leaveGroup`，退群必须由真人归属者/群主在客户端完成；Jadekaninchen 仅提供本地群白名单（`groupPolicy.allowedRoomIds`）过滤。

## 4. 本地 Control API Harness 契约与热切换

本地回环控制面（`apps/daemon/src/harness-route.ts`，全部受 loopback `Host`、同源校验与 `X-JK-Token` 保护）提供按厂牌管理的完整契约：

- `GET /api/harnesses`（可选 `?refresh=1`）：返回内置与自定义厂牌元数据 `brands`、当前配置 `profiles` 与 15s 缓存探测报告 `probes`（`availability: ready | needs_auth | not_installed | outdated | error`）。
- `POST /api/harnesses/probe`：主动刷新全部或指定 `profileIds`/`brand` 的安装、版本与登录态探测（支持并发去重）。
- `POST /api/harnesses/:profileId/models`：按需发现可用模型与 `efforts` 档位（5 分钟缓存，编辑态支持传 `draft` 预览；桌面端使用独立 30s HTTP 超时）。
- `POST /api/harnesses/:profileId/test`：一键端到端连接与握手测试（支持 `draft`，测试完成后立即销毁临时进程；桌面端 30s 超时）。
- `POST /api/harnesses/:profileId/reset`：将内置厂牌恢复出厂默认，并热重载绑定该配置的运行中账号。
- `PUT /api/accounts/:id`：当运行中账号修改 `presetId` 时，在保持 MondChat `TransportPort` 不断线的前提下热切换底层 Runtime 并重置活跃会话，返回 `{ account, runtimeReloaded, resetSessions }`；若新 Runtime 构建失败则原子回滚旧 Runtime 与 `presetId`。
