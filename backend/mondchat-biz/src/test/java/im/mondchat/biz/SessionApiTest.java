package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.nimbusds.jwt.JWTClaimsSet;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;

/** #3 换 Dispatch 凭据：归属者与 agent 两种形态。 */
class SessionApiTest extends ApiTestSupport {

    @Test
    void 归属者换到Dispatch可用JWT且issuerAudience与sub正确() throws Exception {
        Caller me = newCaller();

        String body = mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + me.accountId() + "}"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        assertThat(((Number) JsonPath.read(body, "$.account_id")).longValue()).isEqualTo(me.accountId());
        assertThat(JsonPath.read(body, "$.dispatch.gateway_url").toString()).endsWith("/im");

        JWTClaimsSet claims = loginClaims(JsonPath.read(body, "$.dispatch.credential"));
        assertThat(claims.getSubject()).isEqualTo(Long.toString(me.accountId()));
        assertThat(claims.getIssuer()).isEqualTo("mondchat");
        assertThat(claims.getAudience()).contains("mondchat-client");
        assertThat(claims.getStringClaim("source")).isEqualTo("owner");
    }

    @Test
    void 换凭据会等待账号行锁释放() throws Exception {
        Caller me = newCaller();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try (Connection lock = jdbc.getDataSource().getConnection()) {
            lock.setAutoCommit(false);
            try (PreparedStatement statement =
                    lock.prepareStatement("select id from account where id = ? for update")) {
                statement.setLong(1, me.accountId());
                statement.executeQuery().close();
            }
            Future<Integer> issued = pool.submit(() -> mockMvc.perform(post("/api/sessions")
                            .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"account_id\":" + me.accountId() + "}"))
                    .andReturn()
                    .getResponse()
                    .getStatus());

            assertThatThrownBy(() -> issued.get(300, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            lock.commit();
            assertThat(issued.get(5, TimeUnit.SECONDS)).isEqualTo(200);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void 归属者切进名下agent账号时顺带拿到该账号的登录JWT() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        String body = mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + agent.accountId() + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account_id").value(agent.accountId()))
                .andExpect(jsonPath("$.login_token").exists())
                .andExpect(jsonPath("$.login_expires_at").exists())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        // 这份 JWT 是「那个 agent 账号」的登录凭据，sub 必须是它，来源因此是 owner
        String loginToken = JsonPath.read(body, "$.login_token");
        JWTClaimsSet claims = loginClaims(loginToken);
        assertThat(claims.getSubject()).isEqualTo(Long.toString(agent.accountId()));
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/accounts/mine")
                        .header(HttpHeaders.AUTHORIZATION, bearer(loginToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].account_id").value(agent.accountId()));
    }

    @Test
    void 账号密钥形态不发登录JWT() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_key":"%s"}
                                """.formatted(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.login_token").doesNotExist())
                .andExpect(jsonPath("$.login_expires_at").doesNotExist());
    }

    @Test
    void 归属者能换到名下agent账号的凭据() throws Exception {
        Caller me = newCaller();
        long agentId = insertAgent(me.accountId(), "小助手", Instant.now());

        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + agentId + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account_id").value(agentId))
                .andExpect(jsonPath("$.type").value("agent"))
                .andExpect(jsonPath("$.display_name").value("小助手"))
                .andExpect(jsonPath("$.dispatch.credential").exists());
    }

    @Test
    void 不在我名下的账号返回禁止() throws Exception {
        Caller me = newCaller();
        Caller other = newCaller();

        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + other.accountId() + "}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("forbidden"));
    }

    @Test
    void 账号不存在返回未找到() throws Exception {
        Caller me = newCaller();

        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":99999999}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 冻结账号换会话与切入冻结agent或密钥形态均回account_frozen() throws Exception {
        Caller owner = newCaller();
        Agent agent = newAgent(owner, "小助手");

        // 目标 agent 冻结：正常归属者切入与 agent 密钥换会话均被拦
        freezeAccount(agent.accountId());
        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + agent.accountId() + "}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_key":"%s"}
                                """.formatted(agent.accountKey())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));

        // 归属者自身冻结：旧 JWT 换会话与调读接口全部被认证入口拦截
        freezeAccount(owner.accountId());
        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_id\":" + owner.accountId() + "}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/accounts/me")
                        .header(HttpHeaders.AUTHORIZATION, bearer(owner.token())))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("account_frozen"));
    }

    @Test
    void 账号密钥换到该账号的Dispatch凭据且保留agent来源() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        String body = mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_key":"%s"}
                                """.formatted(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.account_id").value(agent.accountId()))
                .andExpect(jsonPath("$.type").value("agent"))
                .andExpect(jsonPath("$.display_name").value("小助手"))
                .andExpect(jsonPath("$.dispatch.credential").exists())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);

        JWTClaimsSet claims = loginClaims(JsonPath.read(body, "$.dispatch.credential"));
        assertThat(claims.getSubject()).isEqualTo(Long.toString(agent.accountId()));
        assertThat(claims.getStringClaim("source")).isEqualTo("agent");
    }

    @Test
    void agent刷新Dispatch凭据后仍是agent且不能建agent() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");
        String session = mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"account_key\":\"%s\"}".formatted(agent.accountKey())))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String dispatchToken = JsonPath.read(session, "$.dispatch.credential");

        String refreshed = mockMvc.perform(
                        post("/api/auth/refresh").header(HttpHeaders.AUTHORIZATION, bearer(dispatchToken)))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String token = JsonPath.read(refreshed, "$.token");
        assertThat(loginClaims(token).getStringClaim("source")).isEqualTo("agent");
        mockMvc.perform(post("/api/agent-accounts")
                        .header(HttpHeaders.AUTHORIZATION, bearer(token))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"display_name\":\"越权 agent\"}"))
                .andExpect(status().isForbidden());
    }

    @Test
    void 乱写的密钥是未认证() throws Exception {
        mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_key":"not-a-real-key"}
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthenticated"));
    }

    @Test
    void 两种形态混用是校验失败() throws Exception {
        Caller me = newCaller();
        Agent agent = newAgent(me, "小助手");

        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d,"account_key":"%s"}
                                """.formatted(agent.accountId(), agent.accountKey())))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("account_key"));
    }

    @Test
    void 缺凭据与两种形态都不给() throws Exception {
        Caller me = newCaller();

        mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"account_id":%d}
                                """.formatted(me.accountId())))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("unauthenticated"));

        mockMvc.perform(post("/api/sessions")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("account_id"));
    }
}
