package im.mondchat.biz.controller.sticker;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.sticker.StickerRequests;
import im.mondchat.biz.dto.sticker.StickerResponses;
import im.mondchat.biz.service.media.ObjectStorage;
import im.mondchat.biz.service.sticker.StickerService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.HexFormat;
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
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 表情包 CRUD 与私有表情图片读取；发送表情仍走现有消息接口的文本标记。 */
@RestController
@RequiredArgsConstructor
public class StickerController {

    private final StickerService stickerService;

    /** 我的表情包列表；支持 `If-None-Match` 条件请求，未变化时返回 `304 Not Modified`。 */
    @GetMapping("/api/sticker-packs")
    public ResponseEntity<StickerResponses.PacksResponse> packs(CurrentAccount me,
            @RequestHeader(value = HttpHeaders.IF_NONE_MATCH, required = false) String ifNoneMatch) {
        StickerService.VersionedPacks result = stickerService.packs(me, ifNoneMatch);
        if (result.notModified()) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(result.etag())
                    .cacheControl(CacheControl.noCache().cachePrivate())
                    .build();
        }
        return ResponseEntity.ok()
                .eTag(result.etag())
                .cacheControl(CacheControl.noCache().cachePrivate())
                .body(result.body());
    }

    @PostMapping("/api/sticker-packs")
    public ResponseEntity<StickerResponses.PackItem> createPack(CurrentAccount me,
            @Valid @RequestBody StickerRequests.CreatePackRequest request) {
        StickerService.Versioned<StickerResponses.PackItem> created = stickerService.createPack(me, request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .eTag(created.etag())
                .body(created.value());
    }

    @DeleteMapping("/api/sticker-packs/{packId}")
    public ResponseEntity<Void> deletePack(CurrentAccount me, @PathVariable("packId") long packId) {
        String etag = stickerService.deletePack(me, packId);
        return ResponseEntity.noContent().eTag(etag).build();
    }

    @PostMapping("/api/sticker-packs/{packId}/stickers/upload-ticket")
    public StickerResponses.UploadTicket uploadTicket(CurrentAccount me,
            @PathVariable("packId") long packId,
            @Valid @RequestBody StickerRequests.UploadRequest request) {
        return stickerService.uploadTicket(me, packId, request);
    }

    @PostMapping("/api/sticker-packs/{packId}/stickers")
    public ResponseEntity<StickerResponses.StickerItem> addSticker(CurrentAccount me,
            @PathVariable("packId") long packId,
            @Valid @RequestBody StickerRequests.AddStickerRequest request) {
        StickerService.Versioned<StickerResponses.StickerItem> added =
                stickerService.addSticker(me, packId, request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .eTag(added.etag())
                .body(added.value());
    }

    @DeleteMapping("/api/sticker-packs/{packId}/stickers/{stickerId}")
    public ResponseEntity<Void> deleteSticker(CurrentAccount me,
            @PathVariable("packId") long packId,
            @PathVariable("stickerId") String stickerId) {
        String etag = stickerService.deleteSticker(me, packId, stickerId);
        return ResponseEntity.noContent().eTag(etag).build();
    }

    /** 任何已认证账号都能按 id 读表情：会话里的接收人需要渲染发送者选的表情。 */
    @GetMapping("/api/stickers/{stickerId}")
    public ResponseEntity<byte[]> image(CurrentAccount me, @PathVariable("stickerId") String stickerId,
            HttpServletRequest request) {
        ObjectStorage.StoredFile file = stickerService.stickerImage(stickerId);
        String etag = contentEtag(file.bytes());
        CacheControl cacheControl = CacheControl.maxAge(Duration.ofDays(365)).cachePrivate().immutable();
        if (matchesEtag(request.getHeader(HttpHeaders.IF_NONE_MATCH), etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(etag)
                    .cacheControl(cacheControl)
                    .build();
        }
        MediaType type = file.contentType() == null || file.contentType().isBlank()
                ? MediaType.APPLICATION_OCTET_STREAM
                : MediaType.parseMediaType(file.contentType());
        return ResponseEntity.ok()
                .contentType(type)
                .eTag(etag)
                .cacheControl(cacheControl)
                .header(HttpHeaders.CONTENT_LENGTH, Long.toString(file.bytes().length))
                .body(file.bytes());
    }

    private static String contentEtag(byte[] bytes) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes);
            return "\"" + HexFormat.of().formatHex(hash) + "\"";
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static boolean matchesEtag(String ifNoneMatch, String etag) {
        if (ifNoneMatch == null || ifNoneMatch.isBlank()) {
            return false;
        }
        String target = etag.replace("\"", "");
        for (String part : ifNoneMatch.split(",")) {
            String trimmed = part.trim();
            if ("*".equals(trimmed)) {
                return true;
            }
            if (trimmed.startsWith("W/")) {
                trimmed = trimmed.substring(2).trim();
            }
            if (target.equals(trimmed.replace("\"", ""))) {
                return true;
            }
        }
        return false;
    }
}
