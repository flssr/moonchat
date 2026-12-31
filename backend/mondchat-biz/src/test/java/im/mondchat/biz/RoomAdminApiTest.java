package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** Issue #223 room roles, admin toggles and removal permissions. */
class RoomAdminApiTest extends ApiTestSupport {

    @Test
    void 群详情与成员列表返回角色和类型() throws Exception {
        Caller owner = newCaller("群主");
        Caller admin = newCaller("管理员");
        Caller member = newCaller("成员");
        Agent agent = newAgent(owner, "机器人");
        long roomId = createRoom(owner, "角色群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, agent.accountId());
        setAdmin(owner, roomId, admin.accountId()).andExpect(status().isNoContent());

        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(owner.accountId()))
                        .value("owner"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].type".formatted(owner.accountId()))
                        .value("human"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(admin.accountId()))
                        .value("admin"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].type".formatted(admin.accountId()))
                        .value("human"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(member.accountId()))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(agent.accountId()))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].type".formatted(agent.accountId()))
                        .value("agent"));

        assertInfo(owner, roomId, "owner", 0);
        assertInfo(admin, roomId, "admin", 0);
        assertInfo(member, roomId, "member", 0);

        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.my_role").value("member"))
                .andExpect(jsonPath("$.pending_join_request_count").value(0));
    }

    @Test
    void 设置管理员仅群主可用且幂等_代理人和群主边界() throws Exception {
        Caller owner = newCaller();
        Caller admin = newCaller();
        Caller member = newCaller();
        Caller outsider = newCaller();
        Agent agent = newAgent(owner, "小助手");
        long roomId = createRoom(owner, "管理群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, agent.accountId());
        setAdmin(owner, roomId, admin.accountId()).andExpect(status().isNoContent());

        setAdmin(admin, roomId, member.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        setAdmin(member, roomId, member.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        setAdmin(outsider, roomId, member.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + member.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        setAdmin(owner, roomId, member.accountId()).andExpect(status().isNoContent());
        setAdmin(owner, roomId, member.accountId()).andExpect(status().isNoContent());
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(member.accountId()))
                        .value("admin"));

        mockMvc.perform(delete("/api/rooms/" + roomId + "/admins/" + member.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/admins/" + member.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(member.accountId()))
                        .value("member"));

        setAdmin(owner, roomId, agent.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("agent_cannot_be_admin"));
        setAdmin(owner, roomId, outsider.accountId())
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
        setAdmin(owner, roomId, 99999999L)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
        setAdmin(owner, roomId, owner.accountId())
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
        mockMvc.perform(delete("/api/rooms/" + roomId + "/admins/" + owner.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        Agent unjoinedAgent = newAgent(owner, "未入群机器人");
        setAdmin(owner, roomId, unjoinedAgent.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("agent_cannot_be_admin"));
    }

    @Test
    void 移除成员权限按角色与目标限制() throws Exception {
        Caller owner = newCaller();
        Caller adminOne = newCaller();
        Caller adminTwo = newCaller();
        Caller member = newCaller();
        Agent agent = newAgent(owner, "小助手");
        long roomId = createRoom(owner, "移除群");
        makeFriends(owner, adminOne);
        makeFriends(owner, adminTwo);
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, adminOne.accountId());
        addMemberDirect(owner, roomId, adminTwo.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, agent.accountId());
        setAdmin(owner, roomId, adminOne.accountId()).andExpect(status().isNoContent());
        setAdmin(owner, roomId, adminTwo.accountId()).andExpect(status().isNoContent());

        assertRemove(member, roomId, adminTwo.accountId()).andExpect(status().isForbidden());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + member.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        assertRemove(adminOne, roomId, adminTwo.accountId()).andExpect(status().isForbidden());
        assertRemove(adminOne, roomId, owner.accountId())
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("owner_cannot_leave"));
        assertRemove(adminOne, roomId, member.accountId()).andExpect(status().isNoContent());
        assertRemove(owner, roomId, adminTwo.accountId()).andExpect(status().isNoContent());
        assertRemove(adminOne, roomId, agent.accountId()).andExpect(status().isNoContent());

        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(adminOne.token())))
                .andExpect(status().isNoContent());

        addMemberDirect(owner, roomId, adminOne.accountId());
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(adminOne.accountId()))
                        .value("member"));
        assertInfo(adminOne, roomId, "member", 0);
        assertRemove(adminOne, roomId, owner.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        assertThat(jdbc.queryForObject(
                        "select role from room_member where room_id = ? and account_id = ?",
                        String.class,
                        roomId,
                        adminOne.accountId()))
                .isEqualTo("member");
    }

    @Test
    void 旧数据迁移后成员默认普通成员且群主仍按群主字段() throws Exception {
        Caller owner = newCaller();
        Caller legacyMember = newCaller();
        Caller friend = newCaller();
        long roomId = createRoom(owner, "旧群");
        jdbc.update(
                "insert into room_member (room_id, account_id, joined_at) values (?, ?, now())",
                roomId,
                legacyMember.accountId());
        jdbc.update(
                "insert into account_room (account_id, room_id, joined_at) values (?, ?, now())",
                legacyMember.accountId(),
                roomId);
        makeFriends(owner, friend);

        assertThat(jdbc.queryForObject(
                        "select role from room_member where room_id = ? and account_id = ?",
                        String.class,
                        roomId,
                        legacyMember.accountId()))
                .isEqualTo("member");
        assertThat(jdbc.queryForObject(
                        "select role from room_member where room_id = ? and account_id = ?",
                        String.class,
                        roomId,
                        owner.accountId()))
                .isEqualTo("member");
        assertInfo(owner, roomId, "owner", 0);
        assertInfo(legacyMember, roomId, "member", 0);
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(owner.accountId()))
                        .value("owner"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(legacyMember.accountId()))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].type".formatted(legacyMember.accountId()))
                        .value("human"));
        assertRemove(legacyMember, roomId, owner.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        assertRemove(owner, roomId, legacyMember.accountId()).andExpect(status().isNoContent());
    }

    private Caller newCaller(String displayName) throws Exception {
        String email = uniqueEmail();
        String body = register(email, "secret123", displayName);
        long accountId = ((Number) JsonPath.read(body, "$.account_id")).longValue();
        return new Caller(accountId, login(email, "secret123"));
    }

    private long createRoom(Caller owner, String name) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"%s"}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private void addMemberDirect(Caller owner, long roomId, long accountId) throws Exception {
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(accountId)))
                .andExpect(status().isCreated());
    }

    private ResultActions setAdmin(Caller actor, long roomId, long accountId) throws Exception {
        return mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + accountId)
                .header(HttpHeaders.AUTHORIZATION, bearer(actor.token())));
    }

    private ResultActions assertRemove(Caller actor, long roomId, long accountId) throws Exception {
        return mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + accountId)
                .header(HttpHeaders.AUTHORIZATION, bearer(actor.token())));
    }

    private void assertInfo(Caller actor, long roomId, String role, int pendingCount) throws Exception {
        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(actor.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.my_role").value(role))
                .andExpect(jsonPath("$.pending_join_request_count").value(pendingCount));
    }
}
