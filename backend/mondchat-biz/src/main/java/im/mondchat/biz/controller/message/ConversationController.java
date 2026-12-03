package im.mondchat.biz.controller.message;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MessageProperties;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.service.message.MessageService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 消息写 PG、历史只读、已读只前进；提交后由 Dispatch 通知。 */
@RestController
@RequestMapping("/api/conversations")
@RequiredArgsConstructor
public class ConversationController {

    private static final Map<String, String> DEVICE_TYPES = Map.of(
            "desktop", "DESKTOP", "browser", "BROWSER", "ios", "IOS",
            "android", "ANDROID", "others", "OTHERS");
    private static final String DEFAULT_DEVICE_TYPE = "DESKTOP";

    private final MessageService messageService;
    private final MessageProperties messageProperties;

    @PostMapping("/{type}/{id}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    public MessageResponses.SendResponse send(CurrentAccount me,
            @PathVariable("type") String conversationType,
            @PathVariable("id") long conversationId,
            @RequestHeader(name = "X-Device-Type", required = false) String deviceType,
            @Valid @RequestBody MessageRequests.SendRequest request,
            HttpServletRequest httpRequest) {
        return messageService.send(me, conversationType, conversationId, request, deviceType(deviceType),
                clientIp(httpRequest));
    }

    /** 新调用回完整状态；无 body 的 legacy 调用在 legacy 模式仍回 204。 */
    @PostMapping("/{type}/{id}/read")
    public ResponseEntity<MessageResponses.ConversationState> markRead(CurrentAccount me,
            @PathVariable("type") String conversationType,
            @PathVariable("id") long conversationId,
            @RequestBody(required = false) @Valid MessageRequests.ReadRequest request) {
        MessageResponses.ConversationState state = messageService.markRead(me, conversationType, conversationId,
                request);
        return messageProperties.pgEnabled()
                ? ResponseEntity.ok(state) : ResponseEntity.noContent().build();
    }

    @GetMapping("/{type}/{id}/messages")
    public MessageResponses.HistoryResponse history(CurrentAccount me,
            @PathVariable("type") String type,
            @PathVariable("id") long id,
            @RequestParam(name = "before_seq", required = false) String beforeSeq,
            @RequestParam(name = "after_seq", required = false) String afterSeq,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return messageService.history(me, type, id, seq(beforeSeq, "before_seq", false),
                seq(afterSeq, "after_seq", true), limit);
    }

    @GetMapping("/unread-snapshot")
    public MessageResponses.UnreadSnapshotResponse unreadSnapshot(CurrentAccount me) {
        return new MessageResponses.UnreadSnapshotResponse(messageService.unreadSnapshot(me));
    }

    private static Long seq(String value, String field, boolean allowZero) {
        if (value == null) {
            return null;
        }
        try {
            long parsed = Long.parseLong(value);
            if (parsed < (allowZero ? 0 : 1)) {
                throw new NumberFormatException();
            }
            return parsed;
        } catch (NumberFormatException e) {
            throw ApiException.validationFailed(field, field + " 必须是合法序号");
        }
    }

    private static String deviceType(String declared) {
        if (declared == null || declared.isBlank()) {
            return DEFAULT_DEVICE_TYPE;
        }
        String mapped = DEVICE_TYPES.get(declared.trim().toLowerCase());
        if (mapped == null) {
            throw ApiException.validationFailed("X-Device-Type", "X-Device-Type 只能是 " + DEVICE_TYPES.keySet());
        }
        return mapped;
    }

    private static String clientIp(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }
}
