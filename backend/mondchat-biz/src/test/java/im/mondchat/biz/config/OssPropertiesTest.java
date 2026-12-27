package im.mondchat.biz.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Endpoint normalization and configuration completeness checks. */
class OssPropertiesTest {

    private static OssProperties endpoint(String endpoint) {
        return new OssProperties("ak", "sk", "example-bucket", endpoint, null, false);
    }

    @Test
    void 空白bucket与endpoint保持空串() {
        OssProperties nullValues = new OssProperties("ak", "sk", null, null, null, false);
        assertThat(nullValues.bucket()).isEmpty();
        assertThat(nullValues.endpoint()).isEmpty();

        OssProperties blankValues = new OssProperties("ak", "sk", "   ", "   ", null, false);
        assertThat(blankValues.bucket()).isEmpty();
        assertThat(blankValues.endpoint()).isEmpty();
    }

    @Test
    void 缺scheme时补https() {
        assertThat(endpoint("oss.example.com").endpoint()).isEqualTo("https://oss.example.com");
    }

    @Test
    void 保留已有scheme并去掉结尾斜杠() {
        assertThat(endpoint("http://oss.example.com").endpoint()).isEqualTo("http://oss.example.com");
        assertThat(endpoint("https://oss.example.com/").endpoint()).isEqualTo("https://oss.example.com");
        assertThat(endpoint(" oss.example.com/ ").endpoint()).isEqualTo("https://oss.example.com");
    }

    @Test
    void configured要求四项均非空() {
        assertThat(new OssProperties("ak", "sk", "example-bucket", "https://oss.example.com", null, false).configured())
                .isTrue();
        assertThat(new OssProperties(null, "sk", "example-bucket", "https://oss.example.com", null, false).configured())
                .isFalse();
        assertThat(new OssProperties("ak", " ", "example-bucket", "https://oss.example.com", null, false).configured())
                .isFalse();
        assertThat(new OssProperties("ak", "sk", "", "https://oss.example.com", null, false).configured())
                .isFalse();
        assertThat(new OssProperties("ak", "sk", "example-bucket", null, null, false).configured())
                .isFalse();
    }
}
