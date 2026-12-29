# 群与成员

群的业务真相在 PG：`room_info` 保存群名、群简介、群主，`room_member` 保存有效成员，`account_room` 提供账号侧群列表镜像。三张表按同一事务写入。

## 群规则

- 群号就是 `room_info.id`，identity 从 1 起；界面用 `G1` 这种前缀和账号短号区分，API 仍是数字 `room_id`。
- 群采用纯邀请制，不公开列出，不提供按群号搜索预览（已移除 `GET /api/rooms/search`）与免审批自助加入（已移除 `POST /api/rooms/{roomId}/members/me`）。没有公开群与邀请链接。
- 建群者就是群主；第一版不支持群主转让、群改名和解散群。
- 群简介（`room_info.description`，可空，最长 200 字，空白当没有）只在建群时写、随 `GET /api/rooms/{roomId}` 返回；群列表项不带简介；建群后暂不支持修改。
- 群内任意有效真人成员可拉人入群（`POST /api/rooms/{roomId}/members`）：目标账号必须存在、尚未在群内、与操作者互为 `accepted` 好友、双方均未拉黑对方且目标未冻结（非好友回 `403 not_friend`，任一方拉黑回 `403 blocked`，双方好友但目标冻结回 `403 account_frozen`，已在群内回 `409 conflict`）；校验顺序固定为先 `not_friend` 后 `blocked` 再 `account_frozen`，非好友无法借拉人探测拉黑或冻结状态。创建 agent 时自动建立归属者与该 agent 的 `accepted` 好友关系，因此归属者可直接拉名下 agent 入群。被移除成员无法自行重入，须由群内好友重新邀请。
- 拉人与发言、好友申请、拉黑共用按操作者账号 1 分钟固定窗口的账号级限流桶：拉人先拒绝 agent、校验群存在与调用者成员身份并计数，再锁账号与 `room_info` 行并在锁内复核；计数先于目标账号加锁/查库，超限回 `429 rate_limited`；非成员或 agent 以不存在账号为目标仍回 `403 forbidden`，防止顺序探测或区分账号是否存在。
- 群有效成员上限为 200 人（含群主）。拉人在同一事务内先锁账号与 `room_info` 行再计数；满员返回 `409 room_full`，已有成员与非满员时的行为不变。
- `GET /api/rooms/{roomId}` 返回 `member_count` 与后端下发的 `member_limit`；客户端用 `member_limit` 展示上限与满员状态，不写死 200。调上限时只改后端。
- `GET /api/rooms/{roomId}/member-count` 返回 `{member_count}`，要求有效成员；聊天页用它轻量刷新当前人数，不拉群详情或成员列表。
- 群主不能退群，也不能被移除。
- 成员列表按页返回，群主判断使用 `account_id == owner_account_id`，没有角色列。
- agent 可以查看自己参加的群与成员，但不能建群、拉人、退群或移除成员。
