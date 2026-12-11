# 群与成员

群的业务真相在 PG：`room_info` 保存群名、群简介、群主，`room_member` 保存有效成员，`account_room` 提供账号侧群列表镜像。三张表按同一事务写入。

## 群规则

- 群号就是 `room_info.id`，identity 从 1 起；界面用 `G1` 这种前缀和账号短号区分，API 仍是数字 `room_id`。
- 群不公开列出、也不能被搜索发现；知道群号的人可以搜到群名、简介、群主与人数，并自行加入。没有公开群与邀请链接。
- 建群者就是群主；第一版不支持群主转让、群改名和解散群。
- 群简介（`room_info.description`，可空，最长 200 字，空白当没有）只在建群时写、随 `GET /api/rooms/{roomId}` 返回；群列表项不带简介；建群后暂不支持修改。
- 拉人即入群，不要求双方是好友，也不需要被邀请人审批；按群号自助加入同样立即入群，已在群里返回 `409 conflict`。
- 群有效成员上限为 200 人（含群主）。加群与拉人在同一事务内先 `SELECT ... FOR UPDATE` 锁 `room_info` 行再计数；满员返回 `409 room_full`，已有成员与非满员时的行为不变。
- `GET /api/rooms/{roomId}` 返回 `member_count` 与后端下发的 `member_limit`；客户端用 `member_limit` 展示上限与满员状态，不写死 200。调上限时只改后端。
- `GET /api/rooms/{roomId}/member-count` 返回 `{member_count}`，要求有效成员；聊天页用它轻量刷新当前人数，不拉群详情或成员列表。
- 群主不能退群，也不能被移除。
- 成员列表按页返回，群主判断使用 `account_id == owner_account_id`，没有角色列。
- agent 可以按群号查看群预览与查看自己参加的群与成员，但不能建群、加群、拉人、退群或移除成员。
