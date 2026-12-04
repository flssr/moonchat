package im.mondchat.biz.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.OffsetDateTime;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** `room_info` 表：群与群主（docs/truth/backend/persistence.md）。`id` 就是对外的 `room_id`。 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@TableName("room_info")
public class RoomInfo {

    @TableId(value = "id", type = IdType.AUTO)
    private Long id;

    private String name;

    /** 群简介，可空（issue #38）。 */
    private String description;

    /** 群主；V1 没有转让与解散，所以它永远指向一个有效成员。 */
    private Long ownerAccountId;

    private OffsetDateTime createdAt;

    private OffsetDateTime updatedAt;
}
