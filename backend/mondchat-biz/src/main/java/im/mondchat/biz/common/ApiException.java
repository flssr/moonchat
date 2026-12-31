package im.mondchat.biz.common;

import lombok.Getter;
import org.springframework.http.HttpStatus;

/**
 * 契约里的失败响应（docs/truth/backend/README.md）：code 是客户端唯一该分流的东西，
 * message 给人看，validation_failed 额外带 field。
 */
@Getter
public class ApiException extends RuntimeException {

    private final String code;
    private final HttpStatus status;
    private final String field;

    private ApiException(String code, HttpStatus status, String message, String field) {
        super(message);
        this.code = code;
        this.status = status;
        this.field = field;
    }

    public static ApiException validationFailed(String field, String message) {
        return new ApiException("validation_failed", HttpStatus.BAD_REQUEST, message, field);
    }

    public static ApiException unauthenticated() {
        return new ApiException("unauthenticated", HttpStatus.UNAUTHORIZED, "凭据缺失或无效", null);
    }

    /** 注销时密码错误：与凭据失效分开，前端不能因此把当前会话登出。 */
    public static ApiException invalidPassword() {
        return new ApiException("invalid_password", HttpStatus.UNAUTHORIZED, "密码不正确", null);
    }

    public static ApiException forbidden(String message) {
        return new ApiException("forbidden", HttpStatus.FORBIDDEN, message, null);
    }

    public static ApiException accountFrozen() {
        return new ApiException("account_frozen", HttpStatus.FORBIDDEN, "当前账号或对方账号已冻结，暂时无法登录或发送消息", null);
    }

    public static ApiException notFound(String message) {
        return new ApiException("not_found", HttpStatus.NOT_FOUND, message, null);
    }

    /** `dm` 会话的对端不是已成立的好友：好友校验只在写入网关（docs/truth/architecture.md）。 */
    public static ApiException notFriend() {
        return new ApiException("not_friend", HttpStatus.FORBIDDEN, "只有好友之间才能私聊", null);
    }

    /** 双方任一方存在拉黑关系：私聊发送与好友申请都拿这个码，客户端要能跟 `forbidden` 区分。 */
    public static ApiException blocked() {
        return new ApiException("blocked", HttpStatus.FORBIDDEN, "您已拉黑对方/被对方拉黑，暂时无法发送信息或申请", null);
    }

    /** 黑名单已满 100 人：与「已经在黑名单里」同是 409，客户端按 code 区分两种提示。 */
    public static ApiException blocklistFull() {
        return new ApiException("blocklist_full", HttpStatus.CONFLICT, "黑名单最多 100 人", null);
    }

    /** Per-human agent cap; the client disables creation and maps this code to the same hint. */
    public static ApiException agentLimitReached() {
        return new ApiException("agent_limit_reached", HttpStatus.CONFLICT, "每个真人账号最多创建 4 个 agent 账号", null);
    }

    /** 调用者不是该群的有效成员：授权事实现查 `room_member`，不看投影。 */
    public static ApiException notRoomMember() {
        return new ApiException("not_room_member", HttpStatus.FORBIDDEN, "你不是这个群的成员", null);
    }

    /** 群主退群或移除自己：V1 没有转让，也没有解散群。 */
    public static ApiException ownerCannotLeave() {
        return new ApiException("owner_cannot_leave", HttpStatus.CONFLICT, "群主不能退群，V1 也不能转让群", null);
    }

    /** 群有效成员达到 200 人（含群主）：与普通状态冲突分开，客户端按 code 提示。 */
    public static ApiException roomFull() {
        return new ApiException("room_full", HttpStatus.CONFLICT, "群最多 200 人", null);
    }

    public static ApiException agentCannotBeAdmin() {
        return new ApiException("agent_cannot_be_admin", HttpStatus.FORBIDDEN, "agent 不能当管理员", null);
    }

    public static ApiException joinRequestPending() {
        return new ApiException("join_request_pending", HttpStatus.CONFLICT, "已经有人邀请了 TA，正在等待审批", null);
    }

    /** 注销会留下无群主群；V1 没有转让或解散能力，只能拒绝。 */
    public static ApiException ownerCannotDeleteAccount() {
        return new ApiException("owner_cannot_delete_account", HttpStatus.CONFLICT, "群主不能注销账号，V1 也不能转让或解散群", null);
    }

    /** 引用目标不属于当前会话、已被删除或不在当前账号可见范围内。 */
    public static ApiException invalidReply() {
        return new ApiException("invalid_reply", HttpStatus.BAD_REQUEST, "只能引用当前会话里可见的消息", null);
    }

    /** 上传文件超过该用途的上限；客户端按 code 给可读提示，不依赖具体数字。 */
    public static ApiException fileTooLarge(String message) {
        return new ApiException("file_too_large", HttpStatus.BAD_REQUEST, message, null);
    }

    /** 上传文件的内容类型不在该用途的白名单里。 */
    public static ApiException unsupportedImageType(String message) {
        return new ApiException("unsupported_image_type", HttpStatus.BAD_REQUEST, message, null);
    }

    /** 预签名地址已签发，但对象还没上传完成或已被删除；可以重新选图后重试。 */
    public static ApiException uploadNotReady(String message) {
        return new ApiException("upload_not_ready", HttpStatus.CONFLICT, message, null);
    }

    /** 表情包或表情数量到达上限。 */
    public static ApiException limitExceeded(String message) {
        return new ApiException("limit_exceeded", HttpStatus.CONFLICT, message, null);
    }

    /** 上传对象的内容与声明的 SHA-256 不一致：确认入口重算摘要，防伪造去重复用。 */
    public static ApiException contentMismatch(String message) {
        return new ApiException("content_mismatch", HttpStatus.BAD_REQUEST, message, "content_sha256");
    }

    /** 外部依赖（对象存储）不可用或未配置；已提交的业务结果不受影响。 */
    public static ApiException upstreamUnavailable(String message) {
        return new ApiException("upstream_unavailable", HttpStatus.SERVICE_UNAVAILABLE, message, null);
    }

    /** 人机验证服务未配置 AK/SK 或调用阿里云接口失败；不阻塞应用启动。 */
    public static ApiException captchaUnavailable() {
        return new ApiException("captcha_unavailable", HttpStatus.SERVICE_UNAVAILABLE, "人机验证服务暂不可用，请稍后再试", null);
    }

    /** 人机验证未通过或凭证已过期。 */
    public static ApiException captchaFailed() {
        return new ApiException("captcha_failed", HttpStatus.BAD_REQUEST, "人机验证未通过，请重试", null);
    }

    /** 邮件发送失败：原始 SMTP 错误只在服务端记日志，不透传给客户端。 */
    public static ApiException mailSendFailed() {
        return new ApiException("mail_send_failed", HttpStatus.SERVICE_UNAVAILABLE, "验证码邮件发送失败，请稍后重试", null);
    }

    /** 注册邮箱验证码不存在、已过期、已使用或不匹配。 */
    public static ApiException invalidEmailCode() {
        return new ApiException("invalid_email_code", HttpStatus.BAD_REQUEST, "邮箱验证码无效或已过期", null);
    }

    /** 验证码连续输入错误达到上限并已作废，需重新获取。 */
    public static ApiException emailCodeTooManyAttempts() {
        return new ApiException("email_code_too_many_attempts", HttpStatus.BAD_REQUEST, "验证码错误次数过多，已失效，请重新获取", null);
    }

    public static ApiException conflict(String message) {
        return new ApiException("conflict", HttpStatus.CONFLICT, message, null);
    }

    /** Shared 429 across all rate-limit buckets; clients branch on the code. */
    public static ApiException rateLimited() {
        return new ApiException("rate_limited", HttpStatus.TOO_MANY_REQUESTS, "请求太频繁，稍后再试", null);
    }
}
