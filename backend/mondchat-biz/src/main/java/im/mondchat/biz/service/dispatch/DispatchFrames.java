package im.mondchat.biz.service.dispatch;

import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.common.ws.ConversationRead;
import im.mondchat.common.ws.ConversationState;
import im.mondchat.common.ws.MessageCreated;
import im.mondchat.common.ws.MessageReply;
import im.mondchat.common.ws.ServerFrame;
import org.springframework.stereotype.Component;

/** 按账号构造 opaque ServerFrame；read 状态绝不跨账号复用。 */
@Component
public class DispatchFrames {

    public byte[] message(MessageResponses.Message message, int unreadDelta) {
        MessageCreated.Builder created = MessageCreated.newBuilder()
                .setMessageId(message.messageId())
                .setConversationId(message.conversationId())
                .setConvSeq(message.convSeq())
                .setSenderId(message.senderId())
                .setText(message.text())
                .setCreatedAt(message.sentAt().toString())
                .setUnreadDelta(unreadDelta)
                .setConversationType(message.conversationType())
                .setConversationRef(message.conversationRef());
        if (message.clientMessageId() != null) {
            created.setClientMessageId(message.clientMessageId());
        }
        if (message.replyTo() != null) {
            created.setReplyTo(reply(message.replyTo()));
        }
        return ServerFrame.newBuilder().setMessageCreated(created).build().toByteArray();
    }

    public byte[] read(MessageResponses.ConversationState state) {
        ConversationState.Builder builder = ConversationState.newBuilder()
                .setConversationId(state.conversationId())
                .setReadSeq(state.readSeq())
                .setLatestSeq(state.latestSeq())
                .setUnreadCount(state.unreadCount())
                .setConversationType(state.conversationType())
                .setConversationRef(state.conversationRef());
        if (state.latestMessage() != null) {
            builder.setLatestMessage(toProto(state.latestMessage(), 0));
        }
        return ServerFrame.newBuilder()
                .setConversationRead(ConversationRead.newBuilder().setState(builder))
                .build()
                .toByteArray();
    }

    private static MessageCreated toProto(MessageResponses.Message message, int unreadDelta) {
        MessageCreated.Builder builder = MessageCreated.newBuilder()
                .setMessageId(message.messageId())
                .setConversationId(message.conversationId())
                .setConvSeq(message.convSeq())
                .setSenderId(message.senderId())
                .setText(message.text())
                .setCreatedAt(message.sentAt().toString())
                .setUnreadDelta(unreadDelta)
                .setConversationType(message.conversationType())
                .setConversationRef(message.conversationRef());
        if (message.clientMessageId() != null) {
            builder.setClientMessageId(message.clientMessageId());
        }
        if (message.replyTo() != null) {
            builder.setReplyTo(reply(message.replyTo()));
        }
        return builder.build();
    }

    private static MessageReply reply(MessageResponses.Reply reply) {
        return MessageReply.newBuilder()
                .setMessageId(reply.messageId())
                .setSenderId(reply.senderId())
                .setText(reply.text())
                .build();
    }
}
