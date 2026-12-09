package im.mondchat.biz.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.limit.*`：Biz REST 路径的限流桶速率。
 * 两个消息桶只作用于 `agent` 来源；注销桶与媒体上传桶按账号计数，与来源无关。
 */
@ConfigurationProperties("mondchat.limit")
public record LimitProperties(int accountPerMinute, int conversationPerMinute,
        int accountDeletionPerMinute, int mediaUploadPerMinute) {
}
