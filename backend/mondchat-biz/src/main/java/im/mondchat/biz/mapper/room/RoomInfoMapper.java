package im.mondchat.biz.mapper.room;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.RoomInfo;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** `room_info` 的读写：建群与群资料都走这里。 */
@Mapper
public interface RoomInfoMapper extends BaseMapper<RoomInfo> {

    /** 加群/拉人先锁群行，串行化成员数校验与写入。 */
    @Select("select * from room_info where id = #{roomId} for update")
    RoomInfo lockById(@Param("roomId") long roomId);
}
