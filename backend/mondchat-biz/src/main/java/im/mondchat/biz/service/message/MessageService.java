package im.mondchat.biz.service.message;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import java.util.List;

/** PG 消息主链路；legacy 开关关闭时保留旧 Turms REST 代发/已读。 */
public interface MessageService {

    MessageResponses.SendResponse send(CurrentAccount me, String conversationType, long conversationId,
            MessageRequests.SendRequest request, String senderDeviceType, String senderIp);

    MessageResponses.ConversationState markRead(CurrentAccount me, String conversationType, long conversationId,
            MessageRequests.ReadRequest request);

    MessageResponses.HistoryResponse history(CurrentAccount me, String conversationType, long conversationId,
            Long beforeSeq, Long afterSeq, int limit);

    List<MessageResponses.ConversationState> unreadSnapshot(CurrentAccount me);
}
