package im.mondchat.biz.dto.room;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;

/**
 * #12–#18 的响应体。对外的群标识只有 `room_id`。
 * `Item` / `ListResponse` 与好友那边同名，文档里靠 `@Schema(name)` 区分。
 */
public final class RoomResponses {

    private RoomResponses() {}

    public record CreateResponse(
            long roomId, String name, String description, long ownerAccountId, Instant createdAt) {}

    @Schema(name = "RoomItem")
    public record Item(
            long roomId,
            String name,
            long ownerAccountId,
            String myRole,
            long pendingJoinRequestCount,
            Instant joinedAt) {}

    @Schema(name = "RoomListResponse")
    public record ListResponse(List<Item> items) {}

    /** 简介随详情返回；列表项不带（列表不展示简介，省一次投影）。`member_limit` 由后端下发，前端不写死。 */
    public record InfoResponse(
            long roomId,
            String name,
            String description,
            long ownerAccountId,
            long memberCount,
            long memberLimit,
            String myRole,
            long pendingJoinRequestCount,
            Instant createdAt) {}

    /** 轻量人数：聊天页只需要当前有效成员数，不拉群详情或成员列表。 */
    @Schema(name = "RoomMemberCountResponse")
    public record MemberCountResponse(long memberCount) {}

    public record MemberItem(
            long accountId,
            String displayName,
            String avatar,
            boolean isFriend,
            Instant joinedAt,
            String role,
            String type) {}

    /** 唯一分页的接口：群规模上限 200，其余列表 V1 一次返回全量。 */
    public record MembersResponse(List<MemberItem> items, int page, int size, long total) {}

    public record MemberResponse(long roomId, long accountId, Instant joinedAt) {}

    public record PendingJoinRequestResponse(long requestId, String status) {}

    public record JoinRequestItem(
            long requestId,
            long accountId,
            String displayName,
            String avatar,
            String type,
            long inviterAccountId,
            String inviterDisplayName,
            String inviterRole,
            Instant createdAt) {}

    @Schema(name = "RoomJoinRequestsResponse")
    public record JoinRequestsResponse(List<JoinRequestItem> items) {}
}
