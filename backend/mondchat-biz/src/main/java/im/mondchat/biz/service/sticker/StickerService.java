package im.mondchat.biz.service.sticker;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.sticker.StickerRequests;
import im.mondchat.biz.dto.sticker.StickerResponses;
import im.mondchat.biz.service.media.ObjectStorage;

/** 个人表情包与表情：归属者管理，登录账号都能按 sticker_id 读取图片。 */
public interface StickerService {

    StickerResponses.PacksResponse packs(CurrentAccount me);

    StickerResponses.PackItem createPack(CurrentAccount me, StickerRequests.CreatePackRequest request);

    void deletePack(CurrentAccount me, long packId);

    StickerResponses.UploadTicket uploadTicket(CurrentAccount me, long packId,
            StickerRequests.UploadRequest request);

    StickerResponses.StickerItem addSticker(CurrentAccount me, long packId,
            StickerRequests.AddStickerRequest request);

    void deleteSticker(CurrentAccount me, long packId, String stickerId);

    ObjectStorage.StoredFile stickerImage(String stickerId);
}
