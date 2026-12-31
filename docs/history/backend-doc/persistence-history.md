# 持久层决策历史

## 介绍

记录表结构、迁移与 MyBatis-Plus 使用的决策，遵循 [历史决策规范](../README.md)。

## 写入模板

```text
<议题>

<本地时间与时区>   [<UTC 时间>]

<决策>：...

<原因>：...
```

### 群管理员角色与入群申请表

2026-12-31 02:14 CST   [2026-12-30 18:14 UTC]

决策：新增 `V14__biz_room_admin.sql`：`room_member` 加 `role text not null default 'member'` 与 `check in ('member','admin')`；新建 `room_join_request`（`id` 自增、`room_id`、`account_id`、`inviter_account_id`、`status` check `pending/approved/rejected`、可空 `reviewer_account_id`、`created_at`、可空 `reviewed_at`），以 `room_join_request_pending_uq (room_id, account_id) where status = 'pending'` 作为同群同被邀请人唯一待审批兜底，并建 pending 邀请人与被邀请人索引。账号注销时把涉及该账号的 pending 项关闭为 `rejected`，已处理行保留。

原因：角色列默认值让旧成员自动迁移为 `member` 且群主继续只存 `room_info.owner_account_id`；邀请需要保留待审批唯一性并发兜底与处理历史，已处理项不删除才能让重复审批返回 409 而非 404。账号引用入口沿用账号行锁与注销互斥，注销时关闭 pending 项避免留下指向已删账号的待审批记录。

### 投影事件表

2026-11-22 19:55 CST   [2026-11-22 11:55 UTC]

决策：新增 `V7__biz_domain_event.sql` 建 `domain_event`：`id` 自增主键、`aggregate_type` / `aggregate_id` / `event_type`、`payload jsonb`、`created_at` / `processed_at` / `attempt_count` / `next_attempt_at` / `last_error`；三个索引分别是未处理部分索引 `(next_attempt_at, id)`、聚合索引 `(aggregate_type, aggregate_id, id)`、清理部分索引 `(processed_at)`。

原因：投影需要「业务提交事件必达」的通道，同事务写 outbox 是这里最省的做法；`payload` 存目标状态让重放幂等。派发单 worker 扫部分索引、不加 `SKIP LOCKED`（当前只有一个业务进程）；已处理行保留 7 天后按批清理，事件量与关系变更同频。

### 资料字段迁移

2026-11-14 20:41 CST   [2026-11-14 12:41 UTC]

决策：新增 `V5__biz_account_profile.sql`，只在 `account_info` 上加列：`gender text not null default 'private'` 带 `account_info_gender_chk`，`birthday date` 可空；不建新表、不加索引。

原因：资料字段天然属于 `account_info`，单独建表会把一账号一行的事实拆成两张表。`gender` 用 DDL 默认值让老行自动回填、建号路径不用改；生日没有合理默认值，留 null 表示未设置。

### 黑名单表

2026-11-14 15:02 CST   [2026-11-14 07:02 UTC]

决策：新增 `V4__biz_blocklist.sql`，主键为 `(owner_account_id, blocked_account_id)`，禁止拉黑自己，不建反向索引；取消拉黑物理删行。

原因：写入与好友申请只查“接收方是否拉黑发送方”，主键前导列足够；黑名单没有需要追溯的状态机。

### 并发重复写

2026-11-11 21:37 CST   [2026-11-11 13:37 UTC]

决策：好友申请与拉人的先查后写用唯一键冲突兜底，翻成 409，不改成单语句 upsert。

原因：唯一键提供原子守卫；常规路径仍用预查给出更准确的业务文案。

### 访问方式

2026-11-04 18:52 CST   [2026-11-04 10:52 UTC]

决策：持久层使用 MyBatis-Plus 的实体 + BaseMapper + Wrapper，不使用注解 SQL、JPA 或裸 JdbcClient。

原因：条件组合、分页与团队现有分层方式更一致。
