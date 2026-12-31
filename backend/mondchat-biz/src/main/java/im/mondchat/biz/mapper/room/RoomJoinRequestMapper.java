package im.mondchat.biz.mapper.room;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.RoomJoinRequest;
import org.apache.ibatis.annotations.Mapper;

/** `room_join_request` read/write mapper; room row locking serializes review transitions. */
@Mapper
public interface RoomJoinRequestMapper extends BaseMapper<RoomJoinRequest> {}
