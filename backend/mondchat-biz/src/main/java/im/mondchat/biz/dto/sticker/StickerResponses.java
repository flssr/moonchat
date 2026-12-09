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

    /** 上传凭证：客户端 PUT 完再用同一个 `object_key` 确认。 */
    public record UploadTicket(String stickerId, String objectKey, String uploadUrl, Instant expiresAt) {
    }
}
