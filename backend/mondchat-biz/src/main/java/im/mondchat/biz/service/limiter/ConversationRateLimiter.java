package im.mondchat.biz.service.limiter;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.LimitProperties;
import java.time.Duration;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Second, smaller per-conversation fixed one-minute bucket for every source (owner and agent).
 * Keys are scoped by account and conversation; state is rebuildable and resets on restart.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ConversationRateLimiter {

    private static final String KEY_PREFIX = "mondchat:ratelimit:conversation:";
    private static final Duration WINDOW = Duration.ofMinutes(1);

    private final StringRedisTemplate redis;
    private final LimitProperties properties;

    public void check(long accountId, String conversationType, long conversationId) {
        String key = KEY_PREFIX + accountId + ":" + conversationType + ":" + conversationId;
        Long hits = redis.opsForValue().increment(key);
        if (hits != null && hits == 1L) {
            redis.expire(key, WINDOW);
        }
        if (hits != null && hits > properties.conversationPerMinute()) {
            // 命中只打日志：V1 不建审计表（docs/truth/product.md）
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
