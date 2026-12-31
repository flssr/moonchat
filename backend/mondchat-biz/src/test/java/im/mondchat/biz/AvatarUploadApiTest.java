package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.service.media.BuiltinAvatarInitializer;
import im.mondchat.biz.service.media.ImageRules;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;

/** 头像上传与内置头像代理：SHA-256 去重、声明一致性校验、限流、按引用清理与内置对象读取。 */
@Import(MediaTestConfig.class)
class AvatarUploadApiTest extends ApiTestSupport {

    @Autowired
    FakeObjectStorage storage;

    @Autowired
    BuiltinAvatarInitializer builtinAvatarInitializer;

    @Autowired
    StringRedisTemplate redis;

    @Test
    void 上传头像后读接口回显内容寻址key且能按账号读回字节() throws Exception {
        Caller me = newCaller();
        byte[] bytes = new byte[] {1, 2, 3, 4};
        String sha = sha256(bytes);
        String expectedKey = "avatars/" + me.accountId() + "/" + sha + ".webp";

        String ticket = postTicket(me.token(), "image/webp", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key").value(expectedKey))
                .andExpect(jsonPath("$.already_exists").value(false))
                .andExpect(jsonPath("$.upload_url", containsString("X-Test=1")))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/webp", bytes);

        putUploadedAvatar(me.token(), key, sha, "image/webp", bytes.length)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(key));

        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/webp"))
                .andExpect(content().bytes(bytes));

        mockMvc.perform(get("/api/accounts/me").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(key));

        assertThat(loginBody(emailOf(me.accountId()), "secret123")).contains("\"avatar\":\"" + key + "\"");
    }

    @Test
    void agent账号上传自定义头像后可读回字节且仍能设置自己的内置头像() throws Exception {
        Caller owner = newCaller();
        Agent agent = newAgent(owner, "小助手");
        byte[] bytes = new byte[] {5, 6, 7, 8};
        String sha = sha256(bytes);
        String expectedKey = "avatars/" + agent.accountId() + "/" + sha + ".webp";

        String ticket = postTicket(agent.accountKey(), "image/webp", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key").value(expectedKey))
                .andExpect(jsonPath("$.already_exists").value(false))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/webp", bytes);

        putUploadedAvatar(agent.accountKey(), key, sha, "image/webp", bytes.length)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(key));

        mockMvc.perform(get("/api/accounts/" + agent.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/webp"))
                .andExpect(content().bytes(bytes));

        builtinAvatarInitializer.sync();
        String builtin = ImageRules.AGENT_BUILTIN_AVATARS.getFirst();
        putAvatar(agent.accountKey(), builtin)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(builtin));
        assertThat(storage.deleted).contains(key);
        mockMvc.perform(get("/api/accounts/" + agent.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(agent.accountKey())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/webp"))
                .andExpect(content().bytes(storage.objects.get(builtin).bytes()));
    }

    @Test
    void 同图两次上传HEAD命中直接复用且只存在一个对象() throws Exception {
        Caller me = newCaller();
        byte[] bytes = "same-avatar-bytes".getBytes(StandardCharsets.UTF_8);
        String sha = sha256(bytes);

        int presignsBefore = storage.presignCalls.get();
        String firstKey = confirmAvatar(me, "image/webp", bytes);
        assertThat(storage.presignCalls.get()).isEqualTo(presignsBefore + 1);

        // 第二次上传同图：HEAD 命中直接复用，不再签 PUT URL，也不产生第二份对象。
        postTicket(me.token(), "image/webp", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key").value(firstKey))
                .andExpect(jsonPath("$.already_exists").value(true))
                .andExpect(jsonPath("$.upload_url").value(nullValue()))
                .andExpect(jsonPath("$.expires_at").value(nullValue()));
        assertThat(storage.presignCalls.get()).isEqualTo(presignsBefore + 1);

        // 再次确认同一 key：不会误删当前对象。
        putUploadedAvatar(me.token(), firstKey, sha, "image/webp", bytes.length)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.avatar").value(firstKey));
        assertThat(storage.objects).containsKey(firstKey);
        assertThat(storage.deleted).doesNotContain(firstKey);
        long objectsForAccount = storage.objects.keySet().stream()
                .filter(k -> k.startsWith("avatars/" + me.accountId() + "/"))
                .count();
        assertThat(objectsForAccount).isEqualTo(1);
    }

    @Test
    void 确认时重算内容摘要并拒绝与key不符的对象() throws Exception {
        Caller me = newCaller();
        byte[] declared = new byte[] {1, 2, 3, 4};
        byte[] tampered = new byte[] {4, 3, 2, 1};
        String sha = sha256(declared);
        String key = "avatars/" + me.accountId() + "/" + sha + ".webp";
        storage.put(key, "image/webp", tampered);

        putUploadedAvatar(me.token(), key, sha, "image/webp", tampered.length)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("content_mismatch"))
                .andExpect(jsonPath("$.field").value("content_sha256"));
        assertThat(storage.objects).doesNotContainKey(key);
    }

    @Test
    void 头像类型大小与sha256在上传凭证入口就被拒绝() throws Exception {
        Caller me = newCaller();
        String sha = "a".repeat(64);

        postTicket(me.token(), "image/gif", 1024, sha)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));
        postTicket(me.token(), "image/png", 2L * 1024 * 1024 + 1, sha)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("file_too_large"));
        postTicket(me.token(), "image/png", 0, sha)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("size_bytes"));
        postTicket(me.token(), "image/png", 1024, "not-a-sha256")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("content_sha256"));
    }

    @Test
    void 不能用别人key且key与声明内容不一致会被拒绝且不误删已有引用() throws Exception {
        Caller owner = newCaller();
        Caller other = newCaller();
        byte[] bytes = new byte[] {10, 20, 30, 40};
        String sha = sha256(bytes);
        String ownerKey = confirmAvatar(owner, "image/webp", bytes);

        putAvatar(other.token(), ownerKey)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("avatar"));

        putAvatar(other.token(), "avatars/" + other.accountId() + "/" + "0".repeat(64) + ".webp")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("upload_not_ready"));

        // content_sha256 与 key 不一致
        putUploadedAvatar(owner.token(), ownerKey, "f".repeat(64), "image/webp", bytes.length)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("content_sha256"));

        // 声明 size_bytes 与 OSS HEAD 不一致：拒绝，但不能删掉仍在被引用的对象！
        putUploadedAvatar(owner.token(), ownerKey, sha, "image/webp", bytes.length + 10)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("size_bytes"));
        assertThat(storage.objects).containsKey(ownerKey);

        // OSS 实际类型与 key 扩展名不一致
        String badKey = "avatars/" + other.accountId() + "/" + sha + ".webp";
        storage.put(badKey, "image/png", bytes);
        putUploadedAvatar(other.token(), badKey, sha, "image/webp", bytes.length)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));
        assertThat(storage.objects).doesNotContainKey(badKey);
    }

    @Test
    void 换头像与清空按引用清理旧对象且永不删内置头像() throws Exception {
        builtinAvatarInitializer.sync();
        Caller me = newCaller();
        String first = confirmAvatar(me, "image/jpeg", new byte[] {1});
        String second = confirmAvatar(me, "image/png", new byte[] {2});

        assertThat(storage.deleted).contains(first);
        assertThat(storage.deleted).doesNotContain(second);

        // 换到内置头像：清理无引用的 second
        String builtin = ImageRules.HUMAN_BUILTIN_AVATARS.getFirst();
        putAvatar(me.token(), builtin).andExpect(status().isOk());
        assertThat(storage.deleted).contains(second);

        // 再从内置头像清空回首字头像：绝不能删除内置头像对象
        putAvatar(me.token(), null).andExpect(status().isOk());
        assertThat(storage.objects).containsKey(builtin);
        assertThat(storage.deleted).doesNotContain(builtin);

        // 模拟存在第二条引用时切换头像不删除对象
        String shared = confirmAvatar(me, "image/webp", new byte[] {3, 4, 5});
        Caller other = newCaller();
        jdbc.update("update account_info set avatar = ? where account_id = ?", shared, other.accountId());
        putAvatar(me.token(), null).andExpect(status().isOk());
        assertThat(storage.objects).containsKey(shared);
        assertThat(storage.deleted).doesNotContain(shared);
    }

    @Test
    void 内置头像经代理返回字节而首字头像仍回404() throws Exception {
        builtinAvatarInitializer.sync();
        Caller me = newCaller();
        String builtin = ImageRules.HUMAN_BUILTIN_AVATARS.getFirst();
        putAvatar(me.token(), builtin).andExpect(status().isOk());

        byte[] expectedBytes = storage.objects.get(builtin).bytes();
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/webp"))
                .andExpect(content().bytes(expectedBytes));

        // 清空为首字头像（null）：不入库也不存桶，读取回 404 由客户端本地生成
        putAvatar(me.token(), null).andExpect(status().isOk());
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 上传签发限流正常连发不被卡刷到上限返回429() throws Exception {
        Caller me = newCaller();
        for (int i = 0; i < TestStack.MEDIA_UPLOAD_RATE_PER_MINUTE; i++) {
            String sha = sha256(("avatar-rate-" + i).getBytes(StandardCharsets.UTF_8));
            postTicket(me.token(), "image/webp", 128, sha).andExpect(status().isOk());
        }
        assertThat(redis.getExpire("mondchat:ratelimit:media-upload:" + me.accountId()))
                .isPositive();

        String overflowSha = sha256("avatar-rate-overflow".getBytes(StandardCharsets.UTF_8));
        postTicket(me.token(), "image/webp", 128, overflowSha)
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 读头像需要登录() throws Exception {
        Caller me = newCaller();
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")).andExpect(status().isUnauthorized());
    }

    @Test
    void 读头像返回ETag并支持条件请求与带版本号长期缓存() throws Exception {
        Caller me = newCaller();
        byte[] bytes = "avatar-etag-payload".getBytes(StandardCharsets.UTF_8);
        String key = confirmAvatar(me, "image/webp", bytes);

        String etag = mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .param("v", key)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=31536000, private, immutable"))
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);

        int readsAfterFirst = storage.readCalls.get();
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .param("v", key)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag));
        // 命中条件请求时只比对 key 里的内容摘要，不再读取 OSS 对象。
        assertThat(storage.readCalls.get()).isEqualTo(readsAfterFirst);

        // 只有首尾成对引号才是合法标签；缺尾引号的畸形值不能被折叠成摘要而误回 304。
        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .param("v", key)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag.substring(0, etag.length() - 1)))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/accounts/" + me.accountId() + "/avatar")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=3600, private"));
    }

    private String confirmAvatar(Caller me, String contentType, byte[] bytes) throws Exception {
        String sha = sha256(bytes);
        String ticket = postTicket(me.token(), contentType, bytes.length, sha)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String key = JsonPath.read(ticket, "$.object_key");
        boolean exists = JsonPath.read(ticket, "$.already_exists");
        if (!exists) {
            storage.put(key, contentType, bytes);
        }
        putUploadedAvatar(me.token(), key, sha, contentType, bytes.length).andExpect(status().isOk());
        return key;
    }

    private ResultActions postTicket(String token, String contentType, long size, String sha256) throws Exception {
        return mockMvc.perform(post("/api/accounts/me/avatar/upload-ticket")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"content_type":"%s","size_bytes":%d,"content_sha256":"%s"}
                        """.formatted(contentType, size, sha256)));
    }

    private ResultActions putAvatar(String token, String avatar) throws Exception {
        String value = avatar == null ? "null" : "\"" + avatar + "\"";
        return mockMvc.perform(put("/api/accounts/me/avatar")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"avatar\":" + value + "}"));
    }

    private ResultActions putUploadedAvatar(
            String token, String avatar, String sha256, String contentType, long sizeBytes) throws Exception {
        return mockMvc.perform(put("/api/accounts/me/avatar")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"avatar":"%s","content_sha256":"%s","content_type":"%s","size_bytes":%d}
                        """.formatted(avatar, sha256, contentType, sizeBytes)));
    }

    private String emailOf(long accountId) {
        return jdbc.queryForObject("select email from account_info where account_id = ?", String.class, accountId);
    }

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }
}
