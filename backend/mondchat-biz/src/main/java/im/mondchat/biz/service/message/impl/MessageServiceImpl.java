package im.mondchat.biz.service.message.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.client.turms.TurmsAdminClient;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MessageProperties;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.entity.AccountInfo;
import im.mondchat.biz.entity.ChatMessage;
import im.mondchat.biz.entity.Conversation;
import im.mondchat.biz.entity.RoomInfo;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.message.AccountConversationStateMapper;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.mapper.message.MessageMapper;
import im.mondchat.biz.mapper.message.row.ConversationStateRow;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.blocklist.BlocklistService;
import im.mondchat.biz.service.dispatch.DispatchPublisher;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import im.mondchat.biz.service.limiter.ConversationRateLimiter;
import im.mondchat.biz.service.message.MessageService;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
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
    private static final AtomicLong LEGACY_SEQUENCE = new AtomicLong();

    private final RoomInfoMapper roomInfoMapper;
    private final RoomMemberMapper roomMemberMapper;
    private final AccountInfoMapper accountInfoMapper;
    private final FriendshipService friendshipService;
    private final BlocklistService blocklistService;
    private final AccountRateLimiter accountRateLimiter;
    private final ConversationRateLimiter conversationRateLimiter;
    private final ObjectProvider<TurmsAdminClient> turmsAdmin;
    private final TransactionTemplate transactions;
    private final ConversationMapper conversationMapper;
    private final MessageMapper messageMapper;
    private final AccountConversationStateMapper stateMapper;
    private final StringRedisTemplate redis;
    private final MessageProperties properties;
    private final DispatchPublisher dispatch;

    public MessageServiceImpl(RoomInfoMapper roomInfoMapper, RoomMemberMapper roomMemberMapper,
            AccountInfoMapper accountInfoMapper, FriendshipService friendshipService,
            BlocklistService blocklistService, AccountRateLimiter accountRateLimiter,
            ConversationRateLimiter conversationRateLimiter, ObjectProvider<TurmsAdminClient> turmsAdmin,
            PlatformTransactionManager transactionManager, ConversationMapper conversationMapper,
            MessageMapper messageMapper, AccountConversationStateMapper stateMapper,
            StringRedisTemplate redis, MessageProperties properties, DispatchPublisher dispatch) {
        this.roomInfoMapper = roomInfoMapper;
        this.roomMemberMapper = roomMemberMapper;
        this.accountInfoMapper = accountInfoMapper;
        this.friendshipService = friendshipService;
        this.blocklistService = blocklistService;
        this.accountRateLimiter = accountRateLimiter;
        this.conversationRateLimiter = conversationRateLimiter;
        this.turmsAdmin = turmsAdmin;
        this.transactions = new TransactionTemplate(transactionManager);
        this.conversationMapper = conversationMapper;
        this.messageMapper = messageMapper;
        this.stateMapper = stateMapper;
        this.redis = redis;
        this.properties = properties;
        this.dispatch = dispatch;
    }

    @Override
    public MessageResponses.SendResponse send(CurrentAccount me, String conversationType, long conversationId,
            MessageRequests.SendRequest request, String senderDeviceType, String senderIp) {
        boolean group = type(conversationType).equals(ROOM);
        authorize(me, group, conversationId);
        if (me.source() == CurrentAccount.Source.AGENT) {
            accountRateLimiter.check(me.accountId());
            conversationRateLimiter.check(me.accountId(), conversationType, conversationId);
        }
        if (!properties.pgEnabled()) {
            return legacySend(me, group, conversationId, request, senderDeviceType, senderIp);
        }

        String dedupeKey = request.clientMessageId() == null ? null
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
                recipients.forEach(accountId -> conversationMapper.ensureState(accountId, conversation.getId(),
                        visibilityStart));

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
                        .build();
                messageMapper.insert(row);
                String type = conversation.getType();
                long ref = group ? conversation.getRoomId() : conversationId;
                MessageResponses.Message message = dto(row, type, Long.toString(ref));
                dispatch.message(message, type, ref, recipients);
                return MessageResponses.SendResponse.from(message,
                        new MessageResponses.Conversation(type, Long.toString(ref)));
            });
        } catch (RuntimeException e) {
            release(dedupeKey);
            throw e;
        }
    }

    @Override
    public MessageResponses.ConversationState markRead(CurrentAccount me, String conversationType,
            long conversationId, MessageRequests.ReadRequest request) {
        String type = type(conversationType);
        if (!properties.pgEnabled()) {
            legacyMarkRead(me, type.equals(ROOM), conversationId);
            return null;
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
                if (message == null || !message.getConversationId().equals(conversation.getId())
                        || !message.getConvSeq().equals(candidate) || candidate < visibility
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
    public MessageResponses.HistoryResponse history(CurrentAccount me, String conversationType,
            long conversationId, Long beforeSeq, Long afterSeq, int limit) {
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
        return transactions.execute(status -> {
            Conversation conversation = accessibleConversation(me.accountId(), type, conversationId);
            Long visibility = stateMapper.visibilityStart(me.accountId(), conversation.getId());
            if (visibility == null) {
                throw ApiException.notFound("会话不可见");
            }
            List<ChatMessage> rows = afterSeq == null
                    ? messageMapper.historyBefore(conversation.getId(), visibility, beforeSeq, limit)
                    : messageMapper.historyAfter(conversation.getId(), visibility, afterSeq, limit);
            String ref = type.equals(ROOM) ? Long.toString(conversation.getRoomId())
                    : dmRef(conversation.getDmKey(), me.accountId());
            return new MessageResponses.HistoryResponse(rows.stream()
                    .map(row -> dto(row, type, ref)).toList());
        });
    }

    @Override
    public List<MessageResponses.ConversationState> unreadSnapshot(CurrentAccount me) {
        return conversationMapper.states(me.accountId()).stream().map(row -> state(me.accountId(), row)).toList();
    }

    private void authorize(CurrentAccount me, boolean group, long id) {
        AccountInfo sender = accountInfoMapper.selectById(me.accountId());
        if (sender == null) {
            throw ApiException.unauthenticated();
        }
        if (FROZEN.equals(sender.getStatus())) {
            throw ApiException.accountFrozen();
        }
        if (group) {
            resolveRoom(id);
            requireRoomMember(id, me.accountId());
        } else {
            resolvePeer(me, id);
            if (blocklistService.hasBlocked(id, me.accountId())) {
                throw ApiException.blocked();
            }
            if (!friendshipService.areFriends(me.accountId(), id)) {
                throw ApiException.notFriend();
            }
        }
    }

    private Conversation ensureConversation(long accountId, boolean group, long externalId) {
        Conversation conversation;
        if (group) {
            conversationMapper.ensureRoom(externalId);
            conversation = conversationMapper.selectOne(new LambdaQueryWrapper<Conversation>()
                    .eq(Conversation::getType, ROOM).eq(Conversation::getRoomId, externalId));
        } else {
            String dmKey = dmKey(accountId, externalId);
            conversationMapper.ensureDm(dmKey);
            conversation = conversationMapper.selectOne(new LambdaQueryWrapper<Conversation>()
                    .eq(Conversation::getType, DM).eq(Conversation::getDmKey, dmKey));
        }
        if (conversation == null) {
            throw ApiException.notFound("会话不存在");
        }
        return conversation;
    }

    private Conversation accessibleConversation(long accountId, String type, long externalId) {
        if (type.equals(ROOM)) {
            resolveRoom(externalId);
            requireRoomMember(externalId, accountId);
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
                .eq(Conversation::getType, DM).eq(Conversation::getDmKey, dmKey));
        if (conversation == null) {
            if (accountInfoMapper.selectById(externalId) == null) {
                throw ApiException.notFound("会话不存在");
            }
            resolvePeer(accountId, externalId);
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
            roomMemberMapper.selectList(new LambdaQueryWrapper<RoomMember>()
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
        String ref = row.getType().equals(ROOM) ? Long.toString(row.getRoomId())
                : dmRef(row.getDmKey(), accountId);
        MessageResponses.Message latest = row.getLatestMessageId() == null ? null
                : new MessageResponses.Message(Long.toString(row.getLatestMessageId()),
                        Long.toString(row.getLatestConversationId()), Long.toString(row.getLatestConvSeq()),
                        Long.toString(row.getLatestSenderId()), row.getLatestClientMessageId(),
                        row.getLatestText(), row.getLatestSentAt().toInstant(), row.getType(), ref);
        long read = row.getReadSeq() == null ? 0 : row.getReadSeq();
        long latestSeq = row.getLatestSeq() == null ? 0 : row.getLatestSeq();
        return new MessageResponses.ConversationState(Long.toString(row.getConversationId()),
                Long.toString(Math.min(read, latestSeq)), Long.toString(latestSeq),
                row.getUnreadCount() == null ? 0 : row.getUnreadCount(), latest, row.getType(), ref);
    }

    private MessageResponses.Message dto(ChatMessage row, String type, String ref) {
        return new MessageResponses.Message(Long.toString(row.getMessageId()),
                Long.toString(row.getConversationId()), Long.toString(row.getConvSeq()),
                Long.toString(row.getSenderId()), row.getClientMessageId(), row.getContent(),
                row.getSentAt().toInstant(), type, ref);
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

    private MessageResponses.SendResponse legacySend(CurrentAccount me, boolean group, long id,
            MessageRequests.SendRequest request, String deviceType, String senderIp) {
        long targetId = id;
        if (group) {
            Long turmsGroupId = resolveRoom(id).getTurmsGroupId();
            if (turmsGroupId == null) {
                throw ApiException.upstreamUnavailable();
            }
            targetId = turmsGroupId;
        }
        long messageId = (System.currentTimeMillis() << 20) | (LEGACY_SEQUENCE.incrementAndGet() & 0xFFFFF);
        OffsetDateTime sentAt = OffsetDateTime.now();
        turmsAdmin.getObject().sendMessage(messageId, me.accountId(), deviceType, group, targetId,
                request.text(), senderIp);
        MessageResponses.Message message = new MessageResponses.Message(Long.toString(messageId),
                Long.toString(id), null, Long.toString(me.accountId()), request.clientMessageId(),
                request.text(), sentAt.toInstant(), group ? ROOM : DM, Long.toString(id));
        return MessageResponses.SendResponse.from(message, new MessageResponses.Conversation(group ? ROOM : DM,
                Long.toString(id)));
    }

    private void legacyMarkRead(CurrentAccount me, boolean group, long id) {
        long targetId = id;
        if (group) {
            Long turmsGroupId = resolveRoom(id).getTurmsGroupId();
            requireRoomMember(id, me.accountId());
            if (turmsGroupId == null) {
                throw ApiException.upstreamUnavailable();
            }
            targetId = turmsGroupId;
        } else {
            resolvePeer(me, id);
        }
        turmsAdmin.getObject().updateReadDate(me.accountId(), group, targetId);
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

    private RoomInfo resolveRoom(long roomId) {
        RoomInfo room = roomInfoMapper.selectById(roomId);
        if (room == null) {
            throw ApiException.notFound("群不存在");
        }
        return room;
    }

    private void resolvePeer(CurrentAccount me, long peerId) {
        resolvePeer(me.accountId(), peerId);
    }

    private void resolvePeer(long accountId, long peerId) {
        if (peerId == accountId) {
            throw ApiException.validationFailed("id", "不能给自己发私聊");
        }
        if (accountInfoMapper.selectById(peerId) == null) {
            throw ApiException.notFound("账号不存在");
        }
    }

    private void requireRoomMember(long roomId, long accountId) {
        Long count = roomMemberMapper.selectCount(new LambdaQueryWrapper<RoomMember>()
                .eq(RoomMember::getRoomId, roomId)
                .eq(RoomMember::getAccountId, accountId)
                .isNull(RoomMember::getDeletedAt));
        if (count == null || count == 0) {
            throw ApiException.notRoomMember();
        }
    }
}
