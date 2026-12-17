package im.mondchat.biz.mapper.message;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.ChatMessage;
import java.util.Collection;
import java.util.List;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface MessageMapper extends BaseMapper<ChatMessage> {

    @Select("""
            select * from message
             where conversation_id = #{conversationId}
               and conv_seq >= #{visibilityStartSeq}
               and (#{beforeSeq,jdbcType=BIGINT} is null or conv_seq < #{beforeSeq,jdbcType=BIGINT})
             order by conv_seq desc
             limit #{limit}
            """)
    List<ChatMessage> historyBefore(
            @Param("conversationId") long conversationId,
            @Param("visibilityStartSeq") long visibilityStartSeq,
            @Param("beforeSeq") Long beforeSeq,
            @Param("limit") int limit);

    @Select("""
            select * from message
             where conversation_id = #{conversationId}
               and conv_seq >= #{visibilityStartSeq}
               and conv_seq > #{afterSeq}
             order by conv_seq asc
             limit #{limit}
            """)
    List<ChatMessage> historyAfter(
            @Param("conversationId") long conversationId,
            @Param("visibilityStartSeq") long visibilityStartSeq,
            @Param("afterSeq") long afterSeq,
            @Param("limit") int limit);

    @Select("""
            <script>
            select * from message
             where message_id in
             <foreach collection="messageIds" item="messageId" open="(" separator="," close=")">
                 #{messageId}
             </foreach>
            </script>
            """)
    List<ChatMessage> byIds(@Param("messageIds") Collection<Long> messageIds);
}
