package im.mondchat.biz.dto.sticker;

import java.time.Instant;
import java.util.List;

/** 表情包读接口的白名单字段：不暴露对象 key、bucket 或其它账号的包。 */
public final class StickerResponses {

    private StickerResponses() {
    }

    public record StickerItem(String stickerId, String contentType, long sizeBytes, Instant createdAt) {
    }

    public record PackItem(long packId, String name, Instant createdAt, List<StickerItem> stickers) {
    }

    public record PacksResponse(List<PackItem> items) {
    }

    /**
     * 上传凭证：`already_exists` 为 true 时同包已有同内容对象，`upload_url` 与 `expires_at` 为 null，
     * 客户端直接走确认接口落库即可。
     */
    public record UploadTicket(String stickerId, String objectKey, String uploadUrl, Instant expiresAt,
            boolean alreadyExists) {
    }
}
