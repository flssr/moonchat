# 持久层与数据

PostgreSQL 是业务与消息真相，持久层统一使用 MyBatis-Plus。当前业务表由账号、好友、群、黑名单、资料与消息迁移建立；V10 移除 Turms 专用结构。

| 迁移 | 表 |
| --- | --- |
| `V1__biz_account.sql` | `account`、`account_info` |
| `V2__biz_friendship.sql` | `friendship`、`friendship_reverse` |
| `V3__biz_room.sql` | `room_info`、`room_member`、`account_room` |
| `V4__biz_blocklist.sql` | `blocklist` |
| `V5`–`V6` | 账号资料扩展 |
| `V7__biz_domain_event.sql` | `domain_event`（旧投影 outbox，V10 已删除） |
| `V8__biz_room_description.sql` | 群描述扩展 |
| `V9__biz_dispatch_messaging.sql` | `conversation`、`message`、`account_conversation_state` |
| `V10__drop_turms_legacy.sql` | 删除 `domain_event`、`account.turms_sync_state`、`room_info.turms_group_id/turms_sync_state`，保留业务行 |
| `V11__biz_message_reply.sql` | `message.reply_to_message_id` 与普通索引 |
| `V12__biz_sticker.sql` | `sticker_pack`、`sticker`（个人表情包，软删） |
| `V13__media_optimizations.sql` | `account_info.avatar` 内置 key 迁移与 `sticker_object_key_idx` 索引 |
| `V14__biz_room_admin.sql` | `room_member.role` 与 `room_join_request` |

## 群与成员

- `room_member.role` 为 `text not null default 'member'`，约束只允许 `member` / `admin`；群主仍只存 `room_info.owner_account_id`，旧行迁移后全部是 `member`。
- `room_join_request` 保存 `id`、`room_id`、`account_id`（被邀请人）、`inviter_account_id`、`status`（`pending` / `approved` / `rejected`）、可空 `reviewer_account_id`、`created_at`、可空 `reviewed_at`。
- 部分唯一索引 `room_join_request_pending_uq (room_id, account_id) where status = 'pending'` 保证同群同一被邀请人最多一条待审批邀请，已处理行保留为历史；另有按待审批邀请人与被邀请人的部分索引支撑筛选和账号注销关闭。
- 设置管理员、移除成员、退群与入群审批都先按账号 id 加行锁再锁 `room_info` 行，串行化角色变更、成员数校验与审批状态迁移；邀请人退群/被移除、被邀请人或邀请人账号注销会关闭 pending 项，群主直接拉入将对应 pending 项标为 `approved`。

## 消息与会话

- `conversation` 保存 `id`、类型、私聊规范键与 `last_seq`。
- `message` 保存 `message_id`、`conversation_id`、`conv_seq`、`sender_id`、`client_message_id`、`sent_at`、`content` 与可空 `reply_to_message_id`。
- 引用只存被引用消息 id；摘要不落库，读取时按当前账号的 `visibility_start_seq` 现算并截断，避免复制正文扩大可见范围。
- 唯一索引 `message_conversation_seq_uk (conversation_id, conv_seq)`；`client_message_id` 是普通字段，无 PG 唯一约束。
- `account_conversation_state` 主键 `(account_id, conversation_id)`，保存 `read_seq`、`visibility_start_seq` 与可选 `latest_read_message_id`。
- `read_seq` 由 Biz 校验后只前进。

## 表情包

- `sticker_pack` 保存 `id`、`owner_account_id`、名字、创建时间与可空 `deleted_at`；删除是软删，列表只取 `deleted_at is null`。
- `sticker` 以 UUID 文本 `sticker_id` 为主键，保存 `pack_id`、OSS `object_key`、内容类型、字节数与可空 `deleted_at`；`object_key` 按内容寻址为 `stickers/{packId}/{sha256}.{ext}`，带 `sticker_object_key_idx` 索引支撑按引用计数清理。
- 软删记录仍计入对象引用，历史消息仍按 `sticker_id` 读取原图；数量上限由应用层守（每账号 20 个包、每包 100 个表情）。

Biz 在同一个短事务内 `UPDATE conversation SET last_seq = last_seq + 1 ... RETURNING last_seq` 并插入消息。回滚不会产生可见序号空洞。Redis、gRPC、WS 全在事务外。

## 共同约定

- 表名与列名使用单数 snake_case；身份 id 使用 `bigint`，Web 边界统一十进制字符串。
- 时间列为 `timestamptz`，由应用写入，不建更新时间触发器。
- 枚举用 `text + check`；外键是逻辑外键，DDL 不写 `references` 或级联删除。
- 账号、好友、群、成员与黑名单只以 PG 为准。
- 消息不进入 Mongo，也不依赖旧 Turms 历史数据。
- 好友/成员软删查询排除、私聊授权、群成员授权、`read_seq` 只前进由应用保证；数据库唯一键作为并发最后守卫。

V10 只删除 Turms 专用结构与 `domain_event`，不删除账号、好友、群、成员、黑名单、消息等业务行。账号注销仍是明确硬删例外；新增账号引用写入口必须与注销互斥。
