package im.mondchat.biz.controller.message;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.dto.message.MessageRequests;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.biz.service.message.MessageService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** 消息写 PG、历史只读、已读只前进；提交后由 Dispatch 通知。 */
@RestController
@RequestMapping("/api/conversations")
@RequiredArgsConstructor
public class ConversationController {

    private final MessageService messageService;

    @PostMapping("/{type}/{id}/messages")
    @ResponseStatus(HttpStatus.CREATED)
    public MessageResponses.SendResponse send(
            CurrentAccount me,
            @PathVariable("type") String conversationType,
            @PathVariable("id") long conversationId,
            @Valid @RequestBody MessageRequests.SendRequest request) {
        return messageService.send(me, conversationType, conversationId, request);
    }

    /** 返回完整会话状态。 */
    @PostMapping("/{type}/{id}/read")
    public MessageResponses.ConversationState markRead(
            CurrentAccount me,
            @PathVariable("type") String conversationType,
            @PathVariable("id") long conversationId,
            @RequestBody(required = false) @Valid MessageRequests.ReadRequest request) {
        return messageService.markRead(me, conversationType, conversationId, request);
    }

    @GetMapping("/{type}/{id}/messages")
    public MessageResponses.HistoryResponse history(
            CurrentAccount me,
            @PathVariable("type") String type,
            @PathVariable("id") long id,
            @RequestParam(name = "before_seq", required = false) String beforeSeq,
            @RequestParam(name = "after_seq", required = false) String afterSeq,
            @RequestParam(name = "limit", defaultValue = "50") int limit) {
        return messageService.history(
                me, type, id, seq(beforeSeq, "before_seq", false), seq(afterSeq, "after_seq", true), limit);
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
}
