package im.mondchat.biz.service.media;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import im.mondchat.biz.common.ApiException;
import org.junit.jupiter.api.Test;

/** 图片规则是入口校验的唯一来源：类型、上限与 key 归属都在这里锁死。 */
class ImageRulesTest {

    private static final String UUID = "11111111-2222-3333-4444-555555555555";

    @Test
    void 头像key只认本人前缀与合法扩展名() {
        assertThat(ImageRules.avatarKey("avatars/7/" + UUID + ".webp", 7)).isNotNull();
        assertThat(ImageRules.avatarKey("avatars/8/" + UUID + ".webp", 7)).isNull();
        assertThat(ImageRules.avatarKey("avatars/7/" + UUID + ".gif", 7)).isNull();
        assertThat(ImageRules.avatarKey("avatars/7/not-a-uuid.png", 7)).isNull();
        assertThat(ImageRules.avatarKey("female_01", 7)).isNull();
    }

    @Test
    void 表情key只认本包且允许动图() {
        assertThat(ImageRules.stickerKey("stickers/9/" + UUID + ".gif", 9)).isNotNull();
        assertThat(ImageRules.stickerKey("stickers/9/" + UUID + ".gif", 10)).isNull();
        assertThat(ImageRules.stickerKey("stickers/9/" + UUID + ".bmp", 9)).isNull();
    }

    @Test
    void 头像上限2MB且不收GIF() {
        assertThat(ImageRules.avatarExtension("image/png")).isEqualTo("png");
        assertThatThrownBy(() -> ImageRules.requireAvatar("image/gif", 1))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("unsupported_image_type");
        assertThatThrownBy(() -> ImageRules.requireAvatar("image/png", ImageRules.AVATAR_MAX_BYTES + 1))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("file_too_large");
    }

    @Test
    void 表情上限1MB且收GIF() {
        assertThat(ImageRules.stickerExtension("image/gif")).isEqualTo("gif");
        assertThatThrownBy(() -> ImageRules.requireSticker("image/bmp", 1))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("unsupported_image_type");
        assertThatThrownBy(() -> ImageRules.requireSticker("image/gif", ImageRules.STICKER_MAX_BYTES + 1))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("file_too_large");
    }
}
