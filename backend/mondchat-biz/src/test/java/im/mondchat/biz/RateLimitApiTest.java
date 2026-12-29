package im.mondchat.biz;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/**
 * Rate-limit buckets cover both owner and agent sources; validation still runs before the bucket.
 * Test limits live in {@link TestStack}.
 */
class RateLimitApiTest extends ApiTestSupport {

    private static final int LIMIT = TestStack.ACCOUNT_RATE_PER_MINUTE;
    private static final int CONVERSATION_LIMIT = TestStack.CONVERSATION_RATE_PER_MINUTE;
    private static final int PROFILE_LIMIT = TestStack.ACCOUNT_PROFILE_RATE_PER_MINUTE;

    @Test
    void agent超过账号级桶返回限流() throws Exception {
        Caller owner = newCaller();
        Agent agent = newAgent(owner, "刷屏的");

        for (int i = 0; i < LIMIT; i++) {
            requestFriend(agent.accountKey(), newCaller().accountId()).andExpect(status().isCreated());
        }

        requestFriend(agent.accountKey(), newCaller().accountId())
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 真人超过账号级桶返回限流() throws Exception {
        Caller me = newCaller();

        for (int i = 0; i < LIMIT; i++) {
            requestFriend(me.token(), newCaller().accountId()).andExpect(status().isCreated());
        }

        requestFriend(me.token(), newCaller().accountId())
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 校验先于桶所以不存在的对端仍是未找到() throws Exception {
        Caller owner = newCaller();
        Agent agent = newAgent(owner, "刷屏的");

        for (int i = 0; i < LIMIT; i++) {
            requestFriend(agent.accountKey(), newCaller().accountId()).andExpect(status().isCreated());
        }

        requestFriend(agent.accountKey(), 99999999)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 真人发言超过会话级桶返回限流() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        makeFriends(peer, me);

        for (int i = 0; i < CONVERSATION_LIMIT; i++) {
            sendDm(me.token(), peer.accountId(), "m" + i).andExpect(status().isCreated());
        }

        sendDm(me.token(), peer.accountId(), "overflow")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 真人发言超过账号级桶返回限流() throws Exception {
        Caller me = newCaller();
        Caller one = newCaller();
        Caller two = newCaller();
        makeFriends(one, me);
        makeFriends(two, me);

        for (int i = 0; i < CONVERSATION_LIMIT; i++) {
            sendDm(me.token(), one.accountId(), "a" + i).andExpect(status().isCreated());
        }
        for (int i = 0; i < LIMIT - CONVERSATION_LIMIT; i++) {
            sendDm(me.token(), two.accountId(), "b" + i).andExpect(status().isCreated());
        }

        sendDm(me.token(), two.accountId(), "overflow")
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 资料查询含不存在账号也受限流() throws Exception {
        Caller me = newCaller();
        long existing = newCaller().accountId();
        long missing = 99999999L;

        for (int i = 0; i < PROFILE_LIMIT; i++) {
            long target = i % 2 == 0 ? existing : missing;
            ResultActions result = mockMvc.perform(
                    get("/api/accounts/" + target).header(HttpHeaders.AUTHORIZATION, bearer(me.token())));
            if (target == existing) {
                result.andExpect(status().isOk());
            } else {
                result.andExpect(status().isNotFound());
            }
        }

        mockMvc.perform(get("/api/accounts/" + missing).header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 拉人探测不存在账号也受限流() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner);

        for (int i = 0; i < LIMIT; i++) {
            addMember(owner.token(), roomId, 99999900L + i)
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("not_found"));
        }

        addMember(owner.token(), roomId, 99999999L)
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 拉黑探测不存在账号也受限流() throws Exception {
        Caller me = newCaller();

        for (int i = 0; i < LIMIT; i++) {
            mockMvc.perform(post("/api/blocklist")
                            .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"account_id":%d}
                                    """.formatted(99999900L + i)))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("not_found"));
        }

        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":99999999}
                                """))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    private long createRoom(Caller owner) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"限流群"}
                                """))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private ResultActions addMember(String credential, long roomId, long accountId) throws Exception {
        return mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                .header(HttpHeaders.AUTHORIZATION, bearer(credential))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"account_id":%d}
                        """.formatted(accountId)));
    }

    private ResultActions requestFriend(String credential, long peerAccountId) throws Exception {
        return mockMvc.perform(post("/api/friendships")
                .header(HttpHeaders.AUTHORIZATION, bearer(credential))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"peer_account_id":%d}
                        """.formatted(peerAccountId)));
    }

    private ResultActions sendDm(String token, long peerAccountId, String text) throws Exception {
        return mockMvc.perform(post("/api/conversations/dm/" + peerAccountId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"text":"%s"}
                        """.formatted(text)));
    }
}
