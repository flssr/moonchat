package im.mondchat.biz.service.account;

/**
 * 注册邮箱验证码存储与校验（Redis + TTL）：6 位数字、5 分钟有效、一次性消费、错误 5 次作废。
 */
public interface EmailVerificationCodeService {

    /** 生成并写入 6 位数字验证码（覆盖旧码并重置错误次数）。 */
    String issueRegisterCode(String normalizedEmail);

    /** 校验并一次性消费验证码；不存在/过期/不匹配抛 `invalid_email_code`，累计错满上限作废并抛 `email_code_too_many_attempts`。 */
    void verifyAndConsumeRegisterCode(String normalizedEmail, String code);

    /** 发信失败时清理尚未送达的验证码。 */
    void revokeRegisterCode(String normalizedEmail);

    int ttlSeconds();
}
