package im.mondchat.biz.service.message.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MessageProperties;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.entity.AccountConversationState;
import im.mondchat.biz.entity.ChatMessage;
import im.mondchat.biz.entity.Conversation;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.message.AccountConversationStateMapper;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.mapper.message.MessageMapper;
import im.mondchat.biz.mapper.message.row.ConversationStateRow;
import im.mondchat.biz.mapper.message.row.DmSendAuthzRow;
import im.mondchat.biz.mapper.message.row.RoomSendAuthzRow;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.authz.AuthzKeys;
import im.mondchat.biz.service.dispatch.DispatchPublisher;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import im.mondchat.biz.service.limiter.ConversationRateLimiter;
import im.mondchat.biz.service.message.MessageService;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** PG 消息、历史、已读与完整状态；Redis/gRPC 只出现在提交之后。 */
@Slf4j
@Service
public class MessageServiceImpl implements MessageService {

    private static final String ROOM = "room";
    private static final String DM = "dm";
    private static final String FROZEN = "frozen";
    private static final String DEDUPE_PREFIX = "mondchat:message:dedupe:";
    private static final int STATE_BATCH_SIZE = 200;

    private final RoomMemberMapper roomMemberMapper;
    private final AccountInfoMapper accountInfoMapper;
    private final AccountRateLimiter accountRateLimiter;
    private final ConversationRateLimiter conversationRateLimiter;
    private final TransactionTemplate transactions;
    private final ConversationMapper conversationMapper;
    private final MessageMapper messageMapper;
    private final AccountConversationStateMapper stateMapper;
    private final StringRedisTemplate redis;
    private final MessageProperties properties;
    private final DispatchPublisher dispatch;
    private final AuthzCache authzCache;

    public MessageServiceImpl(
            RoomMemberMapper roomMemberMapper,
            AccountInfoMapper accountInfoMapper,
            AccountRateLimiter accountRateLimiter,
            ConversationRateLimiter conversationRateLimiter,
            PlatformTransactionManager transactionManager,
            ConversationMapper conversationMapper,
            MessageMapper messageMapper,
            AccountConversationStateMapper stateMapper,
            StringRedisTemplate redis,
            MessageProperties properties,
            DispatchPublisher dispatch,
            AuthzCache authzCache) {
        this.roomMemberMapper = roomMemberMapper;
        this.accountInfoMapper = accountInfoMapper;
        this.accountRateLimiter = accountRateLimiter;
        this.conversationRateLimiter = conversationRateLimiter;
        this.transactions = new TransactionTemplate(transactionManager);
        this.conversationMapper = conversationMapper;
        this.messageMapper = messageMapper;
        this.stateMapper = stateMapper;
        this.redis = redis;
        this.properties = properties;
        this.dispatch = dispatch;
        this.authzCache = authzCache;
    }

    @Override
    public MessageResponses.SendResponse send(
            CurrentAccount me, String conversationType, long conversationId, MessageRequests.SendRequest request) {
        boolean group = type(conversationType).equals(ROOM);
        authorize(me, group, conversationId);
        if (me.source() == CurrentAccount.Source.AGENT) {
            accountRateLimiter.check(me.accountId());
            conversationRateLimiter.check(me.accountId(), conversationType, conversationId);
        }
        String dedupeKey = request.clientMessageId() == null
                ? null
                : DEDUPE_PREFIX + me.accountId() + ":" + conversationType + ":" + conversationId + ":"
                        + request.clientMessageId();
        boolean reserved = reserve(dedupeKey);
        if (!reserved) {
            throw ApiException.conflict("client_message_id 已使用");
        }
        try {
            return transactions.execute(status -> {
                Conversation conversation = ensureConversation(me.accountId(), group, conversationId);
                List<Long> recipients = recipients(conversation, me.accountId(), group);
                long visibilityStart = group ? conversation.getLastSeq() + 1 : 1;
                ensureStates(recipients, conversation.getId(), visibilityStart);
                ChatMessage reply = resolveReply(me.accountId(), conversation, request.replyToMessageId());

                Long seq = conversationMapper.nextSeq(conversation.getId());
                if (seq == null) {
                    throw ApiException.notFound("会话不存在");
                }
                ChatMessage row = ChatMessage.builder()
                        .conversationId(conversation.getId())
                        .convSeq(seq)
                        .senderId(me.accountId())
                        .clientMessageId(request.clientMessageId())
                        .sentAt(OffsetDateTime.now())
                        .content(request.text())
                        .replyToMessageId(reply == null ? null : reply.getMessageId())
                        .build();
                messageMapper.insert(row);
                String type = conversation.getType();
                long ref = group ? conversation.getRoomId() : conversationId;
                MessageResponses.Message message = dto(row, type, Long.toString(ref), reply);
                dispatch.message(
                        message, type, ref, recipients, replyVisibleAccounts(recipients, conversation.getId(), reply));
                return MessageResponses.SendResponse.from(
                        message, new MessageResponses.Conversation(type, Long.toString(ref)));
            });
        } catch (RuntimeException e) {
            release(dedupeKey);
            throw e;
        }
    }

    @Override
    public MessageResponses.ConversationState markRead(
            CurrentAccount me, String conversationType, long conversationId, MessageRequests.ReadRequest request) {
        String type = type(conversationType);
        if (type.equals(ROOM)) {
            authorizeRoomMember(me.accountId(), conversationId);
        }
        return transactions.execute(status -> {
            Conversation conversation = accessibleConversation(me.accountId(), type, conversationId);
            Long visibility = stateMapper.visibilityStart(me.accountId(), conversation.getId());
            if (visibility == null) {
                throw ApiException.notFound("会话不可见");
            }
            long latest = conversation.getLastSeq() == null ? 0 : conversation.getLastSeq();
            long candidate;
            long messageId;
            if (request == null) {
                candidate = latest;
                ChatMessage latestMessage = latestVisible(conversation.getId(), visibility);
                messageId = latestMessage == null ? 0 : latestMessage.getMessageId();
            } else {
                candidate = parsePositive(request.readSeq(), "read_seq", true);
                messageId = parsePositive(request.readMessageId(), "read_message_id", false);
                ChatMessage message = messageMapper.selectById(messageId);
                if (message == null
                        || !message.getConversationId().equals(conversation.getId())
                        || !message.getConvSeq().equals(candidate)
                        || candidate < visibility
                        || candidate > latest) {
                    throw ApiException.validationFailed("read_message_id", "已读消息不属于会话或不在可见范围");
                }
            }
            if (candidate > 0 && messageId > 0) {
                stateMapper.advanceRead(me.accountId(), conversation.getId(), candidate, messageId);
            }
            MessageResponses.ConversationState state = state(me.accountId(), type, conversation.getId());
            dispatch.read(state, me.accountId());
            return state;
        });
    }

    @Override
    public MessageResponses.HistoryResponse history(
            CurrentAccount me, String conversationType, long conversationId, Long beforeSeq, Long afterSeq, int limit) {
        if (beforeSeq != null && afterSeq != null) {
            throw ApiException.validationFailed("before_seq", "before_seq 与 after_seq 只能给一个");
        }
        if (beforeSeq != null && beforeSeq < 1 || afterSeq != null && afterSeq < 0) {
            throw ApiException.validationFailed("before_seq", "序号范围不合法");
        }
        if (limit < 1 || limit > 100) {
            throw ApiException.validationFailed("limit", "limit 取 1..100");
        }
        String type = type(conversationType);
        if (type.equals(ROOM)) {
            authorizeRoomMember(me.accountId(), conversationId);
        }
        return transactions.execute(status -> {
            Conversation conversation = accessibleConversation(me.accountId(), type, conversationId);
            Long visibility = stateMapper.visibilityStart(me.accountId(), conversation.getId());
            if (visibility == null) {
                throw ApiException.notFound("会话不可见");
            }
            List<ChatMessage> rows = afterSeq == null
                    ? messageMapper.historyBefore(conversation.getId(), visibility, beforeSeq, limit)
                    : messageMapper.historyAfter(conversation.getId(), visibility, afterSeq, limit);
            Map<Long, ChatMessage> replies = replyTargets(rows, conversation.getId(), visibility);
            String ref = type.equals(ROOM)
                    ? Long.toString(conversation.getRoomId())
                    : dmRef(conversation.getDmKey(), me.accountId());
            return new MessageResponses.HistoryResponse(rows.stream()
                    .map(row -> dto(
                            row,
                            type,
                            ref,
                            row.getReplyToMessageId() == null ? null : replies.get(row.getReplyToMessageId())))
                    .toList());
        });
    }

    @Override
    public List<MessageResponses.ConversationState> unreadSnapshot(CurrentAccount me) {
        return conversationMapper.states(me.accountId()).stream()
                .map(row -> state(me.accountId(), row))
                .toList();
    }

    private void authorize(CurrentAccount me, boolean group, long id) {
        long senderId = me.accountId();
        if (group) {
            authorizeRoomMember(senderId, id);
            return;
        }
        if (id == senderId) {
            throw ApiException.validationFailed("id", "不能给自己发私聊");
        }
        List<String> keys = List.of(AuthzKeys.accountActive(id), AuthzKeys.dm(senderId, id));
        authzCache.check(keys, () -> {
            DmSendAuthzRow authz =
                    conversationMapper.dmSendAuthz(senderId, id, Math.min(senderId, id), Math.max(senderId, id));
            requireActiveSender(authz.getSenderStatus());
            if (authz.getPeerStatus() == null) {
                throw ApiException.notFound("账号不存在");
            }
            if (Boolean.TRUE.equals(authz.getBlocked())) {
                throw ApiException.blocked();
            }
            if (!Boolean.TRUE.equals(authz.getFriends())) {
                throw ApiException.notFriend();
            }
            // 对端冻结放在拉黑与非好友之后，防止陌生人借私聊接口探测任意账号是否被冻结
            if (FROZEN.equals(authz.getPeerStatus())) {
                throw ApiException.accountFrozen();
            }
        });
    }

    private void authorizeRoomMember(long accountId, long roomId) {
        authzCache.check(List.of(AuthzKeys.room(roomId, accountId)), () -> {
            RoomSendAuthzRow authz = conversationMapper.roomSendAuthz(accountId, roomId);
            requireActiveSender(authz.getSenderStatus());
            if (!Boolean.TRUE.equals(authz.getRoomExists())) {
                throw ApiException.notFound("群不存在");
            }
            if (!Boolean.TRUE.equals(authz.getRoomMember())) {
                throw ApiException.notRoomMember();
            }
        });
    }

    private static void requireActiveSender(String senderStatus) {
        if (senderStatus == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(senderStatus)) {
            throw ApiException.accountFrozen();
        }
    }

    private Conversation ensureConversation(long accountId, boolean group, long externalId) {
        Conversation conversation;
        if (group) {
            conversationMapper.ensureRoom(externalId);
            conversation = conversationMapper.selectOne(new LambdaQueryWrapper<Conversation>()
                    .eq(Conversation::getType, ROOM)
                    .eq(Conversation::getRoomId, externalId));
        } else {
            String dmKey = dmKey(accountId, externalId);
            conversationMapper.ensureDm(dmKey);
            conversation = conversationMapper.selectOne(new LambdaQueryWrapper<Conversation>()
                    .eq(Conversation::getType, DM)
                    .eq(Conversation::getDmKey, dmKey));
        }
        if (conversation == null) {
            throw ApiException.notFound("会话不存在");
        }
        return conversation;
    }

    private Conversation accessibleConversation(long accountId, String type, long externalId) {
        if (type.equals(ROOM)) {
            Conversation conversation = ensureConversation(accountId, true, externalId);
            long visibility = conversation.getLastSeq() + 1;
            conversationMapper.ensureState(accountId, conversation.getId(), visibility);
            return conversation;
        }
        if (externalId == accountId) {
            throw ApiException.validationFailed("id", "不能给自己发私聊");
        }
        String dmKey = dmKey(accountId, externalId);
        Conversation conversation = conversationMapper.selectOne(new LambdaQueryWrapper<Conversation>()
                .eq(Conversation::getType, DM)
                .eq(Conversation::getDmKey, dmKey));
        if (conversation == null) {
            if (accountInfoMapper.selectById(externalId) == null) {
                throw ApiException.notFound("会话不存在");
            }
            conversation = ensureConversation(accountId, false, externalId);
        }
        conversationMapper.ensureState(accountId, conversation.getId(), 1);
        if (stateMapper.visibilityStart(accountId, conversation.getId()) == null) {
            throw ApiException.notFound("会话不存在");
        }
        return conversation;
    }

    private List<Long> recipients(Conversation conversation, long senderId, boolean group) {
        Set<Long> ids = new LinkedHashSet<>();
        ids.add(senderId);
        if (group) {
            roomMemberMapper
                    .selectList(new LambdaQueryWrapper<RoomMember>()
                            .eq(RoomMember::getRoomId, conversation.getRoomId())
                            .isNull(RoomMember::getDeletedAt))
                    .forEach(member -> ids.add(member.getAccountId()));
        } else {
            String[] peers = conversation.getDmKey().split(":");
            ids.add(Long.parseLong(peers[0]));
            ids.add(Long.parseLong(peers[1]));
        }
        return List.copyOf(ids);
    }

    private void ensureStates(List<Long> recipients, long conversationId, long visibilityStart) {
        for (int from = 0; from < recipients.size(); from += STATE_BATCH_SIZE) {
            int to = Math.min(recipients.size(), from + STATE_BATCH_SIZE);
            conversationMapper.ensureStates(recipients.subList(from, to), conversationId, visibilityStart);
        }
    }

    private ChatMessage latestVisible(long conversationId, long visibility) {
        List<ChatMessage> rows = messageMapper.historyBefore(conversationId, visibility, null, 1);
        return rows.isEmpty() ? null : rows.getFirst();
    }

    private MessageResponses.ConversationState state(long accountId, String type, long conversationId) {
        ConversationStateRow row = conversationMapper.state(accountId, type, conversationId);
        if (row == null) {
            throw ApiException.notFound("会话不存在");
        }
        return state(accountId, row);
    }

    private MessageResponses.ConversationState state(long accountId, ConversationStateRow row) {
        String ref = row.getType().equals(ROOM) ? Long.toString(row.getRoomId()) : dmRef(row.getDmKey(), accountId);
        MessageResponses.Reply latestReply = row.getLatestReplyMessageId() == null
                ? null
                : new MessageResponses.Reply(
                        Long.toString(row.getLatestReplyMessageId()),
                        Long.toString(row.getLatestReplySenderId()),
                        excerpt(row.getLatestReplyText()));
        MessageResponses.Message latest = row.getLatestMessageId() == null
                ? null
                : new MessageResponses.Message(
                        Long.toString(row.getLatestMessageId()),
                        Long.toString(row.getLatestConversationId()),
                        Long.toString(row.getLatestConvSeq()),
                        Long.toString(row.getLatestSenderId()),
                        row.getLatestClientMessageId(),
                        row.getLatestText(),
                        row.getLatestSentAt().toInstant(),
                        row.getType(),
                        ref,
                        latestReply);
        long read = row.getReadSeq() == null ? 0 : row.getReadSeq();
        long latestSeq = row.getLatestSeq() == null ? 0 : row.getLatestSeq();
        return new MessageResponses.ConversationState(
                Long.toString(row.getConversationId()),
                Long.toString(Math.min(read, latestSeq)),
                Long.toString(latestSeq),
                row.getUnreadCount() == null ? 0 : row.getUnreadCount(),
                latest,
                row.getType(),
                ref);
    }

    private MessageResponses.Message dto(ChatMessage row, String type, String ref, ChatMessage reply) {
        return new MessageResponses.Message(
                Long.toString(row.getMessageId()),
                Long.toString(row.getConversationId()),
                Long.toString(row.getConvSeq()),
                Long.toString(row.getSenderId()),
                row.getClientMessageId(),
                row.getContent(),
                row.getSentAt().toInstant(),
                type,
                ref,
                reply == null
                        ? null
                        : new MessageResponses.Reply(
                                Long.toString(reply.getMessageId()),
                                Long.toString(reply.getSenderId()),
                                excerpt(reply.getContent())));
    }

    /** 引用目标必须是本会话、当前账号可见；摘要只在可见范围内现算，不复制正文。 */
    private ChatMessage resolveReply(long accountId, Conversation conversation, String replyToMessageId) {
        if (replyToMessageId == null) {
            return null;
        }
        long messageId;
        try {
            messageId = Long.parseLong(replyToMessageId);
            if (messageId < 1) {
                throw new NumberFormatException();
            }
        } catch (NumberFormatException e) {
            throw ApiException.invalidReply();
        }
        ChatMessage reply = messageMapper.selectById(messageId);
        Long visibility = stateMapper.visibilityStart(accountId, conversation.getId());
        if (reply == null
                || !reply.getConversationId().equals(conversation.getId())
                || visibility == null
                || reply.getConvSeq() < visibility) {
            throw ApiException.invalidReply();
        }
        return reply;
    }

    /** 每个接收人能否看到被引用消息；看不到的人拿到不带 summary 的同一事件。 */
    private Set<Long> replyVisibleAccounts(List<Long> recipients, long conversationId, ChatMessage reply) {
        if (reply == null) {
            return Set.of();
        }
        Set<Long> visible = new HashSet<>();
        for (AccountConversationState state : conversationMapper.visibilityStarts(conversationId, recipients)) {
            if (state.getVisibilityStartSeq() != null && state.getVisibilityStartSeq() <= reply.getConvSeq()) {
                visible.add(state.getAccountId());
            }
        }
        return visible;
    }

    private Map<Long, ChatMessage> replyTargets(List<ChatMessage> rows, long conversationId, long visibility) {
        Set<Long> ids = new HashSet<>();
        for (ChatMessage row : rows) {
            if (row.getReplyToMessageId() != null) {
                ids.add(row.getReplyToMessageId());
            }
        }
        if (ids.isEmpty()) {
            return Map.of();
        }
        Map<Long, ChatMessage> replies = new HashMap<>();
        for (ChatMessage reply : messageMapper.byIds(ids)) {
            if (reply.getConversationId().equals(conversationId) && reply.getConvSeq() >= visibility) {
                replies.put(reply.getMessageId(), reply);
            }
        }
        return replies;
    }

    private static String excerpt(String text) {
        if (text == null) {
            return "";
        }
        if (text.codePointCount(0, text.length()) <= 80) {
            return text;
        }
        return text.substring(0, text.offsetByCodePoints(0, 80));
    }

    private static String dmRef(String dmKey, long accountId) {
        String[] peers = dmKey.split(":");
        long one = Long.parseLong(peers[0]);
        long two = Long.parseLong(peers[1]);
        return Long.toString(accountId == one ? two : one);
    }

    private boolean reserve(String key) {
        if (key == null) {
            return true;
        }
        try {
            return Boolean.TRUE.equals(redis.opsForValue().setIfAbsent(key, "1", properties.dedupeTtl()));
        } catch (RuntimeException e) {
            log.warn("消息防重 Redis 不可用，继续 PG 写入", e);
            return true;
        }
    }

    private void release(String key) {
        if (key == null) {
            return;
        }
        try {
            redis.delete(key);
        } catch (RuntimeException e) {
            log.warn("释放消息防重键失败", e);
        }
    }

    private static String type(String value) {
        if (ROOM.equals(value)) {
            return ROOM;
        }
        if (DM.equals(value)) {
            return DM;
        }
        throw ApiException.validationFailed("type", "type 只能是 room 或 dm");
    }

    private static String dmKey(long one, long another) {
        return Math.min(one, another) + ":" + Math.max(one, another);
    }

    private static long parsePositive(String value, String field, boolean allowZero) {
        try {
            long parsed = Long.parseLong(value);
            if (parsed < (allowZero ? 0 : 1)) {
                throw new NumberFormatException();
            }
            return parsed;
        } catch (NumberFormatException e) {
            throw ApiException.validationFailed(field, field + " 必须是合法序号");
        }
    }
}
