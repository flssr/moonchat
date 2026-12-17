package im.mondchat.biz.mapper.message;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.AccountConversationState;
import im.mondchat.biz.entity.Conversation;
import im.mondchat.biz.mapper.message.row.ConversationStateRow;
import im.mondchat.biz.mapper.message.row.DmSendAuthzRow;
import im.mondchat.biz.mapper.message.row.RoomSendAuthzRow;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface ConversationMapper extends BaseMapper<Conversation> {

    String STATE_SQL = """
            select c.id as conversation_id,
                   c.type,
                   c.dm_key,
                   c.room_id,
                   s.read_seq,
                   c.last_seq as latest_seq,
                   s.latest_read_message_id,
                   (select count(*)
                      from message m
                     where m.conversation_id = c.id
                       and m.conv_seq > s.read_seq
                       and m.conv_seq >= s.visibility_start_seq
                       and m.sender_id <> #{accountId}
                       and (c.type = 'dm' or exists (
                           select 1 from room_member rm
                            where rm.room_id = c.room_id
                              and rm.account_id = #{accountId}
                              and rm.deleted_at is null))) as unread_count,
                   lm.message_id as latest_message_id,
                   lm.conversation_id as latest_conversation_id,
                   lm.conv_seq as latest_conv_seq,
                   lm.sender_id as latest_sender_id,
                   lm.client_message_id as latest_client_message_id,
                   lm.sent_at as latest_sent_at,
                   lm.content as latest_text,
                   lrm.message_id as latest_reply_message_id,
                   lrm.sender_id as latest_reply_sender_id,
                   lrm.content as latest_reply_text
              from conversation c
              join account_conversation_state s
                on s.conversation_id = c.id and s.account_id = #{accountId}
              left join lateral (
                  select m.*
                    from message m
                   where m.conversation_id = c.id
                     and m.conv_seq >= s.visibility_start_seq
                   order by m.conv_seq desc
                   limit 1
              ) lm on true
              left join message lrm
                on lrm.message_id = lm.reply_to_message_id
               and lrm.conversation_id = c.id
               and lrm.conv_seq >= s.visibility_start_seq
             where (c.type = 'dm' or exists (
                   select 1 from room_member rm
                    where rm.room_id = c.room_id
                      and rm.account_id = #{accountId}
                      and rm.deleted_at is null))
            """;

    @Select(STATE_SQL + " and c.type = #{type} and c.id = #{conversationId}")
    ConversationStateRow state(
            @Param("accountId") long accountId,
            @Param("type") String type,
            @Param("conversationId") long conversationId);

    @Select(STATE_SQL + " order by c.id")
    List<ConversationStateRow> states(@Param("accountId") long accountId);

    @Select("""
            select (select status from account_info where account_id = #{senderId}) as sender_status,
                   (select status from account_info where account_id = #{peerId}) as peer_status,
                   exists (select 1 from blocklist
                            where (owner_account_id = #{senderId} and blocked_account_id = #{peerId})
                               or (owner_account_id = #{peerId} and blocked_account_id = #{senderId})) as blocked,
                   exists (select 1 from friendship
                            where account_id = #{lowerId}
                              and peer_account_id = #{higherId}
                              and status = 'accepted'
                              and deleted_at is null) as friends
            """)
    DmSendAuthzRow dmSendAuthz(
            @Param("senderId") long senderId,
            @Param("peerId") long peerId,
            @Param("lowerId") long lowerId,
            @Param("higherId") long higherId);

    @Select("""
            select (select status from account_info where account_id = #{senderId}) as sender_status,
                   exists (select 1 from room_info where id = #{roomId}) as room_exists,
                   exists (select 1 from room_member
                            where room_id = #{roomId}
                              and account_id = #{senderId}
                              and deleted_at is null) as room_member
            """)
    RoomSendAuthzRow roomSendAuthz(@Param("senderId") long senderId, @Param("roomId") long roomId);

    @Select("""
            with updated as (
                update conversation set last_seq = last_seq + 1
                 where id = #{conversationId}
                returning last_seq
            )
            select last_seq from updated
            """)
    Long nextSeq(@Param("conversationId") long conversationId);

    @Insert("""
            insert into conversation (type, dm_key)
            values ('dm', #{dmKey})
            on conflict (dm_key) where dm_key is not null do nothing
            """)
    int ensureDm(@Param("dmKey") String dmKey);

    @Insert("""
            insert into conversation (type, room_id)
            values ('room', #{roomId})
            on conflict (room_id) where type = 'room' do nothing
            """)
    int ensureRoom(@Param("roomId") long roomId);

    @Insert("""
            insert into account_conversation_state
                (account_id, conversation_id, read_seq, visibility_start_seq)
            values (#{accountId}, #{conversationId}, 0, #{visibilityStartSeq})
            on conflict (account_id, conversation_id) do nothing
            """)
    int ensureState(
            @Param("accountId") long accountId,
            @Param("conversationId") long conversationId,
            @Param("visibilityStartSeq") long visibilityStartSeq);

    @Insert("""
            <script>
            insert into account_conversation_state
                (account_id, conversation_id, read_seq, visibility_start_seq)
            values
            <foreach collection="accountIds" item="accountId" separator=",">
                (#{accountId}, #{conversationId}, 0, #{visibilityStartSeq})
            </foreach>
            on conflict (account_id, conversation_id) do nothing
            </script>
            """)
    int ensureStates(
            @Param("accountIds") List<Long> accountIds,
            @Param("conversationId") long conversationId,
            @Param("visibilityStartSeq") long visibilityStartSeq);

    @Update("""
            update account_conversation_state s
               set visibility_start_seq = c.last_seq + 1
              from conversation c
             where s.conversation_id = c.id
               and c.room_id = #{roomId}
               and c.type = 'room'
               and s.account_id = #{accountId}
            """)
    int resetRoomVisibility(@Param("accountId") long accountId, @Param("roomId") long roomId);

    @Select("""
            <script>
            select * from account_conversation_state
             where conversation_id = #{conversationId}
               and account_id in
               <foreach collection="accountIds" item="accountId" open="(" separator="," close=")">
                   #{accountId}
               </foreach>
            </script>
            """)
    List<AccountConversationState> visibilityStarts(
            @Param("conversationId") long conversationId, @Param("accountIds") List<Long> accountIds);
}
