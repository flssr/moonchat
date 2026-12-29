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
 * Second, smaller per-conversation fixed one-minute bucket for every source (owner and agent).
 * Keys are scoped by account and conversation; Redis Lua keeps increment and expiry atomic.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ConversationRateLimiter {

    private static final String KEY_PREFIX = "mondchat:ratelimit:conversation:";
    private static final Duration WINDOW = Duration.ofMinutes(1);
    private static final DefaultRedisScript<Long> INCR_WITH_EXPIRE = new DefaultRedisScript<>(
            "local hits = redis.call('incr', KEYS[1]); "
                    + "if hits == 1 then redis.call('expire', KEYS[1], ARGV[1]); end; "
                    + "return hits",
            Long.class);

    private final StringRedisTemplate redis;
    private final LimitProperties properties;

    public void check(long accountId, String conversationType, long conversationId) {
        String key = KEY_PREFIX + accountId + ":" + conversationType + ":" + conversationId;
        Long hits = redis.execute(INCR_WITH_EXPIRE, List.of(key), String.valueOf(WINDOW.getSeconds()));
        if (hits != null && hits > properties.conversationPerMinute()) {
            // Log only: V1 has no audit table (docs/truth/product.md).
            log.warn(
                    "限流命中：accountId={} 会话级桶 {}:{} {} 次/分钟",
                    accountId,
                    conversationType,
                    conversationId,
                    properties.conversationPerMinute());
            throw ApiException.rateLimited();
        }
    }
}
