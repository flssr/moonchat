package im.mondchat.biz.dto.room;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;

/**
 * #12–#18 的响应体。对外的群标识只有 `room_id`。成员列表也没有 `role`——群主就是
 * `owner_account_id`，是不是群主由客户端比较这两个 id 得出。
 * `Item` / `ListResponse` 与好友那边同名，文档里靠 `@Schema(name)` 区分。
 */
public final class RoomResponses {

    private RoomResponses() {}

    public record CreateResponse(
            long roomId, String name, String description, long ownerAccountId, Instant createdAt) {}

    /** 按群号搜到的预览：不要求是成员，`is_member` 决定给「加群」还是「进入群聊」。 */
    @Schema(name = "RoomSearchResponse")
    public record SearchResponse(
            long roomId, String name, String description, long ownerAccountId, long memberCount, boolean isMember) {}

    @Schema(name = "RoomItem")
    public record Item(long roomId, String name, long ownerAccountId, Instant joinedAt) {}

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
            Instant createdAt) {}

    /** 轻量人数：聊天页只需要当前有效成员数，不拉群详情或成员列表。 */
    @Schema(name = "RoomMemberCountResponse")
    public record MemberCountResponse(long memberCount) {}

    public record MemberItem(long accountId, String displayName, String avatar, boolean isFriend, Instant joinedAt) {}

    /** 唯一分页的接口：群规模上限 200，其余列表 V1 一次返回全量。 */
    public record MembersResponse(List<MemberItem> items, int page, int size, long total) {}

    public record MemberResponse(long roomId, long accountId, Instant joinedAt) {}
}
