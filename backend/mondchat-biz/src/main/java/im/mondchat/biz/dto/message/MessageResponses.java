package im.mondchat.biz.dto.message;

import java.time.Instant;
import java.util.List;

/** Web 边界上的消息与完整会话状态；所有身份与序号都是十进制字符串。 */
public final class MessageResponses {

    private MessageResponses() {
    }

    public record Conversation(String type, String id) {
    }

    public record Message(
            String messageId,
            String conversationId,
            String convSeq,
            String senderId,
            String clientMessageId,
            String text,
            Instant sentAt,
            String conversationType,
            String conversationRef) {

        public Message withConversation(String type, String ref) {
            return new Message(messageId, conversationId, convSeq, senderId, clientMessageId, text, sentAt,
                    type, ref);
        }
    }

    public record SendResponse(
            String messageId,
            String conversationId,
            String convSeq,
            String senderId,
            String clientMessageId,
            String text,
            Instant sentAt,
            Conversation conversation,
            String conversationType,
            String conversationRef) {

        public static SendResponse from(Message message, Conversation conversation) {
            return new SendResponse(message.messageId(), message.conversationId(), message.convSeq(),
                    message.senderId(), message.clientMessageId(), message.text(), message.sentAt(), conversation,
                    message.conversationType(), message.conversationRef());
        }
    }

    public record HistoryResponse(List<Message> messages) {
    }

    public record ConversationState(
            String conversationId,
            String readSeq,
            String latestSeq,
            long unreadCount,
            Message latestMessage,
            String conversationType,
            String conversationRef) {
    }

    public record UnreadSnapshotResponse(List<ConversationState> conversations) {
    }
}
