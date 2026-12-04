package im.mondchat.biz.mapper.room;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import im.mondchat.biz.entity.RoomInfo;
import org.apache.ibatis.annotations.Mapper;

/** `room_info` 的读写：建群与群资料都走这里。 */
@Mapper
public interface RoomInfoMapper extends BaseMapper<RoomInfo> {
}
