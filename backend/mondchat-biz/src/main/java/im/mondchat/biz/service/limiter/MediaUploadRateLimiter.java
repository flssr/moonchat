package im.mondchat.biz.service.limiter;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.LimitProperties;
import java.time.Duration;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

/**
 * 媒体上传限流桶：作用于头像/表情上传凭证签发与表情确认落库，按账号一分钟固定窗口计数。
 * 使用 Redis Lua 原子自增与过期（与 `AccountDeletionRateLimiter` 一致），重启归零。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class MediaUploadRateLimiter {

    static final String KEY_PREFIX = "mondchat:ratelimit:media-upload:";
    private static final Duration WINDOW = Duration.ofMinutes(1);
    private static final DefaultRedisScript<Long> INCR_WITH_EXPIRE = new DefaultRedisScript<>(
            "local hits = redis.call('incr', KEYS[1]); "
                    + "if hits == 1 then redis.call('expire', KEYS[1], ARGV[1]); end; "
                    + "return hits",
            Long.class);

    private final StringRedisTemplate redis;
    private final LimitProperties properties;

    public void check(long accountId) {
        String key = KEY_PREFIX + accountId;
        Long hits = redis.execute(INCR_WITH_EXPIRE, List.of(key), String.valueOf(WINDOW.getSeconds()));
        if (hits != null && hits > properties.mediaUploadPerMinute()) {
            log.warn("媒体上传限流命中：accountId={} {} 次/分钟", accountId, properties.mediaUploadPerMinute());
            throw ApiException.rateLimited();
        }
    }
}
