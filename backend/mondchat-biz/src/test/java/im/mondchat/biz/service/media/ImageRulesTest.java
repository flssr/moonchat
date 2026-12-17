package im.mondchat.biz.service.media;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import im.mondchat.biz.common.ApiException;
import org.junit.jupiter.api.Test;

/** 图片规则是入口校验的唯一来源：类型、上限、内置头像与内容寻址 key 归属都在这里锁死。 */
class ImageRulesTest {

    private static final String SHA256 = "a".repeat(64);

    @Test
    void 头像key只认本人前缀与64位sha256和合法扩展名() {
        assertThat(ImageRules.avatarKey("avatars/7/" + SHA256 + ".webp", 7)).isNotNull();
        assertThat(ImageRules.avatarKey("avatars/8/" + SHA256 + ".webp", 7)).isNull();
        assertThat(ImageRules.avatarKey("avatars/7/" + SHA256 + ".gif", 7)).isNull();
        assertThat(ImageRules.avatarKey("avatars/7/11111111-2222-3333-4444-555555555555.png", 7))
                .isNull();
        assertThat(ImageRules.avatarKey("avatars/builtin/human-1.webp", 7)).isNull();
        assertThat(ImageRules.isUploadedAvatar("avatars/7/" + SHA256 + ".webp")).isTrue();
        assertThat(ImageRules.isUploadedAvatar("avatars/builtin/human-1.webp")).isFalse();
        assertThat(ImageRules.isBuiltinAvatar("avatars/builtin/human-1.webp")).isTrue();
        assertThat(ImageRules.isBuiltinAvatar("avatars/builtin/agent-3.webp")).isTrue();
    }

    @Test
    void 内置头像兼容旧短名归一化且读取解析只认内置或本人对象() {
        assertThat(ImageRules.normalizeBuiltinAvatar("female_01")).isEqualTo("avatars/builtin/human-1.webp");
        assertThat(ImageRules.normalizeBuiltinAvatar("agent_gold")).isEqualTo("avatars/builtin/agent-3.webp");
        assertThat(ImageRules.resolveAvatarObjectKey("avatars/builtin/human-2.webp", 7))
                .isEqualTo("avatars/builtin/human-2.webp");
        assertThat(ImageRules.resolveAvatarObjectKey("female_02", 7)).isEqualTo("avatars/builtin/human-2.webp");
        assertThat(ImageRules.resolveAvatarObjectKey("avatars/7/" + SHA256 + ".webp", 7))
                .isEqualTo("avatars/7/" + SHA256 + ".webp");
        assertThat(ImageRules.resolveAvatarObjectKey("avatars/8/" + SHA256 + ".webp", 7))
                .isNull();
        assertThat(ImageRules.resolveAvatarObjectKey(null, 7)).isNull();
    }

    @Test
    void 表情key只认本包且允许动图() {
        assertThat(ImageRules.stickerKey("stickers/9/" + SHA256 + ".gif", 9)).isNotNull();
        assertThat(ImageRules.stickerKey("stickers/9/" + SHA256 + ".gif", 10)).isNull();
        assertThat(ImageRules.stickerKey("stickers/9/" + SHA256 + ".bmp", 9)).isNull();
        assertThat(ImageRules.stickerKey("stickers/9/not-a-sha256.gif", 9)).isNull();
    }

    @Test
    void 头像上限2MB且不收GIF() {
        assertThat(ImageRules.avatarExtension("image/png")).isEqualTo("png");
        assertThatThrownBy(() -> ImageRules.requireAvatar("image/gif", 1))
                .isInstanceOf(ApiException.class)
                .extracting("code")
                .isEqualTo("unsupported_image_type");
        assertThatThrownBy(() -> ImageRules.requireAvatar("image/png", ImageRules.AVATAR_MAX_BYTES + 1))
                .isInstanceOf(ApiException.class)
                .extracting("code")
                .isEqualTo("file_too_large");
    }

    @Test
    void 表情上限1MB且收GIF() {
        assertThat(ImageRules.stickerExtension("image/gif")).isEqualTo("gif");
        assertThatThrownBy(() -> ImageRules.requireSticker("image/bmp", 1))
                .isInstanceOf(ApiException.class)
                .extracting("code")
                .isEqualTo("unsupported_image_type");
        assertThatThrownBy(() -> ImageRules.requireSticker("image/gif", ImageRules.STICKER_MAX_BYTES + 1))
                .isInstanceOf(ApiException.class)
                .extracting("code")
                .isEqualTo("file_too_large");
    }
}
