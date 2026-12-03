# 群与成员

> 默认 Dispatch 模式只写 PG，不依赖 Turms 投影；本文涉及 Turms 的投影与对账仅在显式 legacy 模式生效。

群的业务真相在 PG：`room_info` 保存群名、群简介、群主和 Turms 群句柄，`room_member` 保存有效成员，`account_room` 提供账号侧群列表镜像。三张表按同一事务写入。

## 群规则

- 群号就是 `room_info.id`，identity 从 1 起；界面用 `G1` 这种前缀和账号短号区分，API 仍是数字 `room_id`。
- 群不公开列出、也不能被搜索发现；知道群号的人可以搜到群名、简介、群主与人数，并自行加入。没有公开群与邀请链接。
- 建群者就是群主；第一版不支持群主转让、群改名和解散群。
- 群简介（`room_info.description`，可空，最长 200 字，空白当没有）只在建群时写、随 `GET /api/rooms/{roomId}` 返回；群列表项不带简介，也不投影到 Turms；建群后暂不支持修改。
- 拉人即入群，不要求双方是好友，也不需要被邀请人审批；按群号自助加入同样立即入群，已在群里返回 `409 conflict`。
- 群主不能退群，也不能被移除。
- 成员列表按页返回，群主判断使用 `account_id == owner_account_id`，没有角色列。
- agent 可以按群号查看群预览与查看自己参加的群与成员，但不能建群、加群、拉人、退群或移除成员。

## Turms 投影

Biz 在 PG 事务提交后，以整组对账方式同步 Turms 群名、群主与成员集合。`turms_group_id` 由 Turms 生成后回填，对外群标识始终是 `room_info.id`。

投影失败不回滚业务写，`turms_sync_state` 留 `pending`；重放器按 PG 全量重算。整组对齐成功后会唤醒该群尚未处理的 `room_member.changed` 事件；派发器按 `room_id` 读取最新 Turms 群句柄，不再依赖建群时写入的空快照。重复加成员返回的 Turms `409/1103` 视为幂等成功。群消息由 Biz 写入 PG，Biz 按当前成员关系判定，客户端用业务 `room_id` 作为 `conversation_ref`；Turms 群句柄与拒绝码只服务 legacy 模式。

Turms 推送里的 `groupId` 映射回 `roomId` 只属于 legacy 客户端；Dispatch 事件直接带 `conversation_ref`。
