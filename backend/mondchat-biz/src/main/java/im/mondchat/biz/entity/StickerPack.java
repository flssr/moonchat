package im.mondchat.biz.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.OffsetDateTime;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** `sticker_pack` 表：个人表情包，只有归属者能改；软删后不再出现在列表。 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@TableName("sticker_pack")
public class StickerPack {

    @TableId(value = "id", type = IdType.AUTO)
    private Long id;

    private Long ownerAccountId;

    private String name;

    private OffsetDateTime createdAt;

    private OffsetDateTime deletedAt;
}
