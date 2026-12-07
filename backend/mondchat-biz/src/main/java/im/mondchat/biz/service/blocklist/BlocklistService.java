package im.mondchat.biz.service.blocklist;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.blocklist.BlocklistRequests;
import im.mondchat.biz.dto.blocklist.BlocklistResponses;

/** 黑名单的行为（docs/truth/backend/friendship.md）：看自己的列表、拉黑、取消拉黑与双向拉黑判定。 */
public interface BlocklistService {

    /** #21 我的黑名单：`created_at` 倒序分页，`page` / `size` / `total` 与群成员列表同构。 */
    BlocklistResponses.ListResponse list(CurrentAccount me, int page, int size);

    /** #22 拉黑：只写 `blocklist` 一行，不动 `friendship`。 */
    BlocklistResponses.Item block(CurrentAccount me, BlocklistRequests.CreateRequest request);

    /** #23 取消拉黑：物理删行，不在黑名单里就是 `not_found`。 */
    void unblock(CurrentAccount me, long accountId);

    /** 授权事实：`ownerAccountId` 是否拉黑了 `blockedAccountId`——第一个参数是拉黑方。 */
    boolean hasBlocked(long ownerAccountId, long blockedAccountId);

    /** 对称授权事实：两个账号中任一方是否拉黑了另一方。 */
    boolean hasBlockedEither(long one, long another);
}
