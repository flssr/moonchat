package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.service.dispatch.DispatchFrames;
import im.mondchat.biz.service.dispatch.DispatchPublisher;
import im.mondchat.common.ws.ConversationRead;
import im.mondchat.common.ws.ServerFrame;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.ResultActions;

/** PG 消息主链路：序号、完整状态、可见范围、历史、已读与提交后背压。 */
class ConversationPgApiTest extends ApiTestSupport {

    @Autowired
    DispatchFrames frames;

    @Autowired
    DispatchPublisher publisher;

    @Autowired
    DispatchProperties dispatchProperties;

    @Autowired
    ConversationMapper conversationMapper;

    @Test
    void 并发序号唯一且插入失败回滚不留下空洞() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        installFailTrigger();
        try {
            send(me, peer.accountId(), "fail", "fail-1").andExpect(status().isInternalServerError());
        } finally {
            jdbc.execute("drop trigger if exists fail_message on message");
        }

        List<Integer> codes = racePost(
                "/api/conversations/dm/" + peer.accountId() + "/messages",
                me.token(),
                "{\"text\":\"ok\",\"client_message_id\":\"race-1\"}");
        assertThat(codes).allMatch(code -> code == 201 || code == 409);
        if (codes.contains(409)) {
            send(me, peer.accountId(), "ok", "race-2").andExpect(status().isCreated());
        }
        String dmKey = Math.min(me.accountId(), peer.accountId()) + ":" + Math.max(me.accountId(), peer.accountId());
        List<Long> seqs = jdbc.queryForList("""
                select m.conv_seq from message m join conversation c on c.id=m.conversation_id
                 where c.dm_key = ? order by m.conv_seq
                """, Long.class, dmKey);
        assertThat(seqs).containsExactly(1L, 2L);
    }

    @Test
    void 同一群复用唯一room会话且序号连续() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner);
        sendRoom(owner, roomId, "one", "room-1").andExpect(status().isCreated());
        sendRoom(owner, roomId, "two", "room-2").andExpect(status().isCreated());
        assertThat(jdbc.queryForObject(
                        "select count(*) from conversation where type='room' and room_id=?", Long.class, roomId))
                .isEqualTo(1L);
        assertThat(jdbc.queryForObject(
                        "select last_seq from conversation where type='room' and room_id=?", Long.class, roomId))
                .isEqualTo(2L);
    }

    @Test
    void 批量写入成员会话状态且重复执行幂等() {
        Long conversationId = jdbc.queryForObject("""
                insert into conversation (type, room_id) values ('room', ?) returning id
                """, Long.class, 9_100_000_001L);
        List<Long> accounts = List.of(9_000_000_001L, 9_000_000_002L);

        assertThat(conversationMapper.ensureStates(accounts, conversationId, 1)).isEqualTo(2);
        assertThat(conversationMapper.ensureStates(accounts, conversationId, 1)).isZero();
        assertThat(jdbc.queryForObject("""
                select count(*) from account_conversation_state where conversation_id = ?
                """, Long.class, conversationId)).isEqualTo(2L);
    }

    @Test
    void 私聊单SQL授权保持完整错误码优先级() throws Exception {
        Caller me = newCaller();
        Caller stranger = newCaller();
        Caller friend = newCaller();
        befriend(me, friend);
        String existing = send(friend, me.accountId(), "before-freeze", "authz-before-freeze")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        // 给自己发私聊：validation_failed
        send(me, me.accountId(), "self", "authz-self")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("id"));

        // 对端不存在：not_found
        send(me, 999999999L, "ghost", "authz-ghost")
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));

        // 陌生人被冻结仍回 not_friend（防止借私聊探测任意账号是否被冻结）
        freezeAccount(stranger.accountId());
        send(me, stranger.accountId(), "hi", "authz-not-friend")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_friend"));

        // 拉黑优先于非好友与对端冻结
        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + stranger.accountId() + "}"))
                .andExpect(status().isCreated());
        send(me, stranger.accountId(), "blocked-self", "authz-blocked-1")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("blocked"));

        // 好友被冻结：拉黑优先于对端冻结，未拉黑则回 account_frozen；正常方仍可读既有历史与上报已读
        freezeAccount(friend.accountId());
        send(me, friend.accountId(), "to-frozen-friend", "authz-peer-frozen")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        history(me.token(), "dm", friend.accountId(), null, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages.length()").value(1));
        String dmRead = read(me.token(), "dm", friend.accountId(), "1", JsonPath.read(existing, "$.message_id"));
        assertThat(JsonPath.<String>read(dmRead, "$.read_seq")).isEqualTo("1");

        mockMvc.perform(post("/api/blocklist")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + friend.accountId() + "}"))
                .andExpect(status().isCreated());
        send(me, friend.accountId(), "blocked-frozen-friend", "authz-blocked-beats-peer-frozen")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("blocked"));

        // 发送者冻结优先于目标校验与关系校验
        freezeAccount(me.accountId());
        send(me, me.accountId(), "frozen-self", "authz-frozen-1")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        send(me, 999999999L, "frozen-ghost", "authz-frozen-2")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
    }

    @Test
    void 群聊单SQL授权保持错误码且冻结成员全链路被拦截_正常成员照常发言() throws Exception {
        Caller owner = newCaller();
        Caller member = newCaller();
        Caller outsider = newCaller();
        long roomId = createRoom(owner);
        befriend(owner, member);
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + member.accountId() + "}"))
                .andExpect(status().isCreated());
        String sent = sendRoom(owner, roomId, "hello", "room-authz-1")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        // 群不存在：not_found
        sendRoom(owner, 999999999L, "missing", "room-authz-missing")
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));

        // 非成员：not_room_member
        sendRoom(outsider, roomId, "outsider", "room-authz-outsider")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("not_room_member"));

        // 冻结成员：认证入口全链路拦截（发消息/历史/已读全部 account_frozen）；群内其他正常成员照常发言
        freezeAccount(owner.accountId());
        sendRoom(owner, roomId, "frozen", "room-authz-frozen")
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        history(owner.token(), "room", roomId, null, null)
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        mockMvc.perform(post("/api/conversations/room/" + roomId + "/read")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"read_seq\":\"1\",\"read_message_id\":\"%s\"}"
                                .formatted(JsonPath.<String>read(sent, "$.message_id"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));

        sendRoom(member, roomId, "active-still-works", "room-authz-active").andExpect(status().isCreated());
    }

    @Test
    void 完整状态同快照且已读只前进() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        String first = send(me, peer.accountId(), "one", "one")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String second = send(peer, me.accountId(), "two", "two")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String conversationId = JsonPath.read(first, "$.conversation_id");
        String conversationRef = JsonPath.read(first, "$.conversation_ref");
        assertThat(conversationRef).isEqualTo(Long.toString(peer.accountId()));
        assertThat(JsonPath.<String>read(first, "$.conversation.id")).isEqualTo(conversationRef);
        assertThat(JsonPath.<String>read(first, "$.conversation_type")).isEqualTo("dm");
        assertThat(conversationId).isNotEqualTo(conversationRef);

        String snapshot = snapshot(me.token());
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].conversation_id"))
                .isEqualTo(conversationId);
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].conversation_type"))
                .isEqualTo("dm");
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].conversation_ref"))
                .isEqualTo(conversationRef);
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].latest_seq"))
                .isEqualTo("2");
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].read_seq"))
                .isEqualTo("0");
        assertThat(((Number) JsonPath.read(snapshot, "$.conversations[0].unread_count")).intValue())
                .isEqualTo(1);
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].latest_message.message_id"))
                .isEqualTo(JsonPath.read(second, "$.message_id"));

        String read2 =
                read(me.token(), "dm", Long.parseLong(conversationRef), "2", JsonPath.read(second, "$.message_id"));
        assertThat(JsonPath.<String>read(read2, "$.read_seq")).isEqualTo("2");
        assertThat(((Number) JsonPath.read(read2, "$.unread_count")).intValue()).isZero();
        String read1 =
                read(me.token(), "dm", Long.parseLong(conversationRef), "1", JsonPath.read(first, "$.message_id"));
        assertThat(JsonPath.<String>read(read1, "$.read_seq")).isEqualTo("2");
    }

    @Test
    void 多个私聊与群并存时单会话已读仍只返回本会话() throws Exception {
        Caller me = newCaller();
        Caller one = newCaller();
        Caller two = newCaller();
        befriend(me, one);
        befriend(me, two);
        String fromOne = send(one, me.accountId(), "one", "one")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        send(two, me.accountId(), "two", "two").andExpect(status().isCreated());
        long roomId = createRoom(me);
        String inRoom = sendRoom(me, roomId, "room", "room")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        String dmRead = read(me.token(), "dm", one.accountId(), "1", JsonPath.read(fromOne, "$.message_id"));
        assertThat(JsonPath.<String>read(dmRead, "$.conversation_id"))
                .isEqualTo(JsonPath.read(fromOne, "$.conversation_id"));
        assertThat(JsonPath.<String>read(dmRead, "$.read_seq")).isEqualTo("1");

        String roomRead = read(me.token(), "room", roomId, "1", JsonPath.read(inRoom, "$.message_id"));
        assertThat(JsonPath.<String>read(roomRead, "$.conversation_id"))
                .isEqualTo(JsonPath.read(inRoom, "$.conversation_id"));
        assertThat(JsonPath.<String>read(roomRead, "$.read_seq")).isEqualTo("1");
    }

    @Test
    void 新成员visibilityStart大于一且最新消息可为空() throws Exception {
        Caller owner = newCaller();
        long roomId = createRoom(owner);
        Long conversationId = jdbc.queryForObject("""
                insert into conversation (type, room_id, last_seq) values ('room', ?, 5) returning id
                """, Long.class, roomId);
        jdbc.update("""
                insert into account_conversation_state
                    (account_id, conversation_id, read_seq, visibility_start_seq)
                values (?, ?, 0, 6)
                """, owner.accountId(), conversationId);

        String body = snapshot(owner.token());
        assertThat(JsonPath.<String>read(body, "$.conversations[0].latest_seq")).isEqualTo("5");
        assertThat(JsonPath.<String>read(body, "$.conversations[0].read_seq")).isEqualTo("0");
        assertThat(((Number) JsonPath.read(body, "$.conversations[0].unread_count")).intValue())
                .isZero();
        assertThat(JsonPath.<Object>read(body, "$.conversations[0].latest_message"))
                .isNull();
    }

    @Test
    void 批量快照返回全部有效会话且历史不推进已读() throws Exception {
        Caller me = newCaller();
        Caller one = newCaller();
        Caller two = newCaller();
        befriend(me, one);
        befriend(me, two);
        String first = send(me, one.accountId(), "1", "1")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        long conversationRef = Long.parseLong(JsonPath.read(first, "$.conversation_ref"));
        send(me, one.accountId(), "2", "2").andExpect(status().isCreated());
        send(me, one.accountId(), "3", "3").andExpect(status().isCreated());
        send(me, two.accountId(), "other", "other").andExpect(status().isCreated());

        String snapshot = snapshot(me.token());
        assertThat(JsonPath.<List<?>>read(snapshot, "$.conversations")).hasSize(2);
        history(me.token(), "dm", conversationRef, null, null)
                .andExpect(jsonPath("$.messages.length()").value(3))
                .andExpect(jsonPath("$.messages[0].conversation_type").value("dm"))
                .andExpect(jsonPath("$.messages[0].conversation_ref").value(Long.toString(conversationRef)));
        history(me.token(), "dm", conversationRef, "3", null)
                .andExpect(jsonPath("$.messages.length()").value(2));
        history(me.token(), "dm", conversationRef, null, "1")
                .andExpect(jsonPath("$.messages.length()").value(2));
        String afterHistory = snapshot(me.token());
        assertThat(JsonPath.<List<String>>read(afterHistory, "$.conversations[*].read_seq"))
                .containsOnly("0");
    }

    @Test
    void DM历史只按规范dmKey查找不把外部ref当内部id() throws Exception {
        Caller me = newCaller();
        Caller ref = newCaller();
        Caller other = newCaller();
        String collidedDmKey =
                Math.min(me.accountId(), other.accountId()) + ":" + Math.max(me.accountId(), other.accountId());
        Long collidedId = jdbc.queryForObject("""
                insert into conversation (id, type, dm_key, last_seq)
                values (?, 'dm', ?, 1) returning id
                """, Long.class, ref.accountId(), collidedDmKey);
        jdbc.update("""
                insert into account_conversation_state (account_id, conversation_id)
                values (?, ?)
                """, me.accountId(), collidedId);
        jdbc.update("""
                insert into message (conversation_id, conv_seq, sender_id, sent_at, content)
                values (?, 1, ?, now(), 'must-not-leak')
                """, collidedId, other.accountId());

        history(me.token(), "dm", ref.accountId(), null, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages.length()").value(0));
    }

    @Test
    void 对端账号删除后仍可按外部ref读既有DM历史() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        send(me, peer.accountId(), "kept", "kept").andExpect(status().isCreated());
        jdbc.update("delete from account_info where account_id=?", peer.accountId());
        jdbc.update("delete from account where id=?", peer.accountId());

        history(me.token(), "dm", peer.accountId(), null, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages.length()").value(1))
                .andExpect(jsonPath("$.messages[0].conversation_ref").value(Long.toString(peer.accountId())));
    }

    @Test
    void 发送可引用同会话可见消息且历史与快照保留摘要() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        String first = send(me, peer.accountId(), "被引用的原文", "one")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String firstId = JsonPath.read(first, "$.message_id");
        String second = send(me, peer.accountId(), "引用回复", "two", firstId)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.reply_to.message_id").value(firstId))
                .andExpect(jsonPath("$.reply_to.sender_id").value(Long.toString(me.accountId())))
                .andExpect(jsonPath("$.reply_to.text").value("被引用的原文"))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        String secondId = JsonPath.read(second, "$.message_id");
        history(me.token(), "dm", peer.accountId(), null, null)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages[0].message_id").value(secondId))
                .andExpect(jsonPath("$.messages[0].reply_to.message_id").value(firstId))
                .andExpect(jsonPath("$.messages[0].reply_to.sender_id").value(Long.toString(me.accountId())))
                .andExpect(jsonPath("$.messages[0].reply_to.text").value("被引用的原文"));

        String snapshot = snapshot(peer.token());
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].latest_message.reply_to.message_id"))
                .isEqualTo(firstId);
        assertThat(JsonPath.<String>read(snapshot, "$.conversations[0].latest_message.reply_to.text"))
                .isEqualTo("被引用的原文");
    }

    @Test
    void 引用不存在跨会话或不可见消息返回invalid_reply() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        Caller other = newCaller();
        befriend(me, peer);
        befriend(me, other);
        String elsewhere = send(me, other.accountId(), "别处", "elsewhere")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String elsewhereId = JsonPath.read(elsewhere, "$.message_id");

        send(me, peer.accountId(), "跨会话", "cross", elsewhereId)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_reply"));
        send(me, peer.accountId(), "不存在", "missing", "999999999")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_reply"));
        send(me, peer.accountId(), "非法", "invalid", "not-a-number")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_reply"));

        long roomId = createRoom(me);
        String beforeJoin = sendRoom(me, roomId, "入群前", "before")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        mockMvc.perform(post("/api/rooms/" + roomId + "/members")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":%d}".formatted(peer.accountId())))
                .andExpect(status().isCreated());
        sendRoom(peer, roomId, "引用入群前", "invisible", JsonPath.read(beforeJoin, "$.message_id"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_reply"));
    }

    @Test
    void 引用摘要最多八十个字符而原正文保留完整() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        String longText = "一".repeat(90);
        String first = send(me, peer.accountId(), longText, "long")
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        send(me, peer.accountId(), "引用", "reply", JsonPath.read(first, "$.message_id"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.reply_to.text").value("一".repeat(80)));

        history(me.token(), "dm", peer.accountId(), null, null)
                .andExpect(jsonPath("$.messages[1].text").value(longText))
                .andExpect(jsonPath("$.messages[0].reply_to.text").value("一".repeat(80)));
    }

    @Test
    void 队列满时已提交发送仍返回201() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        ThreadPoolExecutor executor = (ThreadPoolExecutor) ReflectionTestUtils.getField(publisher, "executor");
        assertThat(executor).isNotNull();
        CountDownLatch workersReady = new CountDownLatch(dispatchProperties.poolSize());
        CountDownLatch release = new CountDownLatch(1);
        Runnable blocker = () -> {
            workersReady.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        };
        try {
            // Pin every worker before filling the queue so we cannot race core wakeups or prior tasks.
            for (int i = 0; i < dispatchProperties.poolSize(); i++) {
                executor.execute(blocker);
            }
            assertThat(workersReady.await(5, TimeUnit.SECONDS)).isTrue();
            while (executor.getQueue().offer(blocker)) {}
            assertThat(executor.getQueue().remainingCapacity()).isZero();
            send(me, peer.accountId(), "queued", "queued").andExpect(status().isCreated());
        } finally {
            while (executor.getQueue().remove(blocker)) {}
            release.countDown();
        }
    }

    @Test
    void 固定种子乱序完整状态仍自洽且最终快照与SQL一致() throws Exception {
        Caller me = newCaller();
        Caller peer = newCaller();
        befriend(me, peer);
        List<MessageResponses.ConversationState> states = new ArrayList<>();
        String messageId = null;
        for (int i = 1; i <= 4; i++) {
            String sent = send(me, peer.accountId(), "m" + i, "m" + i)
                    .andExpect(status().isCreated())
                    .andReturn()
                    .getResponse()
                    .getContentAsString(StandardCharsets.UTF_8);
            if (i == 2) {
                messageId = JsonPath.read(sent, "$.message_id");
            }
            states.add(stateFromJson(snapshot(me.token())));
        }
        states.add(stateFromJson(read(me.token(), "dm", peer.accountId(), "2", messageId), true));
        states.add(stateFromJson(snapshot(me.token())));
        Collections.shuffle(states, new Random(20261203L));
        for (MessageResponses.ConversationState state : states) {
            ConversationRead event = ServerFrame.parseFrom(frames.read(state)).getConversationRead();
            assertThat(Long.parseLong(event.getState().getReadSeq()))
                    .isLessThanOrEqualTo(Long.parseLong(event.getState().getLatestSeq()));
            assertThat(event.getState().getUnreadCount()).isGreaterThanOrEqualTo(0);
            if (event.getState().hasLatestMessage()) {
                assertThat(Long.parseLong(event.getState().getLatestMessage().getConvSeq()))
                        .isLessThanOrEqualTo(Long.parseLong(event.getState().getLatestSeq()));
            }
        }

        MessageResponses.ConversationState latest = stateFromJson(snapshot(me.token()));
        String dmKey = Math.min(me.accountId(), peer.accountId()) + ":" + Math.max(me.accountId(), peer.accountId());
        Long conversationDbId = jdbc.queryForObject("select id from conversation where dm_key = ?", Long.class, dmKey);
        var sql = jdbc.queryForMap("""
                select c.last_seq, s.read_seq,
                       (select count(*) from message m
                         where m.conversation_id=c.id and m.conv_seq>s.read_seq
                           and m.conv_seq>=s.visibility_start_seq and m.sender_id<>?) as unread_count,
                       (select max(m.conv_seq) from message m
                         where m.conversation_id=c.id and m.conv_seq>=s.visibility_start_seq) as latest_visible
                  from conversation c join account_conversation_state s
                    on s.conversation_id=c.id and s.account_id=?
                 where c.id=?
                """, me.accountId(), me.accountId(), conversationDbId);
        assertThat(latest.latestSeq()).isEqualTo(sql.get("last_seq").toString());
        assertThat(latest.readSeq()).isEqualTo(sql.get("read_seq").toString());
        assertThat(latest.unreadCount()).isEqualTo(((Number) sql.get("unread_count")).longValue());
        if (sql.get("latest_visible") != null) {
            assertThat(latest.latestMessage().convSeq())
                    .isEqualTo(sql.get("latest_visible").toString());
        }
    }

    private MessageResponses.ConversationState stateFromJson(String json) {
        return stateFromJson(json, false);
    }

    private MessageResponses.ConversationState stateFromJson(String json, boolean readEvent) {
        String prefix = readEvent ? "$" : "$.conversations[0]";
        Object latest = JsonPath.read(json, prefix + ".latest_message");
        MessageResponses.Message latestMessage = null;
        if (latest instanceof java.util.Map<?, ?> map) {
            latestMessage = new MessageResponses.Message(
                    map.get("message_id").toString(),
                    map.get("conversation_id").toString(),
                    map.get("conv_seq").toString(),
                    map.get("sender_id").toString(),
                    (String) map.get("client_message_id"),
                    (String) map.get("text"),
                    java.time.Instant.parse(map.get("sent_at").toString()),
                    (String) map.get("conversation_type"),
                    (String) map.get("conversation_ref"),
                    null);
        }
        return new MessageResponses.ConversationState(
                JsonPath.read(json, prefix + ".conversation_id"),
                JsonPath.read(json, prefix + ".read_seq"),
                JsonPath.read(json, prefix + ".latest_seq"),
                ((Number) JsonPath.read(json, prefix + ".unread_count")).longValue(),
                latestMessage,
                JsonPath.read(json, prefix + ".conversation_type"),
                JsonPath.read(json, prefix + ".conversation_ref"));
    }

    private ResultActions send(Caller me, long peerId, String text, String clientMessageId) throws Exception {
        return send(me, peerId, text, clientMessageId, null);
    }

    private ResultActions send(Caller me, long peerId, String text, String clientMessageId, String replyTo)
            throws Exception {
        String reply = replyTo == null ? "" : ",\"reply_to_message_id\":\"%s\"".formatted(replyTo);
        return mockMvc.perform(post("/api/conversations/dm/" + peerId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"text\":\"%s\",\"client_message_id\":\"%s\"%s}".formatted(text, clientMessageId, reply)));
    }

    private ResultActions sendRoom(Caller me, long roomId, String text, String clientMessageId) throws Exception {
        return sendRoom(me, roomId, text, clientMessageId, null);
    }

    private ResultActions sendRoom(Caller me, long roomId, String text, String clientMessageId, String replyTo)
            throws Exception {
        String reply = replyTo == null ? "" : ",\"reply_to_message_id\":\"%s\"".formatted(replyTo);
        return mockMvc.perform(post("/api/conversations/room/" + roomId + "/messages")
                .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"text\":\"%s\",\"client_message_id\":\"%s\"%s}".formatted(text, clientMessageId, reply)));
    }

    private String snapshot(String token) throws Exception {
        return mockMvc.perform(
                        get("/api/conversations/unread-snapshot").header(HttpHeaders.AUTHORIZATION, bearer(token)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
    }

    private String read(String token, String type, long id, String seq, String messageId) throws Exception {
        return mockMvc.perform(post("/api/conversations/" + type + "/" + id + "/read")
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"read_seq\":\"%s\",\"read_message_id\":\"%s\"}".formatted(seq, messageId)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
    }

    private ResultActions history(String token, String type, long id, String before, String after) throws Exception {
        String query = (before == null ? "" : "before_seq=" + before)
                + (after == null ? "" : (before == null ? "" : "&") + "after_seq=" + after);
        return mockMvc.perform(get("/api/conversations/" + type + "/" + id + "/messages" + "?" + query)
                .header(HttpHeaders.AUTHORIZATION, bearer(token)));
    }

    private void installFailTrigger() {
        jdbc.execute("""
                create or replace function fail_message() returns trigger as $$
                begin
                    if new.content = 'fail' then raise exception 'forced failure'; end if;
                    return new;
                end;
                $$ language plpgsql
                """);
        jdbc.execute(
                "create trigger fail_message before insert on message for each row execute function fail_message()");
    }

    private long createRoom(Caller owner) throws Exception {
        String body = mockMvc.perform(post("/api/rooms")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"room\"}"))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.room_id")).longValue();
    }

    private void befriend(Caller one, Caller another) throws Exception {
        mockMvc.perform(post("/api/friendships")
                        .header(HttpHeaders.AUTHORIZATION, bearer(one.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"peer_account_id\":%d}".formatted(another.accountId())))
                .andExpect(status().isCreated());
        mockMvc.perform(post("/api/friendships/" + one.accountId())
                        .header(HttpHeaders.AUTHORIZATION, bearer(another.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"action\":\"accept\"}"))
                .andExpect(status().isOk());
    }
}
