package im.mondchat.biz.dto.account;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;

/**
 * #1 #2 #3 #4 #5 #6 #7 #20 的响应体。这里是一张白名单：只放契约里写过的字段，
 * 实体（`email` / `credential_hash` / `status` / 时间列）一律不出现在响应里。
 *
 * <p>`avatar` 是平台默认头像的 key（真人 6 张、agent 3 张）或本人上传的对象 key（`avatars/...`），
 * null 表示客户端按账号 id 生成首字头像；它是可空列，所以跟其它字段一样直接出现，不靠 `@JsonInclude` 省略。
 */
public final class AccountResponses {

    private AccountResponses() {}

    public record AccountSummary(long accountId, String type, String displayName, String avatar) {}

    /** 阿里云验证码 2.0 客户端公开参数（绝不下发 ekey 或 AK/SK）。 */
    public record CaptchaConfigResponse(String prefix, String sceneId, String region) {}

    /** 发送注册邮箱验证码成功响应：返回验证码有效期与重发冷却秒数。 */
    public record EmailCodeResponse(int ttlSeconds, int cooldownSeconds) {}

    public record RegisterResponse(long accountId, String displayName, String type) {}

    /** #2 与 #20 的形状一致：token + 过期时间 + 账号回显。 */
    public record TokenResponse(String token, Instant expiresAt, AccountSummary account) {}

    /** `dispatch.credential` 是 `/im` 首帧 Authenticate 使用的 JWT；账号密钥形态没有登录 token。 */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record SessionResponse(
            long accountId,
            String displayName,
            String type,
            String avatar,
            String loginToken,
            Instant loginExpiresAt,
            Dispatch dispatch,
            Instant expiresAt) {

        public record Dispatch(String gatewayUrl, String credential) {}
    }

    public record MineResponse(List<AccountSummary> items) {}

    /** #5：`account_key` 是明文密钥，只在这个响应里出现一次（库里只有它的确定性哈希）。 */
    public record AgentAccountResponse(long accountId, String displayName, String accountKey) {}

    /** #6 与 #24 同形：本人完整资料，编辑页回填与保存回显用它。 */
    public record AccountProfileResponse(
            long accountId, String displayName, String gender, LocalDate birthday, String avatar, Instant updatedAt) {}

    /** #7 资料页：只有名字、账号 id、头像与是否已是好友；非好友也看得到，但里面没有「发消息」。 */
    public record ProfileResponse(long accountId, String displayName, String avatar, boolean isFriend) {}

    /** 改头像的响应：整枚替换后回显，null 就是清回生成的首字头像。 */
    public record AvatarResponse(String avatar) {}

    /**
     * 头像上传凭证：`already_exists` 为 true 时表示同内容对象已存在，`upload_url` 与 `expires_at` 为 null，
     * 客户端直接跳到 `PUT /api/accounts/me/avatar` 确认即可。
     */
    public record AvatarUploadTicket(String uploadUrl, String objectKey, Instant expiresAt, boolean alreadyExists) {}
}
