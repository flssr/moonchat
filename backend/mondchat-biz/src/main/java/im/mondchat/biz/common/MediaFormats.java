package im.mondchat.biz.common;

import java.util.Locale;

/** Kept outside service so request DTOs share media patterns without a dto-service cycle. */
public final class MediaFormats {

    public static final String SHA256_REGEX = "^[0-9a-f]{64}$";
    public static final String UUID_REGEX = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

    private MediaFormats() {}

    public static String normalizeSha256(String sha256) {
        return sha256 == null ? null : sha256.trim().toLowerCase(Locale.ROOT);
    }
}
