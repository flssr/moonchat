package im.mondchat.biz.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import java.time.OffsetDateTime;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/** `room_join_request` table: pending and reviewed invitations that need owner/admin approval. */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
@TableName("room_join_request")
public class RoomJoinRequest {

    @TableId(value = "id", type = IdType.AUTO)
    private Long id;

    private Long roomId;

    private Long accountId;

    private Long inviterAccountId;

    /** `pending`, `approved`, or `rejected`. */
    private String status;

    private Long reviewerAccountId;

    private OffsetDateTime createdAt;

    private OffsetDateTime reviewedAt;
}
