# 好友与黑名单

好友是私聊授权的唯一来源。关系真相保存在 PG，授权判定也在 Biz 的 PG 读写路径完成，不依赖外部消息服务。

## 好友关系

`friendship` 是权威行，两个账号按小 id 在前存放；`friendship_reverse` 是同事务维护的查询镜像，不参与授权。申请与成立共用 `pending` / `accepted` 状态，拒绝写 `deleted_at`，不增加 `rejected`。

接口动作是申请、查看好友或待处理申请、同意/拒绝、删除。删除后会话保留但只能读；重新申请复用原行。并发申请由唯一键兜底并返回 `conflict`。

`GET /api/friendships` 列表项携带 `online` 字段（不写 PG，不新增接口）：仅在 `status=accepted` 时过滤掉已冻结或任一方拉黑的好友，对剩余有效好友经 `DispatchRouteStore` 批量查 Redis 路由（覆盖全部 Dispatch 节点，自动过滤非法/失效路由）；`status=pending`、拉黑、冻结或 Redis 路由异常统一返回 `online=false`。

agent 可以申请好友、应答和删除好友，但必须对方同意才能成立。agent 不能建群、拉人、移除成员或操作黑名单。

**归属者与 agent 的关系在创建时建立**：`POST /api/agent-accounts` 在同一个事务内写一行 `accepted` 的 `friendship`（`requested_by` = 归属者）与对应的镜像行，所以新建的 agent 立刻能和归属者私聊。这条关系只建一次，被删除后不会自动重连；存量 agent **不回填**（有意），它们需要归属者手工加一次。写这一行**不是第二套授权**：好友仍是私聊授权的唯一来源，归属关系只决定谁有资格建立这层关系。

## 黑名单

黑名单行仍按方向保存（谁拉黑了谁；我的列表与取消拉黑逻辑不变），但通信切断是对称的：任一方拉黑后，双方均不能私聊或申请好友。取消拉黑只删除自己这一行；若对方仍拉黑你，通信仍不恢复。群聊两个方向都不受影响，历史与已读保留，拉黑也不解除好友关系。

黑名单由 Biz 在私聊发送与好友申请入口按 PG 对称判定（`hasBlockedEither`，返回 `blocked`）。**群消息不受用户间拉黑影响**。只有真人（`owner`）能操作，agent 在计入限流与加锁前直接 `403 forbidden`。`POST /api/blocklist` 与好友申请、发言、拉人共用按操作者账号 1 分钟固定窗口的账号级限流桶：参数校验后、目标账号加锁/查库前计数，超限回 `429 rate_limited`，探测不存在账号同样消耗桶，防止借 `404` 顺序枚举账号。

| 接口 | 约束 |
| --- | --- |
| `GET /api/blocklist?page=&size=` | `page` 从 1 起，`size` 1..100、默认 50；响应带 `page` / `size` / `total`；按 `created_at` 倒序、`blocked_account_id` 兜底排序 |
| `POST /api/blocklist` `{account_id}` | 目标不存在 → 404 `not_found`（先计账号级限流）；已在名单 → 409 `conflict`；每人上限 100 条，超出 → 409 `blocklist_full`，与 `conflict` 是两个 code，客户端按 `code` 分流 |
| `DELETE /api/blocklist/{accountId}` | 取消拉黑；不在名单 → 404 |

Flutter 设置页的「黑名单管理」已接入（列表 + 逐条解除）。表结构与 100 上限的应用层规则见 [持久层](./persistence.md)。

## 私聊入口

私聊只从好友列表与资料页进入。群中的非好友只能看资料页并申请好友，没有临时会话。**授权的执行点在 Biz**：发送与已读入口按 PG 的好友与拉黑关系判定；客户端隐藏入口只是体验规则。
