package im.mondchat.biz.mapper.message;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.AccountConversationState;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface AccountConversationStateMapper extends BaseMapper<AccountConversationState> {

    @Select("""
            select visibility_start_seq from account_conversation_state
             where account_id = #{accountId} and conversation_id = #{conversationId}
            """)
    Long visibilityStart(@Param("accountId") long accountId, @Param("conversationId") long conversationId);

    @Update("""
            update account_conversation_state
               set read_seq = greatest(read_seq, #{readSeq}),
                   latest_read_message_id = case
                       when #{readSeq} > read_seq then #{readMessageId}
                       else latest_read_message_id end
             where account_id = #{accountId} and conversation_id = #{conversationId}
            """)
    int advanceRead(
            @Param("accountId") long accountId,
            @Param("conversationId") long conversationId,
            @Param("readSeq") long readSeq,
            @Param("readMessageId") long readMessageId);
}
