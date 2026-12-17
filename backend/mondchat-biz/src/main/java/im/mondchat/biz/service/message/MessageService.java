package im.mondchat.biz.service.message;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import java.util.List;

/** PG 消息主链路。 */
public interface MessageService {

    MessageResponses.SendResponse send(
            CurrentAccount me, String conversationType, long conversationId, MessageRequests.SendRequest request);

    MessageResponses.ConversationState markRead(
            CurrentAccount me, String conversationType, long conversationId, MessageRequests.ReadRequest request);

    MessageResponses.HistoryResponse history(
            CurrentAccount me, String conversationType, long conversationId, Long beforeSeq, Long afterSeq, int limit);

    List<MessageResponses.ConversationState> unreadSnapshot(CurrentAccount me);
}
