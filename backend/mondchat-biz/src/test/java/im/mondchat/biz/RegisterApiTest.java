package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.service.account.impl.EmailVerificationCodeServiceImpl;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;

/** #1 注册：两行同事务、邮箱归一、验证码校验（一次性/TTL/错误次数）与入口校验。 */
class RegisterApiTest extends ApiTestSupport {

    @Autowired
    private StringRedisTemplate redis;

    @Test
    void 注册写两行且消费一次性验证码() throws Exception {
        String email = uniqueEmail();
        String code = emailVerificationCodes.issueRegisterCode(email);
        String redisKey = EmailVerificationCodeServiceImpl.REGISTER_KEY_PREFIX + email;
        Long ttl = redis.getExpire(redisKey);
        assertThat(ttl).isNotNull().isPositive().isLessThanOrEqualTo(300L);

        String body = register(email, "secret123", "小明", code);

        long accountId = ((Number) JsonPath.read(body, "$.account_id")).longValue();
        assertThat(JsonPath.read(body, "$.type").toString()).isEqualTo("human");
        // 用过即失效
        assertThat(redis.hasKey(redisKey)).isFalse();

        assertThat(jdbc.queryForObject("select type from account where id = ?", String.class, accountId))
                .isEqualTo("human");
        assertThat(jdbc.queryForObject("select owner_account_id from account where id = ?", Long.class, accountId))
                .isNull();
        assertThat(jdbc.queryForObject(
                        "select display_name from account_info where account_id = ?", String.class, accountId))
                .isEqualTo("小明");
        assertThat(jdbc.queryForObject(
                        "select credential_hash from account_info where account_id = ?", String.class, accountId))
                .startsWith("bcrypt$2a$10$");

        // 复用同一个验证码必须失败
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"重试","email_code":"%s"}
                                """.formatted(email, code)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_email_code"));
    }

    @Test
    void 注册把邮箱归一后匹配验证码并入库() throws Exception {
        String rawEmail = "  MiXeD" + System.nanoTime() + "@Example.COM ";
        String normalized = rawEmail.trim().toLowerCase();
        String code = emailVerificationCodes.issueRegisterCode(normalized);

        String body = register(rawEmail, "secret123", "阿吉", code);
        long accountId = ((Number) JsonPath.read(body, "$.account_id")).longValue();

        assertThat(jdbc.queryForObject("select email from account_info where account_id = ?", String.class, accountId))
                .isEqualTo(normalized);
    }

    @Test
    void 邮箱已被注册返回冲突() throws Exception {
        String email = uniqueEmail();
        register(email, "secret123", "第一个");
        String secondCode = emailVerificationCodes.issueRegisterCode(email);

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"第二个","email_code":"%s"}
                                """.formatted(email, secondCode)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
    }

    @Test
    void 验证码错误累计五次后作废必须重发() throws Exception {
        String email = uniqueEmail();
        String realCode = emailVerificationCodes.issueRegisterCode(email);
        String wrongCode = "000000".equals(realCode) ? "111111" : "000000";

        for (int i = 1; i <= 4; i++) {
            mockMvc.perform(post("/api/auth/register")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""
                                    {"email":"%s","password":"secret123","display_name":"错码","email_code":"%s"}
                                    """.formatted(email, wrongCode)))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("invalid_email_code"));
        }

        // 第 5 次错误触发作废
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"错码","email_code":"%s"}
                                """.formatted(email, wrongCode)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("email_code_too_many_attempts"));

        // 作废后即使输入原本正确的验证码也必须被拒绝
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"真码","email_code":"%s"}
                                """.formatted(email, realCode)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_email_code"));

        // 重新发码后可正常注册
        String freshCode = emailVerificationCodes.issueRegisterCode(email);
        register(email, "secret123", "重发后成功", freshCode);
    }

    @Test
    void 验证码过期后失效() throws Exception {
        String email = uniqueEmail();
        String code = emailVerificationCodes.issueRegisterCode(email);
        String redisKey = EmailVerificationCodeServiceImpl.REGISTER_KEY_PREFIX + email;
        redis.expire(redisKey, Duration.ofMillis(100));
        Thread.sleep(250);

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"过期","email_code":"%s"}
                                """.formatted(email, code)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("invalid_email_code"));
    }

    @Test
    void 未配置人机验证AKSK时启动不崩且返回captcha_unavailable() throws Exception {
        mockMvc.perform(get("/api/auth/captcha-config"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("captcha_unavailable"));

        mockMvc.perform(post("/api/auth/email-code")
                        .header("X-Forwarded-For", "198.51.100.1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","captcha_verify_param":"token"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("captcha_unavailable"));
    }

    @Test
    void 入口校验拦下密码纯数字与过短() throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"12345678","display_name":"纯数字","email_code":"123456"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("password"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"short7!","display_name":"太短","email_code":"123456"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("password"));
    }

    @Test
    void 入口校验拦下名字超长邮箱形状与非法验证码() throws Exception {
        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"%s","email_code":"123456"}
                                """.formatted(uniqueEmail(), "名".repeat(21))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("display_name"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"nope","password":"secret123","display_name":"邮箱错","email_code":"123456"}
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.field").value("email"));

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","password":"secret123","display_name":"码错","email_code":"12ab56"}
                                """.formatted(uniqueEmail())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("email_code"));
    }
}
