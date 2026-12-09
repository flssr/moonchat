package im.mondchat.biz.controller.sticker;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.sticker.StickerRequests;
import im.mondchat.biz.dto.sticker.StickerResponses;
import im.mondchat.biz.service.media.ObjectStorage;
import im.mondchat.biz.service.sticker.StickerService;
import jakarta.validation.Valid;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 表情包 CRUD 与私有表情图片读取；发送表情仍走现有消息接口的文本标记。 */
@RestController
@RequiredArgsConstructor
public class StickerController {

    private final StickerService stickerService;

    @GetMapping("/api/sticker-packs")
    public StickerResponses.PacksResponse packs(CurrentAccount me) {
        return stickerService.packs(me);
    }

    @PostMapping("/api/sticker-packs")
    @ResponseStatus(HttpStatus.CREATED)
    public StickerResponses.PackItem createPack(CurrentAccount me,
            @Valid @RequestBody StickerRequests.CreatePackRequest request) {
        return stickerService.createPack(me, request);
    }

    @DeleteMapping("/api/sticker-packs/{packId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deletePack(CurrentAccount me, @PathVariable("packId") long packId) {
        stickerService.deletePack(me, packId);
    }

    @PostMapping("/api/sticker-packs/{packId}/stickers/upload-ticket")
    public StickerResponses.UploadTicket uploadTicket(CurrentAccount me,
            @PathVariable("packId") long packId,
            @Valid @RequestBody StickerRequests.UploadRequest request) {
        return stickerService.uploadTicket(me, packId, request);
    }

    @PostMapping("/api/sticker-packs/{packId}/stickers")
    @ResponseStatus(HttpStatus.CREATED)
    public StickerResponses.StickerItem addSticker(CurrentAccount me,
            @PathVariable("packId") long packId,
            @Valid @RequestBody StickerRequests.AddStickerRequest request) {
        return stickerService.addSticker(me, packId, request);
    }

    @DeleteMapping("/api/sticker-packs/{packId}/stickers/{stickerId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteSticker(CurrentAccount me,
            @PathVariable("packId") long packId,
            @PathVariable("stickerId") String stickerId) {
        stickerService.deleteSticker(me, packId, stickerId);
    }

    /** 任何已认证账号都能按 id 读表情：会话里的接收人需要渲染发送者选的表情。 */
    @GetMapping("/api/stickers/{stickerId}")
    public ResponseEntity<byte[]> image(CurrentAccount me, @PathVariable("stickerId") String stickerId) {
        ObjectStorage.StoredFile file = stickerService.stickerImage(stickerId);
        MediaType type = file.contentType() == null || file.contentType().isBlank()
                ? MediaType.APPLICATION_OCTET_STREAM
                : MediaType.parseMediaType(file.contentType());
        return ResponseEntity.ok()
                .contentType(type)
                .cacheControl(CacheControl.maxAge(Duration.ofHours(1)).cachePrivate())
                .header(HttpHeaders.CONTENT_LENGTH, Long.toString(file.bytes().length))
                .body(file.bytes());
    }
}
