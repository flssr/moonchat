package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.matchesPattern;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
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

/** 表情包 CRUD、上传确认、图片读取与软删；发送用现有消息接口的 `[sticker:uuid]` 标记。 */
@Import(MediaTestConfig.class)
class StickerApiTest extends ApiTestSupport {

    @Autowired
    FakeObjectStorage storage;

    @Test
    void 建包上传表情后能读图并在会话里发出() throws Exception {
        Caller me = newCaller();
        Caller friend = newCaller();
        makeFriends(me, friend);
        long packId = createPack(me, "日常");

        String ticket = postTicket(me.token(), packId, "image/gif", 1024)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.object_key",
                        matchesPattern("stickers/" + packId + "/[0-9a-f-]{36}\\.gif")))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        byte[] bytes = new byte[] {7, 8, 9};
        storage.put(key, "image/gif", bytes);

        addSticker(me.token(), packId, stickerId, key)
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.sticker_id").value(stickerId))
                .andExpect(jsonPath("$.content_type").value("image/gif"));

        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].pack_id").value(packId))
                .andExpect(jsonPath("$.items[0].stickers[0].sticker_id").value(stickerId));

        // 接收人也需要能读图：只要求登录，不要求是包主。
        mockMvc.perform(get("/api/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CONTENT_TYPE, "image/gif"))
                .andExpect(content().bytes(bytes));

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

        // 删表情只从面板消失，历史消息里的图仍能打开。
        mockMvc.perform(delete("/api/sticker-packs/" + packId + "/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].stickers").isEmpty());
        mockMvc.perform(get("/api/stickers/" + stickerId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(friend.token())))
                .andExpect(status().isOk())
                .andExpect(content().bytes(bytes));

        mockMvc.perform(delete("/api/sticker-packs/" + packId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/api/sticker-packs").header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items").isEmpty());
    }

    @Test
    void 表情类型大小与key归属在入口拒绝() throws Exception {
        Caller me = newCaller();
        Caller other = newCaller();
        long packId = createPack(me, "规则");

        postTicket(me.token(), packId, "image/bmp", 1024)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("unsupported_image_type"));
        postTicket(me.token(), packId, "image/gif", 1024L * 1024 + 1)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("file_too_large"));

        addSticker(me.token(), packId, "11111111-2222-3333-4444-555555555555",
                "stickers/" + packId + "/11111111-2222-3333-4444-555555555555.gif")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("upload_not_ready"));

        addSticker(me.token(), packId, "11111111-2222-3333-4444-555555555555",
                "stickers/" + (packId + 1) + "/11111111-2222-3333-4444-555555555555.gif")
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("validation_failed"))
                .andExpect(jsonPath("$.field").value("object_key"));

        mockMvc.perform(delete("/api/sticker-packs/" + packId)
                        .header(HttpHeaders.AUTHORIZATION, bearer(other.token())))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/stickers/11111111-2222-3333-4444-555555555555")
                        .header(HttpHeaders.AUTHORIZATION, bearer(me.token())))
                .andExpect(status().isNotFound());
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
        String ticket = postTicket(me.token(), packId, "image/png", 3)
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String stickerId = JsonPath.read(ticket, "$.sticker_id");
        String key = JsonPath.read(ticket, "$.object_key");
        storage.put(key, "image/png", new byte[] {1, 2, 3});
        addSticker(me.token(), packId, stickerId, key).andExpect(status().isCreated());
        addSticker(me.token(), packId, stickerId, key)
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
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        return ((Number) JsonPath.read(body, "$.pack_id")).longValue();
    }

    private ResultActions postTicket(String token, long packId, String contentType, long size)
            throws Exception {
        return mockMvc.perform(post("/api/sticker-packs/" + packId + "/stickers/upload-ticket")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"content_type":"%s","size_bytes":%d}
                        """.formatted(contentType, size)));
    }

    private ResultActions addSticker(String token, long packId, String stickerId, String objectKey)
            throws Exception {
        return mockMvc.perform(post("/api/sticker-packs/" + packId + "/stickers")
                .header(HttpHeaders.AUTHORIZATION, bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"sticker_id":"%s","object_key":"%s"}
                        """.formatted(stickerId, objectKey)));
    }
}
