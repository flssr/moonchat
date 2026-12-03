package im.mondchat.biz.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@TableName("account_conversation_state")
public class AccountConversationState {

    @TableId(value = "account_id", type = IdType.INPUT)
    private Long accountId;

    private Long conversationId;

    private Long readSeq;

    private Long visibilityStartSeq;

    private Long latestReadMessageId;
}
