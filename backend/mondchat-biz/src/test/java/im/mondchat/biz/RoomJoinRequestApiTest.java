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
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** Issue #223 invite approval paths, review permissions, invalidation and concurrency. */
class RoomJoinRequestApiTest extends ApiTestSupport {

    @Test
    void 三种邀请路径与审批列表字段() throws Exception {
        Caller owner = newCaller("群主");
        Caller admin = newCaller("群管理");
        Caller member = newCaller("群成员");
        Caller directFriend = newCaller("直接好友");
        Caller adminInvitee = newCaller("管理员邀请");
        Caller memberInvitee = newCaller("成员邀请");
        Agent agent = newAgent(owner, "机器人");
        long roomId = createRoom(owner, "审批群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        makeFriends(owner, directFriend);
        makeFriends(admin, adminInvitee);
        makeFriends(member, memberInvitee);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, agent.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + admin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());

        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(directFriend.accountId())))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.room_id").value(roomId))
                .andExpect(jsonPath("$.account_id").value(directFriend.accountId()));
        assertInfo(owner, roomId, "owner", 0);
        assertThat(memberCount(roomId)).isEqualTo(5);

        jdbc.update(
                "update account_info set avatar = ? where account_id = ?",
                "avatars/builtin/human-1.webp",
                adminInvitee.accountId());
        long adminRequestId = invitePending(admin, roomId, adminInvitee.accountId());
        assertInfo(owner, roomId, "owner", 1);
        assertInfo(admin, roomId, "admin", 0);
        assertInfo(member, roomId, "member", 0);
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
        mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + adminRequestId + "/approve")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + adminRequestId + "/reject")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].request_id").value(adminRequestId))
                .andExpect(jsonPath("$.items[0].account_id").value(adminInvitee.accountId()))
                .andExpect(jsonPath("$.items[0].display_name").value("管理员邀请"))
                .andExpect(jsonPath("$.items[0].avatar").value("avatars/builtin/human-1.webp"))
                .andExpect(jsonPath("$.items[0].type").value("human"))
                .andExpect(jsonPath("$.items[0].inviter_account_id").value(admin.accountId()))
                .andExpect(jsonPath("$.items[0].inviter_display_name").value("群管理"))
                .andExpect(jsonPath("$.items[0].inviter_role").value("admin"))
                .andExpect(jsonPath("$.items[0].created_at").exists());

        long memberRequestId = invitePending(member, roomId, memberInvitee.accountId());
        assertInfo(owner, roomId, "owner", 2);
        assertInfo(admin, roomId, "admin", 1);
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].request_id").value(memberRequestId))
                .andExpect(jsonPath("$.items[0].inviter_role").value("member"));
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + memberRequestId + "/approve")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + memberRequestId + "/reject")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + memberRequestId + "/approve")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        approve(admin, roomId, memberRequestId).andExpect(status().isNoContent());
        approve(owner, roomId, adminRequestId).andExpect(status().isNoContent());
        assertThat(memberCount(roomId)).isEqualTo(7);
        assertMemberRole(owner, roomId, adminInvitee.accountId(), "member");
        assertMemberRole(owner, roomId, memberInvitee.accountId(), "member");
        assertInfo(owner, roomId, "owner", 0);
    }

    @Test
    void 群列表返回我的角色与可处理的待审批数() throws Exception {
        Caller owner = newCaller("群主");
        Caller admin = newCaller("群管理");
        Caller member = newCaller("群成员");
        Caller adminInvitee = newCaller("管理员邀请");
        Caller memberInvitee = newCaller("成员邀请");
        Agent agent = newAgent(owner, "机器人");
        long roomId = createRoom(owner, "列表审批群");
        long quietRoomId = createRoom(owner, "安静群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        makeFriends(admin, adminInvitee);
        makeFriends(member, memberInvitee);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, agent.accountId());
        addMemberDirect(owner, quietRoomId, admin.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + admin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());

        invitePending(admin, roomId, adminInvitee.accountId());
        invitePending(member, roomId, memberInvitee.accountId());

        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(roomId))
                        .value("owner"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(roomId))
                        .value(2))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(quietRoomId))
                        .value("owner"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(quietRoomId))
                        .value(0));

        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(roomId))
                        .value("admin"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(roomId))
                        .value(1))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(quietRoomId))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(quietRoomId))
                        .value(0));

        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(roomId))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(roomId))
                        .value(0));

        mockMvc.perform(get("/api/rooms").header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].my_role".formatted(roomId))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.room_id == %d)].pending_join_request_count".formatted(roomId))
                        .value(0));
    }

    @Test
    void 审批列表对代理被邀请人返回agent类型() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Agent agent = newAgent(owner, "机器人");
        long roomId = createRoom(owner, "代理入群");
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, member.accountId());
        makeFriends(member, new Caller(agent.accountId(), agent.accountKey()));

        long requestId = invitePending(member, roomId, agent.accountId());
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].request_id").value(requestId))
                .andExpect(jsonPath("$.items[0].account_id").value(agent.accountId()))
                .andExpect(jsonPath("$.items[0].display_name").value("机器人"))
                .andExpect(jsonPath("$.items[0].type").value("agent"));
        approve(owner, roomId, requestId).andExpect(status().isNoContent());
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(agent.accountId()))
                        .value("member"))
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].type".formatted(agent.accountId()))
                        .value("agent"));
    }

    @Test
    void 重复邀请与重复审批返回冲突() throws Exception {
        Caller owner = newCaller();
        Caller admin = newCaller();
        Caller member = newCaller();
        Caller targetOne = newCaller();
        Caller targetTwo = newCaller();
        long roomId = createRoom(owner, "重复群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        makeFriends(member, targetOne);
        makeFriends(admin, targetOne);
        makeFriends(member, targetTwo);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + admin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());

        long requestId = invitePending(member, roomId, targetOne.accountId());
        inviteExpect(member, roomId, targetOne.accountId(), 409, "join_request_pending");
        inviteExpect(admin, roomId, targetOne.accountId(), 409, "join_request_pending");

        approve(owner, roomId, requestId).andExpect(status().isNoContent());
        approve(owner, roomId, requestId)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
        reject(admin, roomId, requestId)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        long secondRequestId = invitePending(member, roomId, targetTwo.accountId());
        reject(admin, roomId, secondRequestId).andExpect(status().isNoContent());
        reject(admin, roomId, secondRequestId)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
        approve(owner, roomId, secondRequestId)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
        assertThat(memberCount(roomId)).isEqualTo(4);

        approve(owner, roomId, 99999999L)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
        long otherRoomId = createRoom(owner, "另一个群");
        approve(owner, otherRoomId, secondRequestId)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 普通成员提交邀请后被提为管理员改由群主审批() throws Exception {
        Caller owner = newCaller();
        Caller admin = newCaller();
        Caller member = newCaller();
        Caller target = newCaller();
        long roomId = createRoom(owner, "晋升群");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        makeFriends(member, target);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + admin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());

        long requestId = invitePending(member, roomId, target.accountId());
        assertInfo(owner, roomId, "owner", 1);
        assertInfo(admin, roomId, "admin", 1);

        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + member.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        assertInfo(owner, roomId, "owner", 1);
        assertInfo(admin, roomId, "admin", 0);
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(admin.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
        approve(admin, roomId, requestId)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        reject(admin, roomId, requestId)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(jsonPath("$.items[0].inviter_role").value("admin"));
        approve(owner, roomId, requestId).andExpect(status().isNoContent());
        assertMemberRole(owner, roomId, target.accountId(), "member");
    }

    @Test
    void 同意时不是好友或被拉黑则失败() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller unfriended = newCaller();
        Caller blocked = newCaller();
        long roomId = createRoom(owner, "复核群");
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, member.accountId());
        makeFriends(member, unfriended);
        makeFriends(member, blocked);

        long unfriendedRequest = invitePending(member, roomId, unfriended.accountId());
        mockMvc.perform(delete("/api/friendships/" + unfriended.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token())))
                .andExpect(status().isNoContent());
        approve(owner, roomId, unfriendedRequest)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));
        assertThat(memberCount(roomId)).isEqualTo(2);

        long blockedRequest = invitePending(member, roomId, blocked.accountId());
        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blocked.accountId())))
                .andExpect(status().isCreated());
        approve(owner, roomId, blockedRequest)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("blocked"));
        assertThat(memberCount(roomId)).isEqualTo(2);
        reject(owner, roomId, blockedRequest).andExpect(status().isNoContent());
    }

    @Test
    void 同意时被邀请人冻结已入群或满员则失败() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller frozen = newCaller();
        Caller direct = newCaller();
        Caller full = newCaller();
        long roomId = createRoom(owner, "边界群");
        makeFriends(owner, member);
        addMemberDirect(owner, roomId, member.accountId());
        makeFriends(member, frozen);
        makeFriends(member, direct);
        makeFriends(owner, direct);
        makeFriends(member, full);

        long frozenRequest = invitePending(member, roomId, frozen.accountId());
        freezeAccount(frozen.accountId());
        approve(owner, roomId, frozenRequest)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));

        long directRequest = invitePending(member, roomId, direct.accountId());
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(direct.accountId())))
                .andExpect(status().isCreated());
        approve(owner, roomId, directRequest)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
        assertThat(jdbc.queryForObject(
                        "select status from room_join_request where id = ?", String.class, directRequest))
                .isEqualTo("approved");
        assertThat(memberCount(roomId)).isEqualTo(3);

        long fullRequest = invitePending(member, roomId, full.accountId());
        fillRoomTo(roomId, 200);
        approve(owner, roomId, fullRequest)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("room_full"));
        assertThat(memberCount(roomId)).isEqualTo(200);
        assertThat(jdbc.queryForObject("select status from room_join_request where id = ?", String.class, fullRequest))
                .isEqualTo("pending");
        reject(owner, roomId, fullRequest).andExpect(status().isNoContent());
        assertThat(jdbc.queryForObject("select status from room_join_request where id = ?", String.class, fullRequest))
                .isEqualTo("rejected");
    }

    @Test
    void 两人同时审批只有一人成功() throws Exception {
        Caller owner = newCaller();
        Caller admin = newCaller();
        Caller member = newCaller();
        Caller target = newCaller();
        long roomId = createRoom(owner, "并发审批");
        makeFriends(owner, admin);
        makeFriends(owner, member);
        makeFriends(member, target);
        addMemberDirect(owner, roomId, admin.accountId());
        addMemberDirect(owner, roomId, member.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + admin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        long requestId = invitePending(member, roomId, target.accountId());

        List<Integer> codes = raceApprove(roomId, requestId, owner.token(), admin.token());
        assertThat(codes).containsExactlyInAnyOrder(204, 409);
        assertThat(memberCount(roomId)).isEqualTo(4);
        assertThat(jdbc.queryForObject("select status from room_join_request where id = ?", String.class, requestId))
                .isEqualTo("approved");
        Long reviewer = jdbc.queryForObject(
                "select reviewer_account_id from room_join_request where id = ?", Long.class, requestId);
        assertThat(reviewer).isIn(owner.accountId(), admin.accountId());
        assertThat(jdbc.queryForObject(
                        "select count(*) from room_member where room_id = ? and account_id = ? and deleted_at is null",
                        Long.class,
                        roomId,
                        target.accountId()))
                .isEqualTo(1);
    }

    @Test
    void 邀请人退群或移除与被邀请人注销后待审批项失效() throws Exception {
        Caller owner = newCaller();
        Caller leaver = newCaller();
        Caller leaverTarget = newCaller();
        Caller removableAdmin = newCaller();
        Caller adminTarget = newCaller();
        Caller deletedInvitee = newCaller();
        long roomId = createRoom(owner, "失效群");
        makeFriends(owner, leaver);
        makeFriends(owner, removableAdmin);
        addMemberDirect(owner, roomId, leaver.accountId());
        addMemberDirect(owner, roomId, removableAdmin.accountId());
        mockMvc.perform(put("/api/rooms/" + roomId + "/admins/" + removableAdmin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        makeFriends(leaver, leaverTarget);
        makeFriends(removableAdmin, adminTarget);
        makeFriends(leaver, deletedInvitee);

        long leaveRequest = invitePending(leaver, roomId, leaverTarget.accountId());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(leaver.token())))
                .andExpect(status().isNoContent());
        assertRequestStatus(leaveRequest, "rejected");
        assertInfo(owner, roomId, "owner", 0);
        approve(owner, roomId, leaveRequest)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        long adminRequest = invitePending(removableAdmin, roomId, adminTarget.accountId());
        mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + removableAdmin.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        assertRequestStatus(adminRequest, "rejected");
        approve(owner, roomId, adminRequest).andExpect(status().isConflict());

        addMemberDirect(owner, roomId, leaver.accountId());
        long deleteRequest = invitePending(leaver, roomId, deletedInvitee.accountId());
        mockMvc.perform(delete("/api/accounts/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(deletedInvitee.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"password":"secret123"}
                                """))
                .andExpect(status().isNoContent());
        assertRequestStatus(deleteRequest, "rejected");
        assertInfo(owner, roomId, "owner", 0);
        approve(owner, roomId, deleteRequest).andExpect(status().isConflict());
        mockMvc.perform(get("/api/rooms/" + roomId + "/join-requests")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(0));
    }

    @Test
    void 邀请提交时保留原有校验与顺序() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller otherMember = newCaller();
        Caller nonFriend = newCaller();
        Caller blocked = newCaller();
        Caller frozen = newCaller();
        Caller full = newCaller();
        Agent agent = newAgent(owner, "机器人");
        long roomId = createRoom(owner, "校验群");
        makeFriends(owner, member);
        makeFriends(owner, otherMember);
        addMemberDirect(owner, roomId, member.accountId());
        addMemberDirect(owner, roomId, otherMember.accountId());
        makeFriends(member, blocked);
        makeFriends(member, frozen);
        makeFriends(member, full);

        inviteExpect(member, roomId, nonFriend.accountId(), 403, "not_friend");
        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(member.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blocked.accountId())))
                .andExpect(status().isCreated());
        inviteExpect(member, roomId, blocked.accountId(), 403, "blocked");
        freezeAccount(frozen.accountId());
        inviteExpect(member, roomId, frozen.accountId(), 403, "account_frozen");
        inviteExpect(member, roomId, 99999999L, 404, "not_found");
        inviteExpect(member, roomId, otherMember.accountId(), 409, "conflict");
        inviteExpect(member, roomId, member.accountId(), 409, "conflict");
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(blocked.accountId())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        fillRoomTo(roomId, 200);
        inviteExpect(member, roomId, full.accountId(), 409, "room_full");
        assertThat(jdbc.queryForObject(
                        "select count(*) from room_join_request where room_id = ? and status = 'pending'",
                        Long.class,
                        roomId))
                .isZero();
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

    private long invitePending(Caller actor, long roomId, long accountId) throws Exception {
        String body = mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(actor.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(accountId)))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.status").value("pending"))
                .andExpect(jsonPath("$.request_id").isNumber())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.request_id")).longValue();
    }

    private void inviteExpect(Caller actor, long roomId, long accountId, int status, String code) throws Exception {
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(actor.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(accountId)))
                .andExpect(status().is(status))
                .andExpect(jsonPath("$.code").value(code));
    }

    private ResultActions approve(Caller actor, long roomId, long requestId) throws Exception {
        return mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + requestId + "/approve")
                .header(HttpHeaders.AUTHORIZATION, bearer(actor.token())));
    }

    private ResultActions reject(Caller actor, long roomId, long requestId) throws Exception {
        return mockMvc.perform(post("/api/rooms/" + roomId + "/join-requests/" + requestId + "/reject")
                .header(HttpHeaders.AUTHORIZATION, bearer(actor.token())));
    }

    private void assertInfo(Caller actor, long roomId, String role, int pendingCount) throws Exception {
        mockMvc.perform(get("/api/rooms/" + roomId).header(HttpHeaders.AUTHORIZATION, bearer(actor.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.my_role").value(role))
                .andExpect(jsonPath("$.pending_join_request_count").value(pendingCount));
    }

    private void assertRequestStatus(long requestId, String status) {
        assertThat(jdbc.queryForObject("select status from room_join_request where id = ?", String.class, requestId))
                .isEqualTo(status);
    }

    private void assertMemberRole(Caller reader, long roomId, long accountId, String role) throws Exception {
        mockMvc.perform(get("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(reader.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[?(@.account_id == %d)].role".formatted(accountId))
                        .value(role));
    }

    private long memberCount(long roomId) {
        return jdbc.queryForObject(
                "select count(*) from room_member where room_id = ? and deleted_at is null", Long.class, roomId);
    }

    private void fillRoomTo(long roomId, int total) {
        long current = memberCount(roomId);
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

    private List<Integer> raceApprove(long roomId, long requestId, String tokenA, String tokenB) throws Exception {
        String path = "/api/rooms/" + roomId + "/join-requests/" + requestId + "/approve";
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<Integer>> shots = new ArrayList<>();
            for (String token : List.of(tokenA, tokenB)) {
                shots.add(pool.submit(() -> {
                    start.await();
                    return mockMvc.perform(post(path).header(HttpHeaders.AUTHORIZATION, bearer(token)))
                            .andReturn()
                            .getResponse()
                            .getStatus();
                }));
            }
            start.countDown();
            List<Integer> codes = new ArrayList<>();
            for (Future<Integer> shot : shots) {
                codes.add(shot.get());
            }
            return codes;
        } finally {
            pool.shutdownNow();
        }
    }
}
