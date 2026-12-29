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

    /** #14 群信息：须是有效成员。 */
    RoomResponses.InfoResponse info(CurrentAccount me, long roomId);

    /** #14.1 当前群人数：须是有效成员；聊天页轻量刷新用。 */
    RoomResponses.MemberCountResponse memberCount(CurrentAccount me, long roomId);

    /** #15 群成员列表：唯一分页的接口。 */
    RoomResponses.MembersResponse members(CurrentAccount me, long roomId, int page, int size);

    /** #16 Invite an accepted, unblocked friend into the room; invitation joins immediately. */
    RoomResponses.MemberResponse addMember(CurrentAccount me, long roomId, RoomRequests.AddMemberRequest request);

    /** #17 退群：群主退不了（V1 没有转让，也没有解散）。 */
    void leave(CurrentAccount me, long roomId);

    /** #18 移除成员：只有群主能做，也移不掉自己。 */
    void removeMember(CurrentAccount me, long roomId, long accountId);
}
