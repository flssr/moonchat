package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;

/**
 * #12–#18 群七条：三张表同事务、成员集合逐条一致，
 * 以及「成员操作只有真人能做」与群主不能退群。
 */
class RoomApiTest extends ApiTestSupport {

    @Autowired
    RoomMemberMapper roomMemberMapper;

    @Test
    void 未知路径返回404而不是500() throws Exception {
        mockMvc.perform(get("/api/"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
        mockMvc.perform(get("/.env"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 建群后群主是成员() throws Exception {
        Caller owner = newCaller();

        long roomId = createRoom(owner, "读书会");

        // 「群主一定是成员」是事务产物：两张成员表都有他，且时间一致
        assertThat(jdbc.queryForObject("""
                select count(*) from room_member m join account_room a
                    on a.account_id = m.account_id and a.room_id = m.room_id
                where m.room_id = ? and m.account_id = ? and m.deleted_at is null
                    and a.joined_at = m.joined_at and a.deleted_at is null
                """, Long.class, roomId, owner.accountId()))
                .isEqualTo(1);

        // 对外的群标识只有 room_id
        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.room_id").value(roomId))
                .andExpect(jsonPath("$.name").value("读书会"))
                .andExpect(jsonPath("$.owner_account_id").value(owner.accountId()))
                .andExpect(jsonPath("$.member_count").value(1))
                .andExpect(jsonPath("$.member_limit").value(200));
    }

    @Test
    void 建群可以带简介且详情原样返回() throws Exception {
        Caller owner = newCaller();

        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"读书会","description":"  每周三晚上，聊一本读过的书。  "}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.name").value("读书会"))
                // 首尾空白被 trim，简介只存在 PG
                .andExpect(jsonPath("$.description").value("每周三晚上，聊一本读过的书。"))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        long roomId = ((Number) JsonPath.read(body, "$.room_id")).longValue();

        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.description").value("每周三晚上，聊一本读过的书。"));
        assertThat(jdbc.queryForObject("select description from room_info where id = ?", String.class, roomId))
                .isEqualTo("每周三晚上，聊一本读过的书。");
    }

    @Test
    void 群人数接口返回当前有效成员且只对成员开放() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller outsider = newCaller();
        long roomId = createRoom(owner, "人数群");

        mockMvc.perform(get("/api/rooms/" + roomId + "/member-count")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.member_count").value(1));

        makeFriends(owner, member);
        addMember(owner, roomId, member.accountId());
        mockMvc.perform(get("/api/rooms/" + roomId + "/member-count")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.member_count").value(2));

        mockMvc.perform(get("/api/rooms/" + roomId + "/member-count")
                        .header(HttpHeaders.AUTHORIZATION, bearer(outsider.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
    }

    @Test
    void 移除的搜索与自助加群入口不再可用() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner, "读书会");

        mockMvc.perform(get("/api/rooms/search?group_no=1").header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("room_id"));

        mockMvc.perform(post("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value("method_not_allowed"));
    }

    @Test
    void 拉人只允许已接受且未拉黑的好友() throws Exception {
        Caller owner = newCaller();
        Caller stranger = newCaller();
        Caller friend = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, friend);

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(stranger.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));

        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(friend.accountId())))
                .andExpect(status().isCreated());

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(friend.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("blocked"));
    }

    @Test
    void 非好友即使存在拉黑关系也只返回not_friend() throws Exception {
        Caller owner = newCaller();
        Caller blockedByOwner = newCaller();
        Caller blockingOwner = newCaller();
        long roomId = createRoom(owner, "读书会");

        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blockedByOwner.accountId())))
                .andExpect(status().isCreated());
        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(blockingOwner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(owner.accountId())))
                .andExpect(status().isCreated());

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blockedByOwner.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blockingOwner.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));
    }

    @Test
    void 非成员拉不存在账号回forbidden而不是not_found() throws Exception {
        Caller owner = newCaller();
        Caller outsider = newCaller();
        long roomId = createRoom(owner, "读书会");

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(outsider.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":99999999}
                                """))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
    }

    @Test
    void 拉冻结好友返回account_frozen而冻结陌生人仍是not_friend() throws Exception {
        Caller owner = newCaller();
        Caller friend = newCaller();
        Caller stranger = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, friend);
        freezeAccount(friend.accountId());
        freezeAccount(stranger.accountId());

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(friend.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(stranger.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));
    }

    @Test
    void 好友与群主自己的agent都能被拉进群() throws Exception {
        Caller owner = newCaller();
        Caller friend = newCaller();
        Agent agent = newAgent(owner, "小助手");
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, friend);

        addMember(owner, roomId, friend.accountId());
        addMember(owner, roomId, agent.accountId());

        mockMvc.perform(get("/api/rooms/" + roomId + "/member-count")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.member_count").value(3));
    }

    @Test
    void 不写简介或只写空白时是null() throws Exception {
        Caller owner = newCaller();

        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"没简介"}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.description").value(nullValue()));
        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"空白简介","description":"   "}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.description").value(nullValue()));
    }

    @Test
    void 群简介超过两百字是校验失败() throws Exception {
        Caller owner = newCaller();

        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"超长简介","description":"%s"}
                                """.formatted("简介".repeat(101))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("description"));
    }

    @Test
    void 我的群只看account_room且成员之外看不到群信息() throws Exception {
        Caller owner = newCaller();
        Caller outsider = newCaller();
        long roomId = createRoom(owner, "读书会");
        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].room_id").value(roomId))
                .andExpect(jsonPath("$.items[0].joined_at").exists());

        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(outsider.token())))
                .andExpect(jsonPath("$.items.length()").value(0));

        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(outsider.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(outsider.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
        mockMvc.perform(get("/api/rooms/99999999").header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 拉人后成员两张表逐条一致() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, member);

        addMember(owner, roomId, member.accountId());

        assertThat(jdbc.queryForObject("""
                select count(*) from room_member m join account_room a
                    on a.account_id = m.account_id and a.room_id = m.room_id
                where m.room_id = ? and m.deleted_at is null and a.deleted_at is null
                """, Long.class, roomId)).isEqualTo(2);

        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2))
                .andExpect(jsonPath("$.page").value(1))
                .andExpect(jsonPath("$.size").value(50))
                .andExpect(jsonPath("$.items.length()").value(2));
    }

    @Test
    void 已在群里是冲突不存在的账号是未找到非成员拉人是禁止() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller outsider = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, member);
        addMember(owner, roomId, member.accountId());

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(member.accountId())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(owner.accountId())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":99999999}
                                """))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(outsider.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(outsider.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
    }

    @Test
    void 退群后两张成员表写tombstone且再查是not_room_member() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, member);
        addMember(owner, roomId, member.accountId());

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isNoContent());

        assertThat(jdbc.queryForObject(
                        "select deleted_at from room_member where room_id = ? and account_id = ?",
                        Timestamp.class,
                        roomId,
                        member.accountId()))
                .isNotNull();
        assertThat(jdbc.queryForObject(
                        "select deleted_at from account_room where room_id = ? and account_id = ?",
                        Timestamp.class,
                        roomId,
                        member.accountId()))
                .isNotNull();

        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
    }

    @Test
    void 群主退群与移除自己都是owner_cannot_leave() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner, "读书会");

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("owner_cannot_leave"));

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + owner.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("owner_cannot_leave"));
    }

    @Test
    void 移除成员只有群主能做且移完是未找到() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller other = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, member);
        makeFriends(owner, other);
        addMember(owner, roomId, member.accountId());
        addMember(owner, roomId, other.accountId());

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + other.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + other.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + other.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 重进群复用原行并刷新加入时间() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, member);
        addMember(owner, roomId, member.accountId());
        Timestamp firstJoin = jdbc.queryForObject(
                "select joined_at from room_member where room_id = ? and account_id = ?",
                Timestamp.class,
                roomId,
                member.accountId());

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isNoContent());
        addMember(owner, roomId, member.accountId());

        Map<String, Object> reused = jdbc.queryForMap("""
                select count(*) over () as rows, joined_at, deleted_at
                from room_member where room_id = ? and account_id = ?
                """, roomId, member.accountId());
        assertThat(((Number) reused.get("rows")).intValue()).isEqualTo(1);
        assertThat(reused.get("deleted_at")).isNull();
        assertThat((Timestamp) reused.get("joined_at")).isAfter(firstJoin);
    }

    @Test
    void agent来源在四条写接口上都是禁止() throws Exception {
        Caller owner = newCaller();
        Agent agent = newAgent(owner, "小助手");
        long roomId = createRoom(owner, "读书会");

        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"agent 的群"}
                                """))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(agent.accountId())))
                .andExpect(status().isForbidden());

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + agent.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden());
    }

    @Test
    void 成员列表带isfriend且分页取1到100() throws Exception {
        Caller owner = newCaller();
        Caller friend = newCaller();
        Caller stranger = newCaller();
        long roomId = createRoom(owner, "读书会");
        makeFriends(owner, friend);
        addMember(owner, roomId, friend.accountId());
        // Non-friend members are no longer addable via API; seed the row to check is_friend=false.
        jdbc.update(
                "insert into room_member (room_id, account_id, joined_at) values (?, ?, now())",
                roomId,
                stranger.accountId());

        mockMvc.perform(get("/api/rooms/" + roomId + "/members?page=1&size=10")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].is_friend".formatted(friend.accountId()))
                        .value(true))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].is_friend".formatted(stranger.accountId()))
                        .value(false));

        mockMvc.perform(get("/api/rooms/" + roomId + "/members?page=2&size=2")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andExpect(jsonPath("$.items.length()").value(1));

        mockMvc.perform(get("/api/rooms/" + roomId + "/members?page=0")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("page"));
        mockMvc.perform(get("/api/rooms/" + roomId + "/members?size=101")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("size"));
    }

    @Test
    void 群名空白或超长是校验失败() throws Exception {
        Caller owner = newCaller();

        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"   "}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("name"));

        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"%s"}
                                """.formatted("群".repeat(21))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("name"));
    }

    @Test
    void 冻结的账号建不了群也拉不了人() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        long roomId = createRoom(owner, "读书会");

        freezeAccount(owner.accountId());
        mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"冻结的群"}
                                """))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(member.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
    }

    /**
     * 两个并发请求可能都读到「无行」：主键兜底，落败方拿 409，而不是 500。
     * 窗口约 1ms，不保证每次都撞上，所以断言只写「不落在 5xx」与「最终只有一行」。
     */
    @Test
    void 并发拉同一个人不会出现服务端错误() throws Exception {
        Caller owner = newCaller();
        Caller target = newCaller();
        long roomId = createRoom(owner, "并发群");
        makeFriends(owner, target);

        List<Integer> codes =
                racePost("/api/rooms/" + roomId + "/members", owner.token(), """
                {"account_id":%d}
                """.formatted(target.accountId()));

        assertThat(codes).allMatch(code -> code == 201 || code == 409).contains(201);
        assertThat(jdbc.queryForObject("""
                select count(*) from room_member where room_id = ? and account_id = ? and deleted_at is null
                """, Long.class, roomId, target.accountId()))
                .isEqualTo(1);
    }

    /**
     * 钉住 catch 依赖的那件事：这个栈里 PG 的 23505 被翻成 `DuplicateKeyException`
     * （相同的 MyBatis + DataSource 也给好友申请那条兜底用）。
     */
    @Test
    void 重复插入成员行翻成DuplicateKeyException() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner, "撞键");

        assertThatThrownBy(() -> roomMemberMapper.insert(RoomMember.builder()
                        .roomId(roomId)
                        .accountId(owner.accountId())
                        .joinedAt(OffsetDateTime.now())
                        .build()))
                .isInstanceOf(DuplicateKeyException.class);
    }

    @Test
    void 群满200人后拉人返回room_full() throws Exception {
        Caller owner = newCaller();
        Caller lastAllowed = newCaller();
        Caller extra = newCaller();
        long roomId = createRoom(owner, "满员群");
        fillRoomTo(roomId, 199);
        makeFriends(owner, lastAllowed);
        makeFriends(owner, extra);

        addMember(owner, roomId, lastAllowed.accountId());
        assertThat(jdbc.queryForObject("""
                select count(*) from room_member where room_id = ? and deleted_at is null
                """, Long.class, roomId)).isEqualTo(200);

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(extra.accountId())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("room_full"));

        assertThat(jdbc.queryForObject("""
                select count(*) from room_member where room_id = ? and deleted_at is null
                """, Long.class, roomId)).isEqualTo(200);
        assertThat(jdbc.queryForObject("""
                select count(*) from room_member
                 where room_id = ? and account_id = ? and deleted_at is null
                """, Long.class, roomId, extra.accountId()))
                .isZero();
    }

    private long createRoom(Caller owner, String name) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"%s"}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.owner_account_id").value(owner.accountId()))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private void addMember(Caller actor, long roomId, long accountId) throws Exception {
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(actor.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(accountId)))
                .andExpect(status().isCreated());
    }

    private void fillRoomTo(long roomId, int total) {
        long current = jdbc.queryForObject("""
                select count(*) from room_member where room_id = ? and deleted_at is null
                """, Long.class, roomId);
        int missing = (int) (total - current);
        assertThat(missing).isGreaterThanOrEqualTo(0);
        if (missing == 0) {
            return;
        }
        jdbc.update("""
                insert into room_member (room_id, account_id, joined_at)
                select ?, 8000000000 + g, now() from generate_series(1, ?) g
                """, roomId, missing);
    }
}
