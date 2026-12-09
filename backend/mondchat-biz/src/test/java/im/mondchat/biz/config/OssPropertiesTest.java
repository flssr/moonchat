package im.mondchat.biz.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** endpoint 允许只写地域域名：统一补 scheme 并去掉结尾斜杠，避免预签名 URL 不可用。 */
class OssPropertiesTest {

    private static OssProperties endpoint(String endpoint) {
        return new OssProperties("ak", "sk", "moonchat-flssr", endpoint, null, false);
    }

    @Test
    void 空白endpoint用默认值() {
        assertThat(endpoint(null).endpoint()).isEqualTo("https://oss-cn-beijing.aliyuncs.com");
        assertThat(endpoint("   ").endpoint()).isEqualTo("https://oss-cn-beijing.aliyuncs.com");
    }

    @Test
    void 缺scheme时补https() {
        assertThat(endpoint("oss-cn-beijing.aliyuncs.com").endpoint())
                .isEqualTo("https://oss-cn-beijing.aliyuncs.com");
    }

    @Test
    void 保留已有scheme并去掉结尾斜杠() {
        assertThat(endpoint("http://oss-cn-beijing.aliyuncs.com").endpoint())
                .isEqualTo("http://oss-cn-beijing.aliyuncs.com");
        assertThat(endpoint("https://oss-cn-beijing.aliyuncs.com/").endpoint())
                .isEqualTo("https://oss-cn-beijing.aliyuncs.com");
        assertThat(endpoint(" oss-cn-beijing.aliyuncs.com/ ").endpoint())
                .isEqualTo("https://oss-cn-beijing.aliyuncs.com");
    }
}
