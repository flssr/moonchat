package im.mondchat.biz.service.media;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;

/**
 * 媒体接口共用的 ETag 语法：强标签 `"<sha256>"`，条件请求按 HTTP 语义解析。
 *
 * <p>只剥弱前缀与首尾成对引号；不能把值里的所有引号都删掉，否则畸形头会被折叠成合法标签。
 */
public final class MediaEtags {

    private MediaEtags() {
    }

    /** 内容寻址 key 里已经带 SHA-256，直接用同一摘要生成强 ETag。 */
    public static String ofSha256(String sha256) {
        return "\"" + sha256.toLowerCase(Locale.ROOT) + "\"";
    }

    /** 非内容寻址对象（例如平台内置头像）只能对已读字节求摘要。 */
    public static String ofContent(byte[] bytes) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes);
            return ofSha256(HexFormat.of().formatHex(hash));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /** `If-None-Match` 是否命中当前强 ETag；支持 `*`、弱标签与逗号列表。 */
    public static boolean matches(String ifNoneMatch, String currentEtag) {
        if (ifNoneMatch == null || ifNoneMatch.isBlank()) {
            return false;
        }
        String target = stripWeakAndQuotes(currentEtag);
        for (String candidate : ifNoneMatch.split(",")) {
            String trimmed = candidate.trim();
            if ("*".equals(trimmed) || target.equals(stripWeakAndQuotes(trimmed))) {
                return true;
            }
        }
        return false;
    }

    private static String stripWeakAndQuotes(String value) {
        String s = value.trim();
        if (s.startsWith("W/") || s.startsWith("w/")) {
            s = s.substring(2).trim();
        }
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            s = s.substring(1, s.length() - 1);
        }
        return s;
    }
}
