package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** #5 建 agent 账号与归属者删除：两行同事务、一次性明文密钥、agent 建不了 agent。 */
class AgentAccountApiTest extends ApiTestSupport {

    @Test
    void 建agent返回一次性密钥并把两行写齐() throws Exception {
        Caller me = newCaller();

        String body = mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"小助手"}
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.display_name").value("小助手"))
                .andReturn()
                .getResponse()
                .getContentAsString();

        long agentId = ((Number) JsonPath.read(body, "$.account_id")).longValue();
        String accountKey = JsonPath.read(body, "$.account_key");
        assertThat(accountKey).matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");

        assertThat(jdbc.queryForObject("select type from account where id = ?", String.class, agentId))
                .isEqualTo("agent");
        assertThat(jdbc.queryForObject("select owner_account_id from account where id = ?", Long.class, agentId))
                .isEqualTo(me.accountId());
        assertThat(jdbc.queryForObject("select email from account_info where account_id = ?", String.class, agentId))
                .isNull();
        assertThat(jdbc.queryForObject(
                        "select credential_hash from account_info where account_id = ?", String.class, agentId))
                .startsWith("hmac-sha256$")
                .doesNotContain(accountKey);
    }

    @Test
    void agent建不了agent() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"套娃"}
                                """))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));

        assertThat(jdbc.queryForObject(
                        "select count(*) from account where owner_account_id = ?", Long.class, agent.accountId()))
                .isZero();
    }

    @Test
    void 每个真人最多四个agent() throws Exception {
        Caller me = newCaller();
        for (int i = 0; i < 4; i++) {
            newAgent(me, "助手" + i);
        }

        mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"第五个"}
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("agent_limit_reached"));

        assertThat(jdbc.queryForObject(
                        "select count(*) from account where owner_account_id = ?", Long.class, me.accountId()))
                .isEqualTo(4);
    }

    @Test
    void 删除agent后可以再创建() throws Exception {
        Caller me = newCaller();
        Agent first = newAgent(me, "助手0");
        for (int i = 1; i < 4; i++) {
            newAgent(me, "助手" + i);
        }

        deleteAgent(me.token(), first.accountId()).andExpect(status().isNoContent());
        newAgent(me, "新助手");

        assertThat(jdbc.queryForObject(
                        "select count(*) from account where owner_account_id = ?", Long.class, me.accountId()))
                .isEqualTo(4);
    }

    @Test
    void 建agent会等待账号行锁释放() throws Exception {
        Caller me = newCaller();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection lock = jdbc.getDataSource().getConnection()) {
            lock.setAutoCommit(false);
            try (PreparedStatement statement =
                    lock.prepareStatement("select id from account where id = ? for update")) {
                statement.setLong(1, me.accountId());
                statement.executeQuery().close();
            }
            Future<Integer> created = pool.submit(() -> mockMvc.perform(post("/api/agent-accounts")
                            .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"display_name":"等锁的 agent"}
                                    """))
                    .andReturn()
                    .getResponse()
                    .getStatus());

            assertThatThrownBy(() -> created.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            lock.commit();
            assertThat(created.get(5, TimeUnit.SECONDS)).isEqualTo(201);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void 建完agent双方立刻互为好友() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        // 归属者侧看得见新 agent，状态已是 accepted、且不是「发给我的待处理」
        mockMvc.perform(get("/api/friendships").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].peer_account_id").value(agent.accountId()))
                .andExpect(jsonPath("$.items[0].status").value("accepted"))
                .andExpect(jsonPath("$.items[0].incoming").value(false));

        // agent 用密钥看自己那一侧
        mockMvc.perform(get("/api/friendships").header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].peer_account_id").value(me.accountId()));

        mockMvc.perform(get("/api/accounts/" + agent.accountId()).header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(jsonPath("$.is_friend").value(true));

        // 一对账号两行：主表记 requested_by = 归属者，镜像按 friendship_id 指回主表
        long lower = Math.min(me.accountId(), agent.accountId());
        long higher = Math.max(me.accountId(), agent.accountId());
        assertThat(jdbc.queryForObject("""
                select requested_by from friendship
                where account_id = ? and peer_account_id = ? and status = 'accepted' and deleted_at is null
                """, Long.class, lower, higher)).isEqualTo(me.accountId());
        assertThat(jdbc.queryForObject("""
                select count(*) from friendship_reverse where account_id = ? and peer_account_id = ?
                    and friendship_id = (select id from friendship where account_id = ? and peer_account_id = ?)
                """, Long.class, higher, lower, lower, higher))
                .isEqualTo(1);
    }

    @Test
    void 建完agent后双方不用加好友就能私聊() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        assertThat(sendDm(me.token(), agent.accountId(), "你好")
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(201);
        assertThat(sendDm(agent.accountKey(), me.accountId(), "在")
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isEqualTo(201);
    }

    @Test
    void 删掉这层好友关系后不会自动重建() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        mockMvc.perform(delete("/api/friendships/" + agent.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/friendships").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(jsonPath("$.items.length()").value(0));
        // 删除写 tombstone，不会因为「归属关系还在」再插一行
        assertThat(jdbc.queryForObject(
                        "select count(*) from friendship where account_id = ? and peer_account_id = ?",
                        Long.class,
                        Math.min(me.accountId(), agent.accountId()),
                        Math.max(me.accountId(), agent.accountId())))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "select deleted_at from friendship where account_id = ? and peer_account_id = ?",
                        java.sql.Timestamp.class,
                        Math.min(me.accountId(), agent.accountId()),
                        Math.max(me.accountId(), agent.accountId())))
                .isNotNull();
    }

    /** 建 agent 后不用手工加好友就能发私聊：直接打写入网关的 dm 分支。 */
    private ResultActions sendDm(String credential, long peerAccountId, String text) throws Exception {
        return mockMvc.perform(post("/api/conversations/dm/" + peerAccountId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(credential))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"text":"%s"}
                        """.formatted(text)));
    }

    @Test
    void 名字校验与缺凭据() throws Exception {
        Caller me = newCaller();

        mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"   "}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("display_name"));

        mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"%s"}
                                """.formatted("名".repeat(21))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("display_name"));

        mockMvc.perform(post("/api/agent-accounts")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"display_name":"没凭据"}
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthenticated"));
    }

    @Test
    void 归属者硬删agent并清理关联数据且保留消息() throws Exception {
        Caller me = newCaller();
        Caller other = newCaller();
        Agent agent = newAgent(me, "小助手");
        long nestedAgentId = insertAgent(agent.accountId(), "嵌套 agent", Instant.now());

        sendDm(me.token(), agent.accountId(), "你好").andExpect(status().isCreated());
        sendDm(agent.accountKey(), me.accountId(), "在").andExpect(status().isCreated());
        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(agent.accountId())))
                .andExpect(status().isCreated());

        long roomId = createRoom(other);
        addMember(other, roomId, me.accountId());
        addMember(other, roomId, agent.accountId());

        deleteAgent(me.token(), agent.accountId()).andExpect(status().isNoContent());

        assertAccountRowsAbsent(agent.accountId());
        assertAccountRowsAbsent(nestedAgentId);
        assertThat(jdbc.queryForObject(
                        """
                select count(*) from friendship
                where account_id in (?, ?) or peer_account_id in (?, ?)
                """, Long.class, agent.accountId(), nestedAgentId, agent.accountId(), nestedAgentId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        """
                select count(*) from friendship_reverse
                where account_id in (?, ?) or peer_account_id in (?, ?)
                """, Long.class, agent.accountId(), nestedAgentId, agent.accountId(), nestedAgentId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        """
                select count(*) from blocklist
                where owner_account_id in (?, ?) or blocked_account_id in (?, ?)
                """, Long.class, agent.accountId(), nestedAgentId, agent.accountId(), nestedAgentId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        "select count(*) from room_member where account_id in (?, ?)",
                        Long.class,
                        agent.accountId(),
                        nestedAgentId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        "select count(*) from account_room where account_id in (?, ?)",
                        Long.class,
                        agent.accountId(),
                        nestedAgentId))
                .isZero();
        assertThat(jdbc.queryForObject(
                        "select count(*) from account_conversation_state where account_id in (?, ?)",
                        Long.class,
                        agent.accountId(),
                        nestedAgentId))
                .isZero();
        // 消息历史保留：归属者历史里仍有 agent 发来的那条
        assertThat(jdbc.queryForObject(
                        "select count(*) from message where sender_id = ?", Long.class, agent.accountId()))
                .isEqualTo(1);
        mockMvc.perform(get("/api/conversations/dm/" + agent.accountId() + "/messages")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages.length()").value(2));

        mockMvc.perform(get("/api/accounts/mine").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].account_id").value(me.accountId()));
        mockMvc.perform(get("/api/accounts/mine").header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(agent.accountId())))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 只有归属者能删除直接归属的agent() throws Exception {
        Caller me = newCaller();
        Caller other = newCaller();
        Agent agent = newAgent(me, "小助手");
        long nestedAgentId = insertAgent(agent.accountId(), "嵌套 agent", Instant.now());

        deleteAgent(other.token(), agent.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        deleteAgent(agent.accountKey(), agent.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        deleteAgent(me.token(), other.accountId())
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        deleteAgent(me.token(), nestedAgentId)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
        deleteAgent(me.token(), 999_000_000L)
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
        mockMvc.perform(delete("/api/agent-accounts/" + agent.accountId()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthenticated"));

        assertThat(jdbc.queryForObject(
                        "select count(*) from account where id in (?, ?)",
                        Long.class,
                        agent.accountId(),
                        nestedAgentId))
                .isEqualTo(2);
    }

    @Test
    void agent是群主时删除返回409且不删数据() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");
        jdbc.queryForObject("""
                insert into room_info (name, owner_account_id) values ('agent 遗留群', ?) returning id
                """, Long.class, agent.accountId());

        deleteAgent(me.token(), agent.accountId())
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("owner_cannot_delete_account"));

        assertThat(jdbc.queryForObject("select count(*) from account where id = ?", Long.class, agent.accountId()))
                .isEqualTo(1);
    }

    @Test
    void 删除agent会等待账号行锁释放() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection lock = jdbc.getDataSource().getConnection()) {
            lock.setAutoCommit(false);
            try (PreparedStatement statement =
                    lock.prepareStatement("select id from account where id = ? for update")) {
                statement.setLong(1, agent.accountId());
                statement.executeQuery().close();
            }
            Future<Integer> deleted = pool.submit(() -> deleteAgent(me.token(), agent.accountId())
                    .andReturn()
                    .getResponse()
                    .getStatus());

            assertThatThrownBy(() -> deleted.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            lock.commit();
            assertThat(deleted.get(5, TimeUnit.SECONDS)).isEqualTo(204);
            assertAccountRowsAbsent(agent.accountId());
        } finally {
            pool.shutdownNow();
        }
    }

    private ResultActions deleteAgent(String credential, long accountId) throws Exception {
        return mockMvc.perform(
                delete("/api/agent-accounts/" + accountId).header(HttpHeaders.AUTHORIZATION, bearer(credential)));
    }

    private long createRoom(Caller owner) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"删除 agent 测试群"}
                                """))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private void addMember(Caller operator, long roomId, long accountId) throws Exception {
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(operator.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(accountId)))
                .andExpect(status().isCreated());
    }

    private void assertAccountRowsAbsent(long accountId) {
        assertThat(jdbc.queryForObject("select count(*) from account where id = ?", Long.class, accountId))
                .isZero();
        assertThat(jdbc.queryForObject("select count(*) from account_info where account_id = ?", Long.class, accountId))
                .isZero();
    }
}
