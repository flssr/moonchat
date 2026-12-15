package im.mondchat.biz.dto.sticker;

import im.mondchat.biz.service.media.ImageRules;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;

/** 表情包与表情的请求体；文件本身直传 OSS，这里只传内容摘要、类型与字节数。 */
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

    /** 重命名沿用建包的名字规则。 */
    public record RenamePackRequest(
            @NotBlank(message = "表情包名字不能为空")
            @Size(max = 20, message = "表情包名字最长 20 字符")
            String name) {

        public RenamePackRequest {
            name = name == null ? null : name.trim();
        }
    }

    /** 上传凭证：后端按内容寻址 key 去重或签发一次性 PUT 地址。 */
    public record UploadRequest(
            @NotBlank(message = "content_type 不能为空")
            String contentType,

            @NotNull(message = "size_bytes 不能为空")
            @Positive(message = "size_bytes 必须大于 0")
            Long sizeBytes,

            @NotBlank(message = "content_sha256 不能为空")
            @Pattern(regexp = ImageRules.SHA256_REGEX,
                    message = "content_sha256 必须是 64 位小写十六进制 SHA-256")
            String contentSha256) {

        public UploadRequest {
            contentSha256 = ImageRules.normalizeSha256(contentSha256);
        }
    }

    /** 上传完成确认：`object_key` 必须与本包、`content_sha256`、`content_type` 及 OSS 对象元数据一致。 */
    public record AddStickerRequest(
            @NotBlank(message = "sticker_id 不能为空")
            @Pattern(regexp = ImageRules.UUID_REGEX, message = "sticker_id 必须是小写 UUID")
            String stickerId,

            @NotBlank(message = "object_key 不能为空")
            @Size(max = 512, message = "object_key 最长 512 字符")
            String objectKey,

            @NotBlank(message = "content_sha256 不能为空")
            @Pattern(regexp = ImageRules.SHA256_REGEX,
                    message = "content_sha256 必须是 64 位小写十六进制 SHA-256")
            String contentSha256,

            @NotBlank(message = "content_type 不能为空")
            String contentType,

            @NotNull(message = "size_bytes 不能为空")
            @Positive(message = "size_bytes 必须大于 0")
            Long sizeBytes) {

        public AddStickerRequest {
            stickerId = stickerId == null ? null : stickerId.trim();
            objectKey = objectKey == null ? null : objectKey.trim();
            contentSha256 = ImageRules.normalizeSha256(contentSha256);
        }
    }
}
