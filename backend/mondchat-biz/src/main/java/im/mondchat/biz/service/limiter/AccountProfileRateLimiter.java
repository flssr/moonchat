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
 * Authenticated profile lookup bucket, one fixed minute per account.
 * Redis Lua keeps increment and expiry atomic; state is rebuildable and resets on restart.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AccountProfileRateLimiter {

    private static final String KEY_PREFIX = "mondchat:ratelimit:account-profile:";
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
        if (hits != null && hits > properties.accountProfilePerMinute()) {
            log.warn(
                    "Profile lookup rate limit hit: accountId={} limit={}/min",
                    accountId,
                    properties.accountProfilePerMinute());
            throw ApiException.rateLimited();
        }
    }
}
