package im.mondchat.biz.dto.sticker;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

/** 表情包与表情的请求体；文件本身直传 OSS，这里只传内容类型与字节数。 */
public final class StickerRequests {

    private StickerRequests() {
    }

    public record CreatePackRequest(
            @NotBlank(message = "表情包名字不能为空")
            @Size(max = 20, message = "表情包名字最长 20 字符")
            String name) {

        public CreatePackRequest {
            name = name == null ? null : name.trim();
        }
    }

    /** 上传凭证：后端按表情规则校验后签发一次性 PUT 地址。 */
    public record UploadRequest(
            @NotBlank(message = "content_type 不能为空")
            String contentType,

            @NotNull(message = "size_bytes 不能为空")
            @Positive(message = "size_bytes 必须大于 0")
            Long sizeBytes) {
    }

    /** 上传完成确认：`object_key` 必须是本包内按 `sticker_id` 生成的 key。 */
    public record AddStickerRequest(
            @NotBlank(message = "sticker_id 不能为空")
            @Size(max = 36, message = "sticker_id 最长 36 字符")
            String stickerId,

            @NotBlank(message = "object_key 不能为空")
            @Size(max = 512, message = "object_key 最长 512 字符")
            String objectKey) {

        public AddStickerRequest {
            stickerId = stickerId == null ? null : stickerId.trim();
            objectKey = objectKey == null ? null : objectKey.trim();
        }
    }
}
