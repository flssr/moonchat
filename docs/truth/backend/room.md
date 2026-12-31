# 群与成员

群的业务真相在 PG：`room_info` 保存群名、群简介、群主，`room_member` 保存有效成员与群内角色，`account_room` 提供账号侧群列表镜像，`room_join_request` 保存待审批与已处理的入群邀请。成员与镜像按同一事务写入。

## 群规则

- 群号就是 `room_info.id`，identity 从 1 起；界面用 `G1` 这种前缀和账号短号区分，API 仍是数字 `room_id`。
- 群采用纯邀请制，不公开列出，不提供按群号搜索预览（已移除 `GET /api/rooms/search`）与免审批自助加入（已移除 `POST /api/rooms/{roomId}/members/me`）。没有公开群与邀请链接。
- 建群者就是群主；第一版不支持群主转让、群改名和解散群。群主身份只以 `room_info.owner_account_id` 为准，不在 `room_member.role` 重复存储；`room_member.role` 只有 `member`（默认）与 `admin`，旧数据迁移后全部是 `member`。
- 群简介（`room_info.description`，可空，最长 200 字，空白当没有）只在建群时写、随 `GET /api/rooms/{roomId}` 返回；群列表项不带简介；建群后暂不支持修改。
- 邀请好友入群（`POST /api/rooms/{roomId}/members`）：目标账号必须存在、尚未在群内、与操作者互为 `accepted` 好友、双方均未拉黑对方且目标未冻结（非好友回 `403 not_friend`，任一方拉黑回 `403 blocked`，双方好友但目标冻结回 `403 account_frozen`，已在群内回 `409 conflict`）；校验顺序固定为先 `not_friend` 后 `blocked` 再 `account_frozen`，非好友无法借拉人探测拉黑或冻结状态。创建 agent 时自动建立归属者与该 agent 的 `accepted` 好友关系，因此归属者可直接拉名下 agent 入群。被移除成员无法自行重入，须由群内好友重新邀请。
- 群主邀请直接入群并返回 `201`；管理员和普通成员提交邀请只写 `room_join_request`，返回 `202` 与 `{request_id,status:"pending"}`，不写成员表。已有待审批邀请时回 `409 join_request_pending`（部分唯一索引兜底）。好友、拉黑、冻结、满员与限流校验和顺序在提交邀请时同样执行；群主直接拉入同一人时原待审批项关闭。
- 入群审批按邀请人**当前**群内身份判断，不按提交时身份：群主可处理所有待审批邀请；管理员只能处理邀请人当前为普通成员的邀请，邀请人已被提为管理员后只能由群主审批；普通成员与 agent 不可查看或审批。`GET /api/rooms/{roomId}/join-requests` 只返回当前账号可处理的 pending 项；`POST /api/rooms/{roomId}/join-requests/{requestId}/approve` 与 `/reject` 返回 `204`，已处理过回 `409 conflict`。
- 同意时在 `room_info` 行锁内重新检查：邀请人仍是有效成员、邀请人与被邀请人仍是好友且双方无拉黑、被邀请人未冻结/未注销/未入群、群未满员（满员回 `409 room_full`，仍可拒绝）。邀请人退群或被移除后其提交的 pending 项失效，被邀请人注销同样关闭，均标为 `rejected`，再次审批回 `409 conflict`。
- 拉人与发言、好友申请、拉黑共用按操作者账号 1 分钟固定窗口的账号级限流桶：拉人先拒绝 agent、校验群存在与调用者成员身份并计数，再锁账号与 `room_info` 行并在锁内复核；计数先于目标账号加锁/查库，超限回 `429 rate_limited`；非成员或 agent 以不存在账号为目标仍回 `403 forbidden`，防止顺序探测或区分账号是否存在。
- 群有效成员上限为 200 人（含群主）。拉人与审批入群在同一事务内先锁账号与 `room_info` 行再计数；满员返回 `409 room_full`，已有成员与非满员时的行为不变。
- `GET /api/rooms` 返回当前账号加入的群列表，每项额外带 `my_role`（`owner` / `admin` / `member`）与 `pending_join_request_count`（当前账号可处理的待审批数，普通成员与 agent 恒为 0），供客户端展示跨群审批红点；`GET /api/rooms/{roomId}` 返回 `member_count`、后端下发的 `member_limit`、`my_role` 与 `pending_join_request_count`；客户端用 `member_limit` 展示上限与满员状态，不写死 200，用 `my_role` 判断后端是否支持管理员与审批功能。
- `GET /api/rooms/{roomId}/member-count` 返回 `{member_count}`，要求有效成员；聊天页用它轻量刷新当前人数，不拉群详情或成员列表。
- 成员列表按页返回，每项带 `role`（`owner` / `admin` / `member`）与 `type`（`human` / `agent`）。
- `PUT/DELETE /api/rooms/{roomId}/admins/{accountId}` 仅群主可用且幂等，成功 `204`；目标为 agent 时回 `403 agent_cannot_be_admin`，目标不是有效成员回 `404 not_found`，目标是群主回 `409 conflict`。
- 群主不能退群，也不能被移除；管理员可以自己退群。移除成员（`DELETE /api/rooms/{roomId}/members/{accountId}`）时群主可移除普通成员和管理员，管理员只能移除普通成员（含 agent 成员），普通成员与 agent 不可移除。退群或被移除后管理员身份失效并复位为 `member`，重新入群按普通成员算。
- agent 可以查看自己参加的群与成员，但不能建群、拉人、退群、移除成员、当管理员、查看或审批入群申请。
