package im.mondchat.biz.mapper.message.row;

import java.time.OffsetDateTime;
import lombok.Data;

/** 完整状态 SQL 的平铺结果；嵌套消息由服务层转成 Web DTO。 */
@Data
public class ConversationStateRow {

    private Long conversationId;
    private String type;
    private String dmKey;
    private Long roomId;
    private Long readSeq;
    private Long latestSeq;
    private Long latestReadMessageId;
    private Long unreadCount;

    private Long latestMessageId;
    private Long latestConversationId;
    private Long latestConvSeq;
    private Long latestSenderId;
    private String latestClientMessageId;
    private OffsetDateTime latestSentAt;
    private String latestText;
    private Long latestReplyMessageId;
    private Long latestReplySenderId;
    private String latestReplyText;
}
