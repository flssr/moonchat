package im.mondchat.biz.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.limit.*`: fixed-window rate limits for Biz REST paths.
 * Account and conversation buckets cover every source; other buckets count per account, email, or IP.
 */
@ConfigurationProperties("mondchat.limit")
public record LimitProperties(
        int accountPerMinute,
        int conversationPerMinute,
        int accountDeletionPerMinute,
        int mediaUploadPerMinute,
        int accountProfilePerMinute,
        int emailCodeCooldownSeconds,
        int emailCodePerHourPerEmail,
        int emailCodePerHourPerIp) {}
