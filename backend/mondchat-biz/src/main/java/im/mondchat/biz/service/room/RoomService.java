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

    /** #16 Invite an accepted, unblocked friend; owner joins immediately, others create a pending request. */
    AddMemberResult addMember(CurrentAccount me, long roomId, RoomRequests.AddMemberRequest request);

    /** #17 退群：群主退不了（V1 没有转让，也没有解散）。 */
    void leave(CurrentAccount me, long roomId);

    /** #18 Remove a member within the caller's role permissions. */
    void removeMember(CurrentAccount me, long roomId, long accountId);

    /** Owner-only idempotent admin role change. */
    void setAdmin(CurrentAccount me, long roomId, long accountId, boolean admin);

    /** List pending join requests the caller can review. */
    RoomResponses.JoinRequestsResponse joinRequests(CurrentAccount me, long roomId);

    void approveJoinRequest(CurrentAccount me, long roomId, long requestId);

    void rejectJoinRequest(CurrentAccount me, long roomId, long requestId);

    record AddMemberResult(RoomResponses.MemberResponse joined, RoomResponses.PendingJoinRequestResponse pending) {
        public static AddMemberResult joined(RoomResponses.MemberResponse member) {
            return new AddMemberResult(member, null);
        }

        public static AddMemberResult pending(RoomResponses.PendingJoinRequestResponse request) {
            return new AddMemberResult(null, request);
        }
    }
}
