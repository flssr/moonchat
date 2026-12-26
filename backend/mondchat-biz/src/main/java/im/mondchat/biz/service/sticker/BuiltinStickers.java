package im.mondchat.biz.service.sticker;

import im.mondchat.biz.dto.sticker.StickerResponses;
import im.mondchat.biz.service.media.MediaEtags;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

/** Read-only pack every account gets; bytes ship in the jar so it works without OSS or per-account rows. */
@Component
public class BuiltinStickers {

    /** Identity columns start at 1, so 0 never collides and owner-only routes answer 404 for it. */
    public static final long PACK_ID = 0;

    static final String PACK_NAME = "Jadekaninchen";

    static final List<String> NAMES = List.of(
            "01-happy",
            "02-laugh",
            "03-love",
            "04-hello",
            "05-thanks",
            "06-shy",
            "07-sad",
            "08-cry",
            "09-annoyed",
            "10-surprised",
            "11-confused",
            "12-sleepy",
            "13-thinking",
            "14-facepalm",
            "15-sorry",
            "16-cheer");

    private static final String CONTENT_TYPE = "image/webp";
    private static final Instant CREATED_AT = Instant.parse("2026-12-26T00:00:00Z");

    private final Map<String, StickerService.StickerImage> images = new LinkedHashMap<>();
    private final StickerResponses.PackItem pack;
    private final String version;

    public BuiltinStickers() {
        for (String name : NAMES) {
            byte[] bytes = read(name);
            images.put(
                    stickerId(name),
                    new StickerService.StickerImage(MediaEtags.ofContent(bytes), CONTENT_TYPE, bytes, false));
        }
        pack = new StickerResponses.PackItem(
                PACK_ID,
                PACK_NAME,
                CREATED_AT,
                images.entrySet().stream()
                        .map(e -> new StickerResponses.StickerItem(
                                e.getKey(), CONTENT_TYPE, e.getValue().bytes().length, CREATED_AT))
                        .toList());
        version = PACK_NAME
                + images.entrySet().stream()
                        .map(e -> e.getKey() + e.getValue().etag())
                        .collect(Collectors.joining());
    }

    public StickerResponses.PackItem pack() {
        return pack;
    }

    /** Null when the id is not built in. */
    public StickerService.StickerImage image(String stickerId) {
        return images.get(stickerId);
    }

    /** Part of the list ETag, so clients holding an older list refetch when the built-in pack changes. */
    public String version() {
        return version;
    }

    /** Sent messages and immutable client caches keep this id: replace art under a new name, never in place. */
    static String stickerId(String name) {
        return UUID.nameUUIDFromBytes(("mondchat:builtin-sticker:" + name).getBytes(StandardCharsets.UTF_8))
                .toString();
    }

    private static byte[] read(String name) {
        try {
            return new ClassPathResource("stickers/builtin/" + name + ".webp").getContentAsByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
