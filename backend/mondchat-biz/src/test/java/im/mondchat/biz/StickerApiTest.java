package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.notNullValue;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import im.mondchat.biz.common.MediaFormats;
import im.mondchat.biz.service.sticker.StickerService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;

/** 表情包 CRUD、SHA-256 去重、声明一致性、限流、ETag/304 与按引用清理。 */
@Import(MediaTestConfig.class)
class StickerApiTest extends ApiTestSupport {

    @Autowired
    FakeObjectStorage storage;

    @Autowired
    StickerService stickerService;

    @Autowired
    StringRedisTemplate redis;

    @Test
    void 建包上传表情后能读图并在会话里发出且软删保留历史图() throws Exception {
        Caller me = newCaller();
        Caller friend = newCaller();
        makeFriends(me, friend);
        long packId = createPack(me, "日常");

        byte[] bytes = new byte[] {7, 8, 9};
        String sha = sha256(bytes);
        String expectedKey = "stickers/" + packId + "/" + sha + ".gif";
        String ticket = postTicket(me.token(), packId, "image/gif", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key").value(expectedKey))
                .andExpect(jsonPath("$.already_exists").value(false))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/gif", bytes);

        addSticker(me.token(), packId, stickerId, key, sha, "image/gif", bytes.length)
                .andExpect(status().isCreated())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.sticker_id").value(stickerId))
                .andExpect(jsonPath("$.content_type").value("image/gif"));

        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.items[0].pack_id").value(packId))
                .andExpect(jsonPath("$.items[0].stickers[0].sticker_id").value(stickerId));

        // 接收人也需要能读图：只要求登录，不要求是包主；不可变表情带长期缓存与 ETag/304。
        String imgEtag = mockMvc.perform(
                        get("/api/stickers/" + stickerId).header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/gif"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=31536000, private, immutable"))
                .andExpect(content().bytes(bytes))
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);

        int readsAfterFirst = storage.readCalls.get();
        mockMvc.perform(get("/api/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(friend.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, imgEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, imgEtag));
        // 表情 key 内容寻址：命中条件请求就不再读 OSS 对象。
        assertThat(storage.readCalls.get()).isEqualTo(readsAfterFirst);

        String marker = "[sticker:" + stickerId + "]";
        mockMvc.perform(post("/api/conversations/dm/" + friend.accountId() + "/messages")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"text":"%s","client_message_id":"sticker-send-1"}
                                """.formatted(marker)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.text").value(marker));

        mockMvc.perform(get("/api/conversations/dm/" + me.accountId() + "/messages")
                        .header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.messages[0].text").value(marker));

        // 删表情只从面板消失，软删记录仍引用对象，历史消息里的图仍能打开。
        mockMvc.perform(delete("/api/sticker-packs/" + packId + "/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent())
                .andExpect(header().exists(HttpHeaders.ETAG));
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].stickers").isEmpty());
        mockMvc.perform(get("/api/stickers/" + stickerId).header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                .andExpect(status().isOk())
                .andExpect(content().bytes(bytes));

        mockMvc.perform(delete("/api/sticker-packs/" + packId).header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent())
                .andExpect(header().exists(HttpHeaders.ETAG));
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].pack_id").value(0));
    }

    @Test
    void 新账号自带内置表情包且可发可读但不能改() throws Exception {
        Caller me = newCaller();
        Caller friend = newCaller();
        makeFriends(me, friend);

        String body = mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].pack_id").value(0))
                .andExpect(jsonPath("$.items[0].name").value("Jadekaninchen"))
                .andExpect(jsonPath("$.items[0].stickers.length()").value(16))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        List<String> ids = JsonPath.read(body, "$.items[0].stickers[*].sticker_id");
        assertThat(ids).doesNotHaveDuplicates().allMatch(id -> id.matches(MediaFormats.UUID_REGEX));
        // Ids live in message history, so a changed derivation must fail here.
        assertThat(ids.get(0)).isEqualTo("b1b41d59-cf3c-3c11-b6bc-6395a80ff0c0");

        int readsBefore = storage.readCalls.get();
        for (String id : ids) {
            byte[] image = mockMvc.perform(
                            get("/api/stickers/" + id).header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                    .andExpect(status().isOk())
                    .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/webp"))
                    .andReturn()
                    .getResponse()
                    .getContentAsByteArray();
            assertThat(new String(image, 8, 4, StandardCharsets.US_ASCII)).isEqualTo("WEBP");
            assertThat(image.length).isLessThanOrEqualTo(1024 * 1024);
        }
        assertThat(storage.readCalls.get()).isEqualTo(readsBefore);

        String etag = mockMvc.perform(
                        get("/api/stickers/" + ids.get(0)).header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);
        mockMvc.perform(get("/api/stickers/" + ids.get(0))
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified());

        mockMvc.perform(delete("/api/sticker-packs/0").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound());
        mockMvc.perform(delete("/api/sticker-packs/0/stickers/" + ids.get(0))
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound());

        // Own packs come first, the built-in one stays last.
        long packId = createPack(me, "日常");
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(jsonPath("$.items.length()").value(2))
                .andExpect(jsonPath("$.items[0].pack_id").value(packId))
                .andExpect(jsonPath("$.items[1].pack_id").value(0));
    }

    @Test
    void 包主能重命名表情包且推进版本() throws Exception {
        Caller me = newCaller();
        long packId = createPack(me, "日常");
        String before = mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);

        String after = mockMvc.perform(patch("/api/sticker-packs/" + packId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"新名字"}
                                """))
                .andExpect(status().isNoContent())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);

        assertThat(after).isNotEqualTo(before);
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].name").value("新名字"));

        Caller other = newCaller();
        mockMvc.perform(patch("/api/sticker-packs/" + packId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(other.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"抢改"}
                                """))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("not_found"));
    }

    @Test
    void 确认时重算摘要并拒绝与key不符的表情对象() throws Exception {
        Caller me = newCaller();
        long packId = createPack(me, "校验");
        byte[] declared = new byte[] {1, 2, 3, 4};
        byte[] tampered = new byte[] {4, 3, 2, 1};
        String sha = sha256(declared);
        String ticket = postTicket(me.token(), packId, "image/webp", tampered.length, sha)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/webp", tampered);

        addSticker(me.token(), packId, stickerId, key, sha, "image/webp", tampered.length)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("content_mismatch"))
                .andExpect(jsonPath("$.field").value("content_sha256"));
        assertThat(storage.objects).doesNotContainKey(key);
    }

    @Test
    void 同包同图两次上传HEAD命中复用且删除严格按引用计数() throws Exception {
        Caller me = newCaller();
        long packId = createPack(me, "去重");
        byte[] bytes = "duplicate-sticker-payload".getBytes(StandardCharsets.UTF_8);
        String sha = sha256(bytes);

        int presignsBefore = storage.presignCalls.get();
        String firstTicket = postTicket(me.token(), packId, "image/webp", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.already_exists").value(false))
                .andExpect(jsonPath("$.upload_url", notNullValue()))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String firstId = JsonPath.read(firstTicket, "$.sticker_id");
        String key = JsonPath.read(firstTicket, "$.object_key");
        storage.put(key, "image/webp", bytes);
        addSticker(me.token(), packId, firstId, key, sha, "image/webp", bytes.length)
                .andExpect(status().isCreated());
        assertThat(storage.presignCalls.get()).isEqualTo(presignsBefore + 1);

        // 第二次同图上传：HEAD 命中直接复用，不签 PUT URL，也不产生第二份对象。
        String secondTicket = postTicket(me.token(), packId, "image/webp", bytes.length, sha)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key").value(key))
                .andExpect(jsonPath("$.already_exists").value(true))
                .andExpect(jsonPath("$.upload_url").value(nullValue()))
                .andExpect(jsonPath("$.expires_at").value(nullValue()))
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String secondId = JsonPath.read(secondTicket, "$.sticker_id");
        assertThat(secondId).isNotEqualTo(firstId);
        assertThat(storage.presignCalls.get()).isEqualTo(presignsBefore + 1);

        addSticker(me.token(), packId, secondId, key, sha, "image/webp", bytes.length)
                .andExpect(status().isCreated());

        long packObjects = storage.objects.keySet().stream()
                .filter(k -> k.startsWith("stickers/" + packId + "/"))
                .count();
        assertThat(packObjects).isEqualTo(1);

        // 软删第一条：仍被两条记录（一条软删、一条有效）引用，对象不删。
        mockMvc.perform(delete("/api/sticker-packs/" + packId + "/stickers/" + firstId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent());
        assertThat(stickerService.deleteObjectIfUnreferenced(key)).isFalse();
        assertThat(storage.objects).containsKey(key);

        // 硬删一条后仍剩一条引用：对象不删。
        jdbc.update("delete from sticker where sticker_id = ?", firstId);
        assertThat(stickerService.deleteObjectIfUnreferenced(key)).isFalse();
        assertThat(storage.objects).containsKey(key);

        // 全部引用清空后才真正删除对象。
        jdbc.update("delete from sticker where sticker_id = ?", secondId);
        assertThat(stickerService.deleteObjectIfUnreferenced(key)).isTrue();
        assertThat(storage.objects).doesNotContainKey(key);
        assertThat(storage.deleted).contains(key);
    }

    @Test
    void 表情列表支持ETag与IfNoneMatch且增删推进版本() throws Exception {
        Caller me = newCaller();

        MvcResult emptyRes = mockMvc.perform(
                        get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String etag0 = emptyRes.getResponse().getHeader(HttpHeaders.ETAG);

        // 版本没变：返回 304 Not Modified 且无响应体
        mockMvc.perform(get("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag0))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag0))
                .andExpect(content().string(""));

        // 建包返回新 ETag
        MvcResult createRes = mockMvc.perform(post("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"版本测试\"}"))
                .andExpect(status().isCreated())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String etag1 = createRes.getResponse().getHeader(HttpHeaders.ETAG);
        long packId = ((Number)
                        JsonPath.read(createRes.getResponse().getContentAsString(StandardCharsets.UTF_8), "$.pack_id"))
                .longValue();
        assertThat(etag1).isNotEqualTo(etag0);

        // 带旧 ETag 拉取回 200；带新 ETag 拉取回 304
        mockMvc.perform(get("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag0))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ETAG, etag1))
                .andExpect(jsonPath("$.items[0].pack_id").value(packId));
        mockMvc.perform(get("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag1))
                .andExpect(status().isNotModified());

        // 加表情推进 ETag
        byte[] bytes = new byte[] {4, 5, 6};
        String sha = sha256(bytes);
        String ticket = postTicket(me.token(), packId, "image/png", bytes.length, sha)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/png", bytes);
        String etag2 = addSticker(me.token(), packId, stickerId, key, sha, "image/png", bytes.length)
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);
        assertThat(etag2).isNotEqualTo(etag1);

        mockMvc.perform(get("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .header(HttpHeaders.IF_NONE_MATCH, etag2))
                .andExpect(status().isNotModified());

        // 删表情推进 ETag
        String etag3 = mockMvc.perform(delete("/api/sticker-packs/" + packId + "/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent())
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);
        assertThat(etag3).isNotEqualTo(etag2);

        // 删包推进 ETag
        String etag4 = mockMvc.perform(
                        delete("/api/sticker-packs/" + packId).header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent())
                .andReturn()
                .getResponse()
                .getHeader(HttpHeaders.ETAG);
        assertThat(etag4).isNotEqualTo(etag3);
    }

    @Test
    void 表情类型大小归属与声明不一致都在入口拒绝() throws Exception {
        Caller me = newCaller();
        Caller other = newCaller();
        long packId = createPack(me, "规则");
        String sha = "b".repeat(64);
        String otherSha = "c".repeat(64);

        postTicket(me.token(), packId, "image/bmp", 1024, sha)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));
        postTicket(me.token(), packId, "image/gif", 1024L * 1024 + 1, sha)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("file_too_large"));

        addSticker(
                        me.token(),
                        packId,
                        "11111111-2222-3333-4444-555555555555",
                        "stickers/" + packId + "/" + sha + ".gif",
                        sha,
                        "image/gif",
                        10)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("upload_not_ready"));

        addSticker(
                        me.token(),
                        packId,
                        "11111111-2222-3333-4444-555555555555",
                        "stickers/" + (packId + 1) + "/" + sha + ".gif",
                        sha,
                        "image/gif",
                        10)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("object_key"));

        // key 中的 sha 与声明 content_sha256 不一致
        addSticker(
                        me.token(),
                        packId,
                        "11111111-2222-3333-4444-555555555555",
                        "stickers/" + packId + "/" + sha + ".gif",
                        otherSha,
                        "image/gif",
                        10)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("object_key"));

        // 声明类型与 key 扩展名不一致
        addSticker(
                        me.token(),
                        packId,
                        "11111111-2222-3333-4444-555555555555",
                        "stickers/" + packId + "/" + sha + ".gif",
                        sha,
                        "image/png",
                        10)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));

        // 新账号验证 HEAD 大小与声明不一致被拒（用新账号避免受限流干扰）
        Caller third = newCaller();
        long thirdPack = createPack(third, "尺寸");
        String badSizeKey = "stickers/" + thirdPack + "/" + sha + ".webp";
        storage.put(badSizeKey, "image/webp", new byte[] {1, 2, 3, 4});
        addSticker(third.token(), thirdPack, "11111111-2222-3333-4444-555555555556", badSizeKey, sha, "image/webp", 99)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("size_bytes"));
        assertThat(storage.objects).doesNotContainKey(badSizeKey);

        mockMvc.perform(delete("/api/sticker-packs/" + packId).header(HttpHeaders.AUTHORIZATION, bearer(other.token())))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/stickers/11111111-2222-3333-4444-555555555555")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound());
    }

    @Test
    void 表情上传与确认共享限流桶正常连发不被卡超限返回429() throws Exception {
        Caller me = newCaller();
        long packId = createPack(me, "限流");
        // 每次完整上传消耗 2 次（upload-ticket + addSticker），上限 6 可连续完成 3 次完整上传不被卡。
        for (int i = 0; i < TestStack.MEDIA_UPLOAD_RATE_PER_MINUTE / 2; i++) {
            byte[] bytes = ("sticker-" + i).getBytes(StandardCharsets.UTF_8);
            String sha = sha256(bytes);
            String ticket = postTicket(me.token(), packId, "image/webp", bytes.length, sha)
                    .andExpect(status().isOk())
                    .andReturn()
                    .getResponse()
                    .getContentAsString(StandardCharsets.UTF_8);
            String stickerId = JsonPath.read(ticket, "$.sticker_id");
            String key = JsonPath.read(ticket, "$.object_key");
            storage.put(key, "image/webp", bytes);
            addSticker(me.token(), packId, stickerId, key, sha, "image/webp", bytes.length)
                    .andExpect(status().isCreated());
        }
        assertThat(redis.getExpire("mondchat:ratelimit:media-upload:" + me.accountId()))
                .isPositive();

        String overflowSha = sha256("overflow".getBytes(StandardCharsets.UTF_8));
        postTicket(me.token(), packId, "image/webp", 8, overflowSha)
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("rate_limited"));
    }

    @Test
    void 空名字与重复确认都被拒绝() throws Exception {
        Caller me = newCaller();
        mockMvc.perform(post("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"));

        long packId = createPack(me, "重复");
        byte[] bytes = new byte[] {1, 2, 3};
        String sha = sha256(bytes);
        String ticket = postTicket(me.token(), packId, "image/png", bytes.length, sha)
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/png", bytes);
        addSticker(me.token(), packId, stickerId, key, sha, "image/png", bytes.length)
                .andExpect(status().isCreated());
        addSticker(me.token(), packId, stickerId, key, sha, "image/png", bytes.length)
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("conflict"));
    }

    private long createPack(Caller me, String name) throws Exception {
        String body = mockMvc.perform(post("/api/sticker-packs")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token()))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"name":"%s"}
                                """.formatted(name)))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.pack_id")).longValue();
    }

    private ResultActions postTicket(String token, long packId, String contentType, long size, String sha256)
            throws Exception {
        return mockMvc.perform(post("/api/sticker-packs/" + packId + "/stickers/upload-ticket")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"content_type":"%s","size_bytes":%d,"content_sha256":"%s"}
                        """.formatted(contentType, size, sha256)));
    }

    private ResultActions addSticker(
            String token,
            long packId,
            String stickerId,
            String objectKey,
            String sha256,
            String contentType,
            long sizeBytes)
            throws Exception {
        return mockMvc.perform(post("/api/sticker-packs/" + packId + "/stickers")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"sticker_id":"%s","object_key":"%s","content_sha256":"%s","content_type":"%s","size_bytes":%d}
                        """.formatted(stickerId, objectKey, sha256, contentType, sizeBytes)));
    }

    private static String sha256(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }
}
