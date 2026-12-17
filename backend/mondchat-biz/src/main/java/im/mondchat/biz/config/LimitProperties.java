package im.mondchat.biz.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.limit.*`：Biz REST 路径的限流桶速率。
 * 两个消息桶只作用于 `agent` 来源；注销桶与媒体上传桶按账号计数；注册验证码桶按邮箱与 IP 计数。
 */
@ConfigurationProperties("mondchat.limit")
public record LimitProperties(
        int accountPerMinute,
        int conversationPerMinute,
        int accountDeletionPerMinute,
        int mediaUploadPerMinute,
        int emailCodeCooldownSeconds,
        int emailCodePerHourPerEmail,
        int emailCodePerHourPerIp) {}
