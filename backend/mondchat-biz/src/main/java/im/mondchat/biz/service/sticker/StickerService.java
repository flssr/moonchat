package im.mondchat.biz.service.sticker;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.sticker.StickerRequests;
import im.mondchat.biz.dto.sticker.StickerResponses;

/** 个人表情包与表情：归属者管理，登录账号都能按 sticker_id 读取图片。 */
public interface StickerService {

    VersionedPacks packs(CurrentAccount me, String ifNoneMatch);

    Versioned<StickerResponses.PackItem> createPack(CurrentAccount me, StickerRequests.CreatePackRequest request);

    /** 改包名，返回最新版本指纹；只有包主能改。 */
    String renamePack(CurrentAccount me, long packId, StickerRequests.RenamePackRequest request);

    String deletePack(CurrentAccount me, long packId);

    StickerResponses.UploadTicket uploadTicket(CurrentAccount me, long packId,
            StickerRequests.UploadRequest request);

    Versioned<StickerResponses.StickerItem> addSticker(CurrentAccount me, long packId,
            StickerRequests.AddStickerRequest request);

    String deleteSticker(CurrentAccount me, long packId, String stickerId);

    /** 读取表情图：内容寻址 key 直接给 ETag，`If-None-Match` 命中时不读取 OSS 对象。 */
    StickerImage stickerImage(String stickerId, String ifNoneMatch);

    /** 表情代理读取结果；`notModified` 为真时 `bytes` 为空，控制器只回 304。 */
    record StickerImage(String etag, String contentType, byte[] bytes, boolean notModified) {
    }

    /** 无任何记录（含软删历史）引用该 key 时删除对象；有引用或属于内置前缀时不删。 */
    boolean deleteObjectIfUnreferenced(String objectKey);

    record Versioned<T>(T value, String etag) {
    }

    record VersionedPacks(StickerResponses.PacksResponse body, String etag, boolean notModified) {
    }
}
