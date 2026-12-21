# Dispatch 客户端同步契约

Windows 客户端按本契约归并快照与实时事件。所有 `message_id`、`conversation_id`、`sender_id` 与 `*_seq` 在客户端边界使用十进制字符串。实现落点：READY/SYNC 缓冲、重连与快照编排状态机、私聊输入提示在 `desktop/lib/state/sync_cubit.dart`；消息归并（`applyMessage`/`upsertUi`）与缺口修复（`repairGap`）、补拉（`catchUpToLatest`）在 `messages_cubit.dart`；会话状态归并（`applyReadState`）、已读上报与周期快照在 `conversations_cubit.dart`；登录会话与凭据续期在 `auth_cubit.dart`。

## READY 与 SYNC 空窗

READY 回调必须同步完成：

1. 进入 `SYNCING`。
2. 启动有界实时事件缓冲，只缓冲 `MessageCreated` 与 `ConversationRead`。
3. 请求 `GET /api/conversations/unread-snapshot`。

SYNC 基线取已提交基线，不能被缓冲事件推进。重试保留原缓冲并继续追加；缓冲溢出关闭 WS，重连重新同步，不能清空后冒充同一次 SYNC。

## 完整状态替换

`ConversationState` 固定包含 `conversation_id`、`conversation_type`、`conversation_ref`、`read_seq`、`latest_seq`、`unread_count`、可选 `latest_message`。`conversation_id` 是 PG 内部身份；`conversation_type` 为 `dm`/`room`，`conversation_ref` 分别是对端账号 id/群 id，用于调用已读与历史接口。`MessageCreated` 携带相同路由元数据。`latest_seq` 是会话全局高水位，不是当前用户最后一条可见消息。

快照仅在 `snapshot.latest_seq >= baseline.latest_seq` 且 `snapshot.read_seq >= baseline.read_seq` 时整体替换会话。任一次序后退则整体丢弃该会话快照，保留缓冲并重新同步；不拼接不同版本的计数与位置。

`ConversationRead` 仅在 `event.read_seq >= local.read_seq` 且 `event.latest_seq >= local.latest_seq` 时整体替换；否则丢弃整个状态并重新同步。快照落地后缓冲里仍后退的 `ConversationRead` 是陈旧事件：直接丢弃并继续归并，不得为它反复重试或重连。「陈旧」不是绝对保证：推送乱序时被丢事件的 `read_seq` 可能领先于快照，由周期快照兜底校准，不会永久丢失。

## MessageCreated 归并

- `conv_seq <= latest_seq`：只按 `message_id` upsert UI，不调整未读。
- `conv_seq == latest_seq + 1`：应用 `unread_delta`、推进 `latest_seq`、更新 `latest_message`；若当前可见且消息已实际渲染，不增加未读并上报 `read_seq`。
- `conv_seq > latest_seq + 1`：不先应用增量，保持/进入 SYNCING，用快照与 `after_seq` 修复缺口。
- `MessageCreated` 与 `latest_message` 可带 `reply_to = { message_id, sender_id, text }`；`reply_to = null` 不显示引用块。摘要已由服务端按当前账号可见范围裁剪，客户端不再回查原文。

普通历史翻页只 upsert UI，不改变未读、不上报已读、不弹桌面通知。

## 输入状态

`Typing` 是私聊瞬时提示，不带 `conv_seq`，不进入 `ConversationState`、未读、历史或 SYNC 缓冲。收到后按 `expires_in_ms` 显示，并用 `sent_at` 丢弃消息之后的迟到事件；发送者的消息到达、连接关闭或登出时清除。它不参与缺口判断，也不触发补拉。

## 退出 SYNC

只有快照已应用、缓冲已归并、无未解决 `conv_seq` 缺口、无 `latest_seq/read_seq` 混合版本状态时才进入 `LIVE`。周期快照始终保留，校准“最后事件丢失且没有后续 seq 暴露缺口”的情况。

新成员加群前的消息完全不可见，`read_seq` 可以保持 0；全局 `latest_seq` 只用于判断事件缺口，不表示已经看过加群前消息。私聊删除好友或被拉黑后，既有历史与清角标入口仍保留，与 V1 语义一致。

总未读为所有有效会话 `unread_count` 之和，不单独维护总计数器。

## 已读上报

仅在会话已打开且目标消息实际渲染、当前可见会话新消息完成渲染、后台回前台存在已展示未上报位置时上报。打开会话或快照落到当前会话且有未读缺口时，先用 `after_seq` 从本地已加载消息的连续 `conv_seq` 段末尾补到 `latest_seq`（列表中间的缺口不算已补齐），补拉成功后再上报；本地已是最新时不发补拉请求。补拉页首 `conv_seq` 越过游标后继、或游标未到 `latest_seq` 却返回空页时，缺口来自可见性边界（如退群重进后离开期间的消息永久不可见，`conv_seq` 由行锁串行分配、已提交连续段没有空洞）：记录 `(latest_seq, 连续段末尾)` 指纹，指纹不变不再重复补拉，`open` 打开照常向旧翻页并标记到底；`latest_seq` 前进或消息列表变化即失效重试。同一会话合并触发，只上报最大位置。请求体：

```json
{"read_seq":"328","read_message_id":"91003"}
```
