package im.mondchat.biz.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.OffsetDateTime;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * `sticker` 表：一条表情对应一个私有 OSS 对象。`sticker_id` 是 UUID 文本，
 * 同时出现在对象 key 里；软删后消息历史仍能按 id 读取原图。
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@TableName("sticker")
public class Sticker {

    @TableId(value = "sticker_id", type = IdType.INPUT)
    private String stickerId;

    private Long packId;

    private String objectKey;

    private String contentType;

    private Long sizeBytes;

    private OffsetDateTime createdAt;

    private OffsetDateTime deletedAt;
}
