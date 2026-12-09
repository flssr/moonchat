package im.mondchat.biz.service.media;

import im.mondchat.biz.common.ApiException;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 图片上传的唯一规则表：头像与表情各自允许的类型、大小上限、扩展名与对象 key 形状。
 *
 * <p>入口只在这里判一次，之后 service 用解析出的 key 与元数据流转；错误码固定，客户端不依赖中文文案。
 */
public final class ImageRules {

    public static final long AVATAR_MAX_BYTES = 2L * 1024 * 1024;
    public static final long STICKER_MAX_BYTES = 1024L * 1024;

    private static final Set<String> AVATAR_TYPES = Set.of("image/jpeg", "image/png", "image/webp");
    private static final Set<String> STICKER_TYPES = Set.of("image/jpeg", "image/png", "image/webp", "image/gif");

    private static final Map<String, String> EXTENSION_BY_TYPE = Map.of(
            "image/jpeg", "jpg",
            "image/png", "png",
            "image/webp", "webp",
            "image/gif", "gif");

    private static final Map<String, String> TYPE_BY_EXTENSION = Map.of(
            "jpg", "image/jpeg",
            "jpeg", "image/jpeg",
            "png", "image/png",
            "webp", "image/webp",
            "gif", "image/gif");

    private static final Pattern AVATAR_KEY = Pattern.compile(
            "^avatars/(\\d{1,18})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.(jpg|png|webp)$");
    private static final Pattern STICKER_KEY = Pattern.compile(
            "^stickers/(\\d{1,18})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.(jpg|png|webp|gif)$");

    private ImageRules() {
    }

    public static void requireAvatar(String contentType, long sizeBytes) {
        if (sizeBytes <= 0) {
            throw ApiException.validationFailed("size_bytes", "文件不能为空");
        }
        if (!AVATAR_TYPES.contains(contentType)) {
            throw ApiException.unsupportedImageType("头像只支持 JPG、PNG、WebP");
        }
        if (sizeBytes > AVATAR_MAX_BYTES) {
            throw ApiException.fileTooLarge("头像不能超过 2MB");
        }
    }

    public static void requireSticker(String contentType, long sizeBytes) {
        if (sizeBytes <= 0) {
            throw ApiException.validationFailed("size_bytes", "文件不能为空");
        }
        if (!STICKER_TYPES.contains(contentType)) {
            throw ApiException.unsupportedImageType("表情只支持 JPG、PNG、WebP、GIF");
        }
        if (sizeBytes > STICKER_MAX_BYTES) {
            throw ApiException.fileTooLarge("表情不能超过 1MB");
        }
    }

    /** 头像上传 key 的扩展名；类型不在白名单时直接拒绝。 */
    public static String avatarExtension(String contentType) {
        requireAvatar(contentType, 1);
        return extensionOf(contentType);
    }

    /** 表情上传 key 的扩展名；类型不在白名单时直接拒绝。 */
    public static String stickerExtension(String contentType) {
        requireSticker(contentType, 1);
        return extensionOf(contentType);
    }

    public static String contentTypeOfExtension(String extension) {
        String type = TYPE_BY_EXTENSION.get(extension.toLowerCase(Locale.ROOT));
        if (type == null) {
            throw ApiException.unsupportedImageType("图片扩展名不受支持");
        }
        return type;
    }

    /** 解析本人头像 key；形状不对或不属于该账号时返回 null。 */
    public static AvatarKey avatarKey(String key, long accountId) {
        if (key == null) {
            return null;
        }
        Matcher matcher = AVATAR_KEY.matcher(key);
        if (!matcher.matches() || Long.parseLong(matcher.group(1)) != accountId) {
            return null;
        }
        return new AvatarKey(key, matcher.group(2), matcher.group(3));
    }

    /** 解析某个表情包里的表情 key；形状不对或不属于该包时返回 null。 */
    public static StickerKey stickerKey(String key, long packId) {
        if (key == null) {
            return null;
        }
        Matcher matcher = STICKER_KEY.matcher(key);
        if (!matcher.matches() || Long.parseLong(matcher.group(1)) != packId) {
            return null;
        }
        return new StickerKey(key, matcher.group(2), matcher.group(3));
    }

    public static boolean isUploadedAvatar(String key) {
        return key != null && key.startsWith("avatars/");
    }

    private static String extensionOf(String contentType) {
        String extension = EXTENSION_BY_TYPE.get(contentType);
        if (extension == null) {
            throw ApiException.unsupportedImageType("图片类型不受支持");
        }
        return extension;
    }

    public record AvatarKey(String key, String uuid, String extension) {
    }

    public record StickerKey(String key, String stickerId, String extension) {
    }
}
