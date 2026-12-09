package im.mondchat.biz.dto.message;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** 正文 500 与现有入口一致；client_message_id 只用于发送关联与短期防重。 */
public final class MessageRequests {

    private MessageRequests() {
    }

    public record SendRequest(
            @NotBlank(message = "正文不能为空")
            @Size(max = 500, message = "正文最长 500 字符")
            String text,
            @Size(max = 128, message = "client_message_id 最长 128 字符")
            String clientMessageId,
            /** 可选：被引用消息的十进制 id，只允许同一会话里当前账号可见的消息。 */
            @Size(max = 32, message = "reply_to_message_id 最长 32 字符")
            String replyToMessageId) {

        public SendRequest {
            text = text == null ? null : text.trim();
            clientMessageId = clientMessageId == null || clientMessageId.isBlank()
                    ? null : clientMessageId.trim();
            replyToMessageId = replyToMessageId == null || replyToMessageId.isBlank()
                    ? null : replyToMessageId.trim();
        }
    }

    public record ReadRequest(
            @NotBlank(message = "read_seq 不能为空") String readSeq,
            @NotBlank(message = "read_message_id 不能为空") String readMessageId) {
    }
}
