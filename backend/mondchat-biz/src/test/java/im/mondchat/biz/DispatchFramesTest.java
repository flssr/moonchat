package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;

import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.service.dispatch.DispatchFrames;
import im.mondchat.common.ws.ConversationRead;
import im.mondchat.common.ws.MessageCreated;
import im.mondchat.common.ws.ServerFrame;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class DispatchFramesTest {

    private final DispatchFrames frames = new DispatchFrames();

    @Test
    void 发送者与接收者payload只有unreadDelta不同() throws Exception {
        MessageResponses.Message message = new MessageResponses.Message("91", "42", "7", "100000001",
                "client-1", "hello", Instant.parse("2026-12-03T10:00:00Z"), "dm", "100000002");
        MessageCreated sender = ServerFrame.parseFrom(frames.message(message, 0)).getMessageCreated();
        MessageCreated receiver = ServerFrame.parseFrom(frames.message(message, 1)).getMessageCreated();
        assertThat(sender.getUnreadDelta()).isZero();
        assertThat(receiver.getUnreadDelta()).isEqualTo(1);
        assertThat(receiver.toBuilder().setUnreadDelta(0).build()).isEqualTo(sender);
        assertThat(sender.getClientMessageId()).isEqualTo("client-1");
        assertThat(sender.getConversationType()).isEqualTo("dm");
        assertThat(sender.getConversationRef()).isEqualTo("100000002");
    }

    @Test
    void read事件携带完整状态且latestMessage可空() throws Exception {
        MessageResponses.ConversationState empty = new MessageResponses.ConversationState("42", "0", "5", 0, null,
                "room", "77");
        ConversationRead read = ServerFrame.parseFrom(frames.read(empty)).getConversationRead();
        assertThat(read.getState().getConversationId()).isEqualTo("42");
        assertThat(read.getState().getReadSeq()).isEqualTo("0");
        assertThat(read.getState().getLatestSeq()).isEqualTo("5");
        assertThat(read.getState().hasLatestMessage()).isFalse();
        assertThat(read.getState().getConversationType()).isEqualTo("room");
        assertThat(read.getState().getConversationRef()).isEqualTo("77");
    }
}
