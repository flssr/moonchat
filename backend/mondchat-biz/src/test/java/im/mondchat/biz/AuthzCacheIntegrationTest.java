package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.authz.AuthzKeys;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.apache.ibatis.executor.Executor;
import org.apache.ibatis.mapping.MappedStatement;
import org.apache.ibatis.plugin.Interceptor;
import org.apache.ibatis.plugin.Intercepts;
import org.apache.ibatis.plugin.Invocation;
import org.apache.ibatis.plugin.Signature;
import org.apache.ibatis.session.ResultHandler;
import org.apache.ibatis.session.RowBounds;
import org.apache.ibatis.session.SqlSessionFactory;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** 鉴权与授权正向缓存（Lease + Lua + 有界抖动自旋）端到端测试：真 PG + 真 Redis。 */
class AuthzCacheIntegrationTest extends ApiTestSupport {

    @Autowired
    AuthzCache authzCache;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    SqlSessionFactory sqlSessionFactory;

    @Intercepts({
        @Signature(
                type = Executor.class,
                method = "query",
                args = {MappedStatement.class, Object.class, RowBounds.class, ResultHandler.class})
    })
    static class AuthzSqlCounter implements Interceptor {
        final AtomicInteger authzSelects = new AtomicInteger();

        @Override
        public Object intercept(Invocation invocation) throws Throwable {
            MappedStatement ms = (MappedStatement) invocation.getArgs()[0];
            String id = ms.getId();
            if (id.endsWith(".dmSendAuthz")
                    || id.endsWith(".roomSendAuthz")
                    || id.contains("AccountInfoMapper.selectById")) {
                authzSelects.incrementAndGet();
            }
            return invocation.proceed();
        }
    }

    @Test
    void 缓存命中时JWT私聊群聊及群历史已读均不打授权SQL且hit不续期() throws Exception {
        AuthzSqlCounter counter = new AuthzSqlCounter();
        sqlSessionFactory.getConfiguration().addInterceptor(counter);

        Caller a = newCaller();
        Caller b = newCaller();
        befriend(a, b);
        long roomId = createRoom(a);

        // 首次冷启动：写穿缓存
        sendDm(a, b.accountId(), "cold-dm", "cache-dm-1").andExpect(status().isCreated());
        String roomSent = sendRoom(a, roomId, "cold-room", "cache-room-1")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String msgId = JsonPath.read(roomSent, "$.message_id");

        String aActive = AuthzKeys.accountActive(a.accountId());
        String bActive = AuthzKeys.accountActive(b.accountId());
        String dmKey = AuthzKeys.dm(a.accountId(), b.accountId());
        String roomKey = AuthzKeys.room(roomId, a.accountId());

        for (String key : List.of(aActive, bActive, dmKey, roomKey)) {
            assertThat(redis.opsForValue().get(key)).isEqualTo("1");
            Long ttl = redis.getExpire(key, TimeUnit.SECONDS);
            assertThat(ttl).isNotNull().isBetween(26L, 33L);
        }

        // 热路径：JWT 私聊发送、群发送、群历史、群已读均命中缓存，0 次授权/账号 PG SELECT
        counter.authzSelects.set(0);
        sendDm(a, b.accountId(), "hot-dm", "cache-dm-2").andExpect(status().isCreated());
        sendRoom(a, roomId, "hot-room", "cache-room-2").andExpect(status().isCreated());
        mockMvc.perform(get("/api/conversations/room/" + roomId + "/messages")
                        .header(HttpHeaders.AUTHORIZATION, bearer(a.token())))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/conversations/room/" + roomId + "/read")
                        .header(HttpHeaders.AUTHORIZATION, bearer(a.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"read_seq\":\"1\",\"read_message_id\":\"%s\"}".formatted(msgId)))
                .andExpect(status().isOk());
        assertThat(counter.authzSelects.get()).isZero();

        // hit 不续期：把 TTL 调短到 10 秒后再次命中，TTL 保持 <= 10 秒
        redis.expire(dmKey, Duration.ofSeconds(10));
        sendDm(a, b.accountId(), "hot-dm-no-renew", "cache-dm-3").andExpect(status().isCreated());
        assertThat(redis.getExpire(dmKey, TimeUnit.SECONDS)).isLessThanOrEqualTo(10L);
    }

    @Test
    void 并发StaleSet竞态下写提交后DEL必须阻止慢读提交allow() throws Exception {
        // 1) 拉黑竞态
        Caller a = newCaller();
        Caller b = newCaller();
        befriend(a, b);
        String dmKey = AuthzKeys.dm(a.accountId(), b.accountId());
        redis.delete(dmKey);
        assertStaleSetBlocked(
                List.of(dmKey),
                () -> mockMvc.perform(post("/api/blocklist")
                                .header(HttpHeaders.AUTHORIZATION, bearer(b.token()))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"account_id\":" + a.accountId() + "}"))
                        .andExpect(status().isCreated()));
        assertThat(redis.opsForValue().get(dmKey)).isNull();
        sendDm(a, b.accountId(), "after-block", "stale-block")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("blocked"));

        // 2) 删好友竞态
        Caller c = newCaller();
        Caller d = newCaller();
        befriend(c, d);
        String cdKey = AuthzKeys.dm(c.accountId(), d.accountId());
        redis.delete(cdKey);
        assertStaleSetBlocked(
                List.of(cdKey),
                () -> mockMvc.perform(delete("/api/friendships/" + d.accountId())
                                .header(HttpHeaders.AUTHORIZATION, bearer(c.token())))
                        .andExpect(status().isNoContent()));
        assertThat(redis.opsForValue().get(cdKey)).isNull();
        sendDm(c, d.accountId(), "after-unfriend", "stale-unfriend")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));

        // 3) 退群竞态
        Caller owner = newCaller();
        Caller leaver = newCaller();
        Caller kicked = newCaller();
        long roomId = createRoom(owner);
        befriend(owner, leaver);
        befriend(owner, kicked);
        addMember(owner, roomId, leaver.accountId());
        addMember(owner, roomId, kicked.accountId());
        String leaverKey = AuthzKeys.room(roomId, leaver.accountId());
        redis.delete(leaverKey);
        assertStaleSetBlocked(
                List.of(leaverKey),
                () -> mockMvc.perform(delete("/api/rooms/" + roomId + "/members/me")
                                .header(HttpHeaders.AUTHORIZATION, bearer(leaver.token())))
                        .andExpect(status().isNoContent()));
        assertThat(redis.opsForValue().get(leaverKey)).isNull();
        sendRoom(leaver, roomId, "after-leave", "stale-leave")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));

        // 4) 踢人竞态
        String kickedKey = AuthzKeys.room(roomId, kicked.accountId());
        redis.delete(kickedKey);
        assertStaleSetBlocked(
                List.of(kickedKey),
                () -> mockMvc.perform(delete("/api/rooms/" + roomId + "/members/" + kicked.accountId())
                                .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                        .andExpect(status().isNoContent()));
        assertThat(redis.opsForValue().get(kickedKey)).isNull();
        sendRoom(kicked, roomId, "after-kick", "stale-kick")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));

        // 5) 注销竞态
        Caller doomed = newCaller();
        String doomedKey = AuthzKeys.accountActive(doomed.accountId());
        redis.delete(doomedKey);
        assertStaleSetBlocked(
                List.of(doomedKey),
                () -> mockMvc.perform(delete("/api/accounts/me")
                                .header(HttpHeaders.AUTHORIZATION, bearer(doomed.token()))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"password\":\"secret123\"}"))
                        .andExpect(status().isNoContent()));
        assertThat(redis.opsForValue().get(doomedKey)).isNull();
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(doomed.token())))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthenticated"));
    }

    @Test
    void 并发冷启动单飞回源_竞争超上限有界回退且多key防死锁() throws Exception {
        // 1) 并发冷启动：6 线程抢同一对缺失 key，只有 1 个打 PG，其余等自旋后命中 "1"
        String k1 = AuthzKeys.accountActive(9_800_000_001L);
        String k2 = AuthzKeys.dm(9_800_000_001L, 9_800_000_002L);
        redis.delete(List.of(k1, k2));

        int concurrency = 6;
        AtomicInteger pgCalls = new AtomicInteger();
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(concurrency);
        try {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < concurrency; i++) {
                futures.add(pool.submit(() -> {
                    start.await();
                    authzCache.check(List.of(k1, k2), () -> {
                        pgCalls.incrementAndGet();
                        try {
                            Thread.sleep(30);
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                    });
                    return null;
                }));
            }
            start.countDown();
            for (Future<?> f : futures) {
                f.get(5, TimeUnit.SECONDS);
            }
            assertThat(pgCalls.get()).isEqualTo(1);
            assertThat(redis.opsForValue().get(k1)).isEqualTo("1");
            assertThat(redis.opsForValue().get(k2)).isEqualTo("1");
        } finally {
            pool.shutdownNow();
            redis.delete(List.of(k1, k2));
        }

        // 2) All-or-Nothing 防死锁 + 并发 DENY 有界退出自旋直查 PG
        String freeKey = AuthzKeys.accountActive(9_800_000_003L);
        String busyKey = AuthzKeys.dm(9_800_000_003L, 9_800_000_004L);
        redis.delete(List.of(freeKey, busyKey));
        redis.opsForValue().set(busyKey, "L:other-holder", Duration.ofSeconds(5));
        AtomicInteger fallbackCalls = new AtomicInteger();
        try {
            assertThatThrownBy(() -> authzCache.check(List.of(freeKey, busyKey), () -> {
                        // 在未拿到 Lease 退回 PG 时，另一个缺失键 freeKey 绝不能被提前占上 Lease
                        assertThat(redis.opsForValue().get(freeKey)).isNull();
                        fallbackCalls.incrementAndGet();
                        throw ApiException.blocked();
                    }))
                    .isInstanceOf(ApiException.class)
                    .extracting(e -> ((ApiException) e).getCode())
                    .isEqualTo("blocked");
            assertThat(fallbackCalls.get()).isEqualTo(1);
            assertThat(redis.opsForValue().get(freeKey)).isNull();
            assertThat(redis.opsForValue().get(busyKey)).isEqualTo("L:other-holder");
        } finally {
            redis.delete(List.of(freeKey, busyKey));
        }
    }

    @Test
    void deny不缓存且立即释放自身Lease() throws Exception {
        Caller a = newCaller();
        Caller stranger = newCaller();
        long roomId = createRoom(a);

        String strangerActive = AuthzKeys.accountActive(stranger.accountId());
        String dmKey = AuthzKeys.dm(a.accountId(), stranger.accountId());
        String outsiderRoomKey = AuthzKeys.room(roomId, stranger.accountId());
        redis.delete(List.of(strangerActive, dmKey, outsiderRoomKey));

        sendDm(a, stranger.accountId(), "nope", "deny-dm")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));
        assertThat(redis.opsForValue().get(strangerActive)).isNull();
        assertThat(redis.opsForValue().get(dmKey)).isNull();

        sendRoom(stranger, roomId, "nope-room", "deny-room")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));
        assertThat(redis.opsForValue().get(outsiderRoomKey)).isNull();
    }

    @Test
    void 注销整棵账号树与单删agent均立即失效对应账号缓存() throws Exception {
        Caller owner = newCaller();
        Agent agent1 = newAgent(owner, "助手一");
        Agent agent2 = newAgent(owner, "助手二");
        Caller friend = newCaller();
        befriend(owner, friend);
        befriend(agent1, friend);
        befriend(agent2, friend);

        // 预热归属者、两个 agent 的 active 与 DM 缓存
        String agent1Jwt = issueAgentJwt(owner, agent1.accountId());
        String agent2Jwt = issueAgentJwt(owner, agent2.accountId());
        sendDm(friend, owner.accountId(), "hi-owner", "tree-1").andExpect(status().isCreated());
        sendDm(friend, agent1.accountId(), "hi-a1", "tree-2").andExpect(status().isCreated());
        sendDm(friend, agent2.accountId(), "hi-a2", "tree-3").andExpect(status().isCreated());
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(agent1Jwt)))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(agent2Jwt)))
                .andExpect(status().isOk());

        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(owner.accountId())))
                .isEqualTo("1");
        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(agent1.accountId())))
                .isEqualTo("1");
        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(agent2.accountId())))
                .isEqualTo("1");

        // 单删 agent1：agent1 缓存立刻清空，owner 仍正常
        mockMvc.perform(delete("/api/agent-accounts/" + agent1.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isNoContent());
        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(agent1.accountId())))
                .isNull();
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(agent1Jwt)))
                .andExpect(status().isUnauthorized());
        sendDm(friend, agent1.accountId(), "after-del-a1", "tree-4").andExpect(status().isNotFound());
        sendDm(friend, owner.accountId(), "owner-still-ok", "tree-5").andExpect(status().isCreated());

        // 注销真人 owner：owner 与名下剩余 agent2 的缓存一起立刻失效
        mockMvc.perform(delete("/api/accounts/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"password\":\"secret123\"}"))
                .andExpect(status().isNoContent());
        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(owner.accountId())))
                .isNull();
        assertThat(redis.opsForValue().get(AuthzKeys.accountActive(agent2.accountId())))
                .isNull();
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(agent2Jwt)))
                .andExpect(status().isUnauthorized());
        sendDm(friend, owner.accountId(), "after-del-owner", "tree-6").andExpect(status().isNotFound());
        sendDm(friend, agent2.accountId(), "after-del-a2", "tree-7").andExpect(status().isNotFound());
    }

    /**
     * 复现经典 Stale-Set 竞态：线程 A 拿到 Lease 且 PG 允许后暂停 → 线程 B 写库提交并 DEL →
     * 线程 A 醒来执行 COMMIT_LEASES，Lua 必须拒绝回填，缓存中不得出现 "1"。
     */
    private void assertStaleSetBlocked(List<String> keys, ThrowingRunnable writerAction) throws Exception {
        CountDownLatch inPgRead = new CountDownLatch(1);
        CountDownLatch resumeCommit = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<?> reader = pool.submit(() -> {
                authzCache.check(keys, () -> {
                    inPgRead.countDown();
                    try {
                        assertThat(resumeCommit.await(5, TimeUnit.SECONDS)).isTrue();
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new RuntimeException(e);
                    }
                });
                return null;
            });

            assertThat(inPgRead.await(5, TimeUnit.SECONDS)).isTrue();
            for (String key : keys) {
                assertThat(redis.opsForValue().get(key)).startsWith("L:");
            }

            writerAction.run();
            for (String key : keys) {
                assertThat(redis.opsForValue().get(key)).isNull();
            }

            resumeCommit.countDown();
            reader.get(5, TimeUnit.SECONDS);
        } finally {
            resumeCommit.countDown();
            pool.shutdownNow();
        }
    }

    @FunctionalInterface
    private interface ThrowingRunnable {
        void run() throws Exception;
    }

    private String issueAgentJwt(Caller owner, long agentId) throws Exception {
        String body = mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + agentId + "}"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return JsonPath.read(body, "$.login_token");
    }

    private ResultActions sendDm(Caller me, long peerId, String text, String clientMessageId) throws Exception {
        return mockMvc.perform(post("/api/conversations/dm/" + peerId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"text\":\"%s\",\"client_message_id\":\"%s\"}".formatted(text, clientMessageId)));
    }

    private ResultActions sendRoom(Caller me, long roomId, String text, String clientMessageId) throws Exception {
        return mockMvc.perform(post("/api/conversations/room/" + roomId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"text\":\"%s\",\"client_message_id\":\"%s\"}".formatted(text, clientMessageId)));
    }

    private void befriend(Caller one, Caller another) throws Exception {
        mockMvc.perform(post("/api/friendships")
                        .header(HttpHeaders.AUTHORIZATION, bearer(one.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"peer_account_id\":" + another.accountId() + "}"))
                .andExpect(status().isCreated());
        mockMvc.perform(post("/api/friendships/" + one.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(another.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"accept\"}"))
                .andExpect(status().isOk());
    }

    private void befriend(Agent agent, Caller peer) throws Exception {
        mockMvc.perform(post("/api/friendships")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"peer_account_id\":" + peer.accountId() + "}"))
                .andExpect(status().isCreated());
        mockMvc.perform(post("/api/friendships/" + agent.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(peer.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"accept\"}"))
                .andExpect(status().isOk());
    }

    private long createRoom(Caller owner) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"cache-room\"}"))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private void addMember(Caller owner, long roomId, long accountId) throws Exception {
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + accountId + "}"))
                .andExpect(status().isCreated());
    }
}
