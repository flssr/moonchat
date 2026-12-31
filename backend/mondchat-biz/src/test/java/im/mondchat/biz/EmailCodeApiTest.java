package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.service.captcha.CaptchaVerifier;
import im.mondchat.biz.service.mail.MailSender;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

/** 注册发码与双闸全链路集成测试：真实 PG + Redis，人机验证与邮件发送替换为内存桩，不依赖外网。 */
@Import(EmailCodeApiTest.StubVerificationConfig.class)
@TestPropertySource(
        properties = {
            "mondchat.limit.email-code-cooldown-seconds=60",
            "mondchat.limit.email-code-per-hour-per-email=3",
            "mondchat.limit.email-code-per-hour-per-ip=4"
        })
class EmailCodeApiTest extends ApiTestSupport {

    @Autowired
    private StubCaptchaVerifier stubCaptcha;

    @Autowired
    private RecordingMailSender recordingMail;

    @Autowired
    private StringRedisTemplate redis;

    @BeforeEach
    void resetStubs() {
        stubCaptcha.reset();
        recordingMail.reset();
    }

    @Test
    void 获取人机验证公开配置不暴露密钥() throws Exception {
        mockMvc.perform(get("/api/auth/captcha-config"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.prefix").value("testprefix"))
                .andExpect(jsonPath("$.scene_id").value("testscene"))
                .andExpect(jsonPath("$.region").value("cn"))
                .andExpect(jsonPath("$.ekey").doesNotExist())
                .andExpect(jsonPath("$.ak_id").doesNotExist())
                .andExpect(jsonPath("$.ak_secret").doesNotExist());
    }

    @Test
    void 发码后凭邮箱验证码完成注册() throws Exception {
        String rawEmail = "  VerifyUser" + System.nanoTime() + "@Example.COM ";
        String normalized = rawEmail.trim().toLowerCase();

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.10")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"valid-token"}
                                """.formatted(rawEmail)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ttl_seconds").value(300))
                .andExpect(jsonPath("$.cooldown_seconds").value(60));

        assertThat(recordingMail.sent).hasSize(1);
        SentMail mail = recordingMail.sent.getFirst();
        assertThat(mail.email()).isEqualTo(normalized);
        assertThat(mail.code()).matches("\\d{6}");
        assertThat(mail.ttlMinutes()).isEqualTo(5);

        register(rawEmail, "secret123", "通过双闸", mail.code());
    }

    @Test
    void 人机验证失败拒绝发码且不消耗邮箱冷却() throws Exception {
        String email = uniqueEmail();
        stubCaptcha.mode = StubCaptchaVerifier.Mode.FAIL;

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.11")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"bad-token"}
                                """.formatted(email)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("captcha_failed"));

        assertThat(recordingMail.sent).isEmpty();

        // 切回通过后同一邮箱应能立即发码（未被失败的人机验证锁进冷却）
        stubCaptcha.mode = StubCaptchaVerifier.Mode.PASS;
        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.11")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"good-token"}
                                """.formatted(email)))
                .andExpect(status().isOk());
        assertThat(recordingMail.sent).hasSize(1);
    }

    @Test
    void 人机验证不可用返回503且不发信() throws Exception {
        stubCaptcha.mode = StubCaptchaVerifier.Mode.UNAVAILABLE;

        mockMvc.perform(get("/api/auth/captcha-config"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("captcha_unavailable"));

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.12")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"any-token"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("captcha_unavailable"));

        assertThat(recordingMail.sent).isEmpty();
    }

    @Test
    void 同邮箱60秒内只能发一次且不重复调人机验证() throws Exception {
        String email = uniqueEmail();

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.20")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t1"}
                                """.formatted(email)))
                .andExpect(status().isOk());

        // 带大小写和空格的同一个邮箱同样被 60 秒冷却拦住，且不会二次调用阿里云人机验证
        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.20")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":" %s ","captcha_verify_param":"t2"}
                                """.formatted(email.toUpperCase())))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));

        assertThat(stubCaptcha.verifyCalls.get()).isEqualTo(1);
        assertThat(recordingMail.sent).hasSize(1);
    }

    @Test
    void 同邮箱每小时超过上限返回429() throws Exception {
        String email = uniqueEmail();
        String cooldownKey = "mondchat:ratelimit:email-code:cooldown:" + email;

        // 本测试类把每邮箱每小时上限配成 3：清掉冷却后连续发 3 次成功，第 4 次 429
        for (int i = 0; i < 3; i++) {
            redis.delete(cooldownKey);
            mockMvc.perform(post("/api/auth/email-code")
                            .header("X-Forwarded-For", "198.51.100." + (30 + i))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"email":"%s","captcha_verify_param":"t-%d"}
                                    """.formatted(email, i)))
                    .andExpect(status().isOk());
        }

        redis.delete(cooldownKey);
        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.39")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-over"}
                                """.formatted(email)))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 同IP每小时超过上限返回429且不被伪造XFF首项绕过() throws Exception {
        // 本测试类把同 IP 每小时上限配成 4；即使客户端每次伪造不同的 XFF 左项，OpenResty 追加的右项仍是同一个真实 IP
        for (int i = 0; i < 4; i++) {
            mockMvc.perform(post("/api/auth/email-code")
                            .header("X-Forwarded-For", "203.0.113." + i + ", 198.51.100.99")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"email":"%s","captcha_verify_param":"t-%d"}
                                    """.formatted(uniqueEmail(), i)))
                    .andExpect(status().isOk());
        }

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "203.0.113.200, 198.51.100.99")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-blocked"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 私有或回环代理来源取XFF最右端且不同客户端各自成桶() throws Exception {
        String[] proxies = {"172.19.0.1", "10.1.2.3", "192.168.1.5", "127.0.0.1", "::1", "fd00::1", "fe80::1"};
        for (int i = 0; i < proxies.length; i++) {
            String clientIp = "203.0.113." + (100 + i);
            mockMvc.perform(post("/api/auth/email-code")
                            .with(remoteAddr(proxies[i]))
                            .header("X-Forwarded-For", "192.0.2.1, " + clientIp)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"email":"%s","captcha_verify_param":"t-%d"}
                                    """.formatted(uniqueEmail(), i)))
                    .andExpect(status().isOk());
            assertThat(redis.opsForValue().get("mondchat:ratelimit:email-code:ip:" + clientIp))
                    .isEqualTo("1");
        }
        assertThat(redis.hasKey("mondchat:ratelimit:email-code:ip:172.19.0.1")).isFalse();
    }

    @Test
    void 公网来源忽略伪造XFF仍按remoteAddr限流() throws Exception {
        // Test class sets the per-IP hourly cap to 4.
        for (int i = 0; i < 4; i++) {
            mockMvc.perform(post("/api/auth/email-code")
                            .with(remoteAddr("192.0.2.5"))
                            .header("X-Forwarded-For", "203.0.113." + (150 + i))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"email":"%s","captcha_verify_param":"t-%d"}
                                    """.formatted(uniqueEmail(), i)))
                    .andExpect(status().isOk());
        }

        mockMvc.perform(post("/api/auth/email-code")
                        .with(remoteAddr("192.0.2.5"))
                        .header("X-Forwarded-For", "203.0.113.200")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-blocked"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
        assertThat(redis.hasKey("mondchat:ratelimit:email-code:ip:203.0.113.150"))
                .isFalse();
    }

    @Test
    void 已注册邮箱发码返回409且不发信() throws Exception {
        String email = uniqueEmail();
        register(email, "secret123", "已存在");

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.50")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-conflict"}
                                """.formatted(email)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));

        assertThat(recordingMail.sent).isEmpty();
    }

    @Test
    void 发信失败回503并撤销验证码与冷却允许重试() throws Exception {
        String email = uniqueEmail();
        recordingMail.failNext = true;

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.60")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-fail"}
                                """.formatted(email)))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("mail_send_failed"));

        // 冷却已释放，恢复发信后可立即重发并成功注册
        recordingMail.failNext = false;
        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.60")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"t-ok"}
                                """.formatted(email)))
                .andExpect(status().isOk());

        assertThat(recordingMail.sent).hasSize(1);
        register(email, "secret123", "重试成功", recordingMail.sent.getFirst().code());
    }

    @Test
    void 发码入口校验邮箱与人机参数() throws Exception {
        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.70")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"bad-email","captcha_verify_param":"t"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("email"));

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.70")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"   "}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("captcha_verify_param"));
    }

    private static RequestPostProcessor remoteAddr(String remoteAddr) {
        return request -> {
            request.setRemoteAddr(remoteAddr);
            return request;
        };
    }

    record SentMail(String email, String code, int ttlMinutes) {}

    static class StubCaptchaVerifier implements CaptchaVerifier {
        enum Mode {
            PASS,
            FAIL,
            UNAVAILABLE
        }

        volatile Mode mode = Mode.PASS;
        final AtomicInteger verifyCalls = new AtomicInteger();

        void reset() {
            mode = Mode.PASS;
            verifyCalls.set(0);
        }

        @Override
        public ClientConfig clientConfig() {
            if (mode == Mode.UNAVAILABLE) {
                throw ApiException.captchaUnavailable();
            }
            return new ClientConfig("testprefix", "testscene", "cn");
        }

        @Override
        public void verify(String captchaVerifyParam) {
            verifyCalls.incrementAndGet();
            if (mode == Mode.UNAVAILABLE) {
                throw ApiException.captchaUnavailable();
            }
            if (mode == Mode.FAIL) {
                throw ApiException.captchaFailed();
            }
        }
    }

    static class RecordingMailSender implements MailSender {
        final List<SentMail> sent = new CopyOnWriteArrayList<>();
        volatile boolean failNext;

        void reset() {
            sent.clear();
            failNext = false;
        }

        @Override
        public void sendVerificationCode(String toEmail, String code, int ttlMinutes) {
            if (failNext) {
                throw ApiException.mailSendFailed();
            }
            sent.add(new SentMail(toEmail, code, ttlMinutes));
        }
    }

    @TestConfiguration
    static class StubVerificationConfig {
        @Bean
        @Primary
        StubCaptchaVerifier stubCaptchaVerifier() {
            return new StubCaptchaVerifier();
        }

        @Bean
        @Primary
        RecordingMailSender recordingMailSender() {
            return new RecordingMailSender();
        }
    }
}
