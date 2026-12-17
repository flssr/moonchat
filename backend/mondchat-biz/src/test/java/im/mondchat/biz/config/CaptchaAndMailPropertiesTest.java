package im.mondchat.biz.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import org.junit.jupiter.api.Test;

class CaptchaAndMailPropertiesTest {

    @Test
    void 验证码配置缺省不崩且toString不泄露密钥() {
        CaptchaProperties empty = new CaptchaProperties(null, null, null, null, null, null, null);
        assertThat(empty.configured()).isFalse();
        assertThat(empty.region()).isEqualTo("cn");
        assertThat(empty.endpoint()).isEqualTo("captcha.cn-shanghai.aliyuncs.com");

        CaptchaProperties full = new CaptchaProperties(
                "pfx1",
                "secret-ekey",
                "scene1",
                "ak-id-val",
                "ak-secret-val",
                "cn",
                "https://captcha.cn-shanghai.aliyuncs.com/");
        assertThat(full.configured()).isTrue();
        assertThat(full.endpoint()).isEqualTo("captcha.cn-shanghai.aliyuncs.com");
        assertThat(full.toString())
                .doesNotContain("secret-ekey")
                .doesNotContain("ak-id-val")
                .doesNotContain("ak-secret-val");
    }

    @Test
    void 邮件配置默认日志模式校验非法模式且toString不泄露密码() {
        MailProperties defaults = new MailProperties(null, null, null, null, null, null, null, null);
        assertThat(defaults.mode()).isEqualTo(MailProperties.MODE_LOG);
        assertThat(defaults.port()).isEqualTo(465);
        assertThat(defaults.codeTtl()).isEqualTo(Duration.ofMinutes(5));
        assertThat(defaults.codeMaxAttempts()).isEqualTo(5);
        assertThat(defaults.smtpConfigured()).isFalse();

        MailProperties smtp = new MailProperties(
                "DirectMail",
                "smtpdm.aliyun.com",
                465,
                "noreply@example.com",
                "smtp-secret-pass",
                "noreply@example.com",
                Duration.ofMinutes(5),
                5);
        assertThat(smtp.mode()).isEqualTo(MailProperties.MODE_DIRECTMAIL);
        assertThat(smtp.smtpConfigured()).isTrue();
        assertThat(smtp.toString()).doesNotContain("smtp-secret-pass");

        assertThatThrownBy(() -> new MailProperties("invalid", null, null, null, null, null, null, null))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
