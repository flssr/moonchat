package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.matchesPattern;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** 头像上传：预签名签发、类型/大小校验、确认后落库、读取代理与旧对象清理。 */
@Import(MediaTestConfig.class)
class AvatarUploadApiTest extends ApiTestSupport {

    @Autowired
    FakeObjectStorage storage;

    @Test
    void 上传头像后读接口回显对象key且能按账号读回字节() throws Exception {
        Caller me = newCaller();

        String ticket = postTicket(me.token(), "image/png", 1024)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key",
                        matchesPattern("avatars/" + me.accountId() + "/[0-9a-f-]{36}\\.png")))
                .andExpect(jsonPath("$.upload_url", containsString("X-Test=1")))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String key = JsonPath.read(ticket, "$.object_key");
        byte[] bytes = new byte[] {1, 2, 3, 4};
        storage.put(key, "image/png", bytes);

        putAvatar(me.token(), key)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(key));

        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/png"))
                .andExpect(content().bytes(bytes));

        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(key));

        assertThat(loginBody(emailOf(me.accountId()), "secret123")).contains("\"avatar\":\"" + key + "\"");
    }

    @Test
    void 头像类型与大小在上传凭证入口就被拒绝() throws Exception {
        Caller me = newCaller();

        postTicket(me.token(), "image/gif", 1024)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));
        postTicket(me.token(), "image/png", 2L * 1024 * 1024 + 1)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("file_too_large"));
        postTicket(me.token(), "image/png", 0)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("size_bytes"));
    }

    @Test
    void 不能用别人的头像key也不能确认未上传的对象() throws Exception {
        Caller owner = newCaller();
        Caller other = newCaller();
        String ticket = postTicket(owner.token(), "image/webp", 1024)
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String ownerKey = JsonPath.read(ticket, "$.object_key");

        putAvatar(other.token(), ownerKey)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("avatar"));

        putAvatar(other.token(), "avatars/" + other.accountId()
                + "/00000000-0000-0000-0000-000000000000.webp")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("upload_not_ready"));
    }

    @Test
    void 换头像与清空会在提交后清理旧对象() throws Exception {
        Caller me = newCaller();
        String first = confirmAvatar(me, "image/jpeg", new byte[] {1});
        String second = confirmAvatar(me, "image/png", new byte[] {2});

        assertThat(storage.deleted).contains(first);
        assertThat(storage.deleted).doesNotContain(second);

        putAvatar(me.token(), null).andExpect(status().isOk());
        assertThat(storage.deleted).contains(second);
    }

    @Test
    void 平台默认头像没有对象读接口回404() throws Exception {
        Caller me = newCaller();
        putAvatar(me.token(), "female_01").andExpect(status().isOk());

        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 读头像需要登录() throws Exception {
        Caller me = newCaller();
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar"))
                .andExpect(status().isUnauthorized());
    }

    private String confirmAvatar(Caller me, String contentType, byte[] bytes) throws Exception {
        String ticket = postTicket(me.token(), contentType, bytes.length)
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, contentType, bytes);
        putAvatar(me.token(), key).andExpect(status().isOk());
        return key;
    }

    private ResultActions postTicket(String token, String contentType, long size) throws Exception {
        return mockMvc.perform(post("/api/accounts/me/avatar/upload-ticket")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"content_type":"%s","size_bytes":%d}
                        """.formatted(contentType, size)));
    }

    private ResultActions putAvatar(String token, String avatar) throws Exception {
        String value = avatar == null ? "null" : "\"" + avatar + "\"";
        return mockMvc.perform(put("/api/accounts/me/avatar")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"avatar\":" + value + "}"));
    }

    private String emailOf(long accountId) {
        return jdbc.queryForObject("select email from account_info where account_id = ?",
                String.class, accountId);
    }
}
