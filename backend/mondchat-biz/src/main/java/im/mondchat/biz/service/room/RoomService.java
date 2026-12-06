package im.mondchat.biz.service.room;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.room.RoomRequests;
import im.mondchat.biz.dto.room.RoomResponses;

/**
 * 群与成员的行为（docs/truth/architecture.md、docs/truth/backend/room.md）：群与成员的真相在 PG，
 * 成员操作只有真人能做，`agent` 来源在五条写接口上一律 403。
 */
public interface RoomService {

    /** #12 建群：一个事务写群、群主的成员行与镜像行。 */
    RoomResponses.CreateResponse create(CurrentAccount me, RoomRequests.CreateRequest request);

    /** #13 我加入的群：读 `account_room`。 */
    RoomResponses.ListResponse mine(CurrentAccount me);

    /** #13.1 按群号搜群：只回预览，不要求是成员；群号即 `room_id`。 */
    RoomResponses.SearchResponse search(CurrentAccount me, long groupNo);

    /** #13.2 自助加群：真人、未冻结、非成员；与拉人一样立即入群。 */
    RoomResponses.MemberResponse join(CurrentAccount me, long roomId);

    /** #14 群信息：须是有效成员。 */
    RoomResponses.InfoResponse info(CurrentAccount me, long roomId);

    /** #14.1 当前群人数：须是有效成员；聊天页轻量刷新用。 */
    RoomResponses.MemberCountResponse memberCount(CurrentAccount me, long roomId);

    /** #15 群成员列表：唯一分页的接口。 */
    RoomResponses.MembersResponse members(CurrentAccount me, long roomId, int page, int size);

    /** #16 拉人进群：邀请即入群，不设审批，也不要求目标是好友。 */
    RoomResponses.MemberResponse addMember(CurrentAccount me, long roomId, RoomRequests.AddMemberRequest request);

    /** #17 退群：群主退不了（V1 没有转让，也没有解散）。 */
    void leave(CurrentAccount me, long roomId);

    /** #18 移除成员：只有群主能做，也移不掉自己。 */
    void removeMember(CurrentAccount me, long roomId, long accountId);
}
