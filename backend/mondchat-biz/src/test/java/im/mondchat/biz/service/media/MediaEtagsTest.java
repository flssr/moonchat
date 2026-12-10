package im.mondchat.biz.service.media;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import org.junit.jupiter.api.Test;

class MediaEtagsTest {

    @Test
    void 内容寻址摘要直接生成强标签() throws Exception {
        String sha = HexFormat.of().formatHex(
                MessageDigest.getInstance("SHA-256").digest(new byte[] {1, 2, 3}));

        assertThat(MediaEtags.ofSha256(sha)).isEqualTo("\"" + sha + "\"");
        assertThat(MediaEtags.ofContent(new byte[] {1, 2, 3})).isEqualTo("\"" + sha + "\"");
    }

    @Test
    void 条件请求支持强标签弱标签列表与通配() {
        String etag = "\"abc123\"";

        assertThat(MediaEtags.matches(etag, etag)).isTrue();
        assertThat(MediaEtags.matches("W/" + etag, etag)).isTrue();
        assertThat(MediaEtags.matches("\"other\", " + etag, etag)).isTrue();
        assertThat(MediaEtags.matches("*", etag)).isTrue();
        assertThat(MediaEtags.matches(null, etag)).isFalse();
        assertThat(MediaEtags.matches("  ", etag)).isFalse();
        assertThat(MediaEtags.matches("\"other\"", etag)).isFalse();
    }

    @Test
    void 只剥首尾成对引号不会把畸形值折叠成合法标签() {
        String etag = "\"abc123\"";

        assertThat(MediaEtags.matches("\"abc123", etag)).isFalse();
        assertThat(MediaEtags.matches("ab\"c123\"", etag)).isFalse();
        assertThat(MediaEtags.matches("\"a\"bc123\"", etag)).isFalse();
        assertThat(MediaEtags.matches("\"abc\"123\"", etag)).isFalse();
        assertThat(MediaEtags.matches("\"ABC123\"", etag)).isFalse();
        assertThat(MediaEtags.ofSha256("ABC123")).isEqualTo(etag);
    }

    @Test
    void 非内容寻址对象按读取字节计算摘要() {
        byte[] bytes = "avatar-bytes".getBytes(StandardCharsets.UTF_8);

        assertThat(MediaEtags.ofContent(bytes)).isEqualTo(MediaEtags.ofContent(bytes.clone()));
        assertThat(MediaEtags.ofContent(bytes))
                .isNotEqualTo(MediaEtags.ofContent("other-avatar".getBytes(StandardCharsets.UTF_8)));
    }
}
