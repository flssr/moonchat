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
 * Account-level fixed one-minute bucket for every source (owner and agent).
 * Redis Lua keeps increment and expiry atomic; state is rebuildable and resets on restart.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AccountRateLimiter {

    private static final String KEY_PREFIX = "mondchat:ratelimit:account:";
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
        if (hits != null && hits > properties.accountPerMinute()) {
            // Log only: V1 has no audit table (docs/truth/product.md).
            log.warn("限流命中：accountId={} 账号级桶 {} 次/分钟", accountId, properties.accountPerMinute());
            throw ApiException.rateLimited();
        }
    }
}
