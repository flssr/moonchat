package im.mondchat.biz.service.media;

import im.mondchat.biz.common.ApiException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * 图片上传的唯一规则表：头像与表情各自允许的类型、大小上限、扩展名、内置头像 key 与内容寻址对象 key 形状。
 *
 * <p>入口只在这里判一次，之后 service 用解析出的 key 与元数据流转；错误码固定，客户端不依赖中文文案。
 */
public final class ImageRules {

    public static final long AVATAR_MAX_BYTES = 2L * 1024 * 1024;
    public static final long STICKER_MAX_BYTES = 1024L * 1024;

    /** 平台内置默认头像：真人 6 张、agent 3 张，作为固定对象存入私有 OSS 桶，永不删除。 */
    public static final List<String> HUMAN_BUILTIN_AVATARS = List.of(
            "avatars/builtin/human-1.webp",
            "avatars/builtin/human-2.webp",
            "avatars/builtin/human-3.webp",
            "avatars/builtin/human-4.webp",
            "avatars/builtin/human-5.webp",
            "avatars/builtin/human-6.webp");

    public static final List<String> AGENT_BUILTIN_AVATARS = List.of(
            "avatars/builtin/agent-1.webp",
            "avatars/builtin/agent-2.webp",
            "avatars/builtin/agent-3.webp");

    public static final List<String> ALL_BUILTIN_AVATARS = Stream.concat(
            HUMAN_BUILTIN_AVATARS.stream(), AGENT_BUILTIN_AVATARS.stream()).toList();

    private static final Set<String> BUILTIN_AVATAR_SET = Set.copyOf(ALL_BUILTIN_AVATARS);

    /** 兼容旧客户端在灰度期间提交的短名；落库与响应统一使用 `avatars/builtin/...`。 */
    private static final Map<String, String> LEGACY_BUILTIN_ALIASES = Map.of(
            "female_01", "avatars/builtin/human-1.webp",
            "female_02", "avatars/builtin/human-2.webp",
            "female_03", "avatars/builtin/human-3.webp",
            "male_01", "avatars/builtin/human-4.webp",
            "male_02", "avatars/builtin/human-5.webp",
            "male_03", "avatars/builtin/human-6.webp",
            "agent_blue", "avatars/builtin/agent-1.webp",
            "agent_pink", "avatars/builtin/agent-2.webp",
            "agent_gold", "avatars/builtin/agent-3.webp");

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

    public static final String SHA256_REGEX = "^[0-9a-f]{64}$";
    public static final String UUID_REGEX =
            "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

    private static final Pattern SHA256_PATTERN = Pattern.compile(SHA256_REGEX);
    private static final Pattern AVATAR_KEY = Pattern.compile(
            "^avatars/(\\d{1,18})/([0-9a-f]{64})\\.(jpg|png|webp)$");
    private static final Pattern STICKER_KEY = Pattern.compile(
            "^stickers/(\\d{1,18})/([0-9a-f]{64})\\.(jpg|png|webp|gif)$");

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

    public static String normalizeSha256(String sha256) {
        return sha256 == null ? null : sha256.trim().toLowerCase(Locale.ROOT);
    }

    /** 确认落库时重算内容摘要；对象上限只有 2MB/1MB，读到内存后一次哈希成本可接受。 */
    public static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static boolean isSha256(String value) {
        return value != null && SHA256_PATTERN.matcher(value).matches();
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

    /** 按 SHA-256 构造本人头像内容寻址 key。 */
    public static String avatarObjectKey(long accountId, String sha256, String contentType) {
        String normalized = normalizeSha256(sha256);
        if (!isSha256(normalized)) {
            throw ApiException.validationFailed("content_sha256", "content_sha256 必须是 64 位小写十六进制 SHA-256");
        }
        return "avatars/" + accountId + "/" + normalized + "." + avatarExtension(contentType);
    }

    /** 按 SHA-256 构造本包表情内容寻址 key。 */
    public static String stickerObjectKey(long packId, String sha256, String contentType) {
        String normalized = normalizeSha256(sha256);
        if (!isSha256(normalized)) {
            throw ApiException.validationFailed("content_sha256", "content_sha256 必须是 64 位小写十六进制 SHA-256");
        }
        return "stickers/" + packId + "/" + normalized + "." + stickerExtension(contentType);
    }

    public static String contentTypeOfExtension(String extension) {
        String type = TYPE_BY_EXTENSION.get(extension.toLowerCase(Locale.ROOT));
        if (type == null) {
            throw ApiException.unsupportedImageType("图片扩展名不受支持");
        }
        return type;
    }

    /** 旧短名映射为标准内置对象 key；其它值原样返回。 */
    public static String normalizeBuiltinAvatar(String key) {
        if (key == null) {
            return null;
        }
        return LEGACY_BUILTIN_ALIASES.getOrDefault(key, key);
    }

    /** 是否为平台内置的 9 张默认头像对象 key（内置对象永不删除）。 */
    public static boolean isBuiltinAvatar(String key) {
        return key != null && BUILTIN_AVATAR_SET.contains(key);
    }

    /** 解析本人上传头像 key；形状不对、属于内置目录或不属于该账号时返回 null。 */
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

    /** 严格识别用户上传的头像对象 key；平台内置 `avatars/builtin/...` 返回 false。 */
    public static boolean isUploadedAvatar(String key) {
        return key != null && AVATAR_KEY.matcher(key).matches();
    }

    /** 将 `account_info.avatar` 解析为可代理读取的对象 key；首字头像（null）或非法值返回 null。 */
    public static String resolveAvatarObjectKey(String avatar, long accountId) {
        if (avatar == null) {
            return null;
        }
        String normalized = normalizeBuiltinAvatar(avatar);
        if (isBuiltinAvatar(normalized)) {
            return normalized;
        }
        return avatarKey(avatar, accountId) == null ? null : avatar;
    }

    /** 去重命中判定：HEAD 元数据的大小与内容类型必须与本次声明完全一致才直接复用。 */
    public static boolean matchesDeclared(ObjectStorage.StoredObject meta, String contentType, long sizeBytes) {
        return meta != null
                && meta.sizeBytes() == sizeBytes
                && meta.contentType() != null
                && meta.contentType().equalsIgnoreCase(contentType);
    }

    private static String extensionOf(String contentType) {
        String extension = EXTENSION_BY_TYPE.get(contentType);
        if (extension == null) {
            throw ApiException.unsupportedImageType("图片类型不受支持");
        }
        return extension;
    }

    public record AvatarKey(String key, String sha256, String extension) {
    }

    public record StickerKey(String key, String sha256, String extension) {
    }
}
