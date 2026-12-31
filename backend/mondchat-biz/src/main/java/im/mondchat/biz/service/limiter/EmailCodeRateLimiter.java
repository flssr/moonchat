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
 * 注册邮箱验证码限流桶：沿用 `AccountRateLimiter` / `MediaUploadRateLimiter` 的 Redis 原子自增与过期风格。
 *
 * <ul>
 *   <li>同 IP 每小时上限（默认 300，可配）：在调用阿里云人机验证前计数，防刷校验配额；</li>
 *   <li>同邮箱 60 秒冷却与每小时上限（默认 5，可配）：调用人机验证前先只读预检，校验通过后再原子扣减。</li>
 * </ul>
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class EmailCodeRateLimiter {

    static final String IP_KEY_PREFIX = "mondchat:ratelimit:email-code:ip:";
    static final String EMAIL_COOLDOWN_KEY_PREFIX = "mondchat:ratelimit:email-code:cooldown:";
    static final String EMAIL_HOURLY_KEY_PREFIX = "mondchat:ratelimit:email-code:email:";
    private static final Duration HOUR_WINDOW = Duration.ofHours(1);

    private static final DefaultRedisScript<Long> INCR_WITH_EXPIRE = new DefaultRedisScript<>(
            "local hits = redis.call('incr', KEYS[1]); "
                    + "if hits == 1 then redis.call('expire', KEYS[1], ARGV[1]); end; "
                    + "return hits",
            Long.class);

    /** 原子校验冷却 + 小时上限并占位：-1 冷却中，-2 超小时上限，1 成功。 */
    private static final DefaultRedisScript<Long> ACQUIRE_EMAIL_SLOT = new DefaultRedisScript<>(
            "if redis.call('exists', KEYS[1]) == 1 then return -1; end; "
                    + "local hourly = tonumber(redis.call('get', KEYS[2]) or '0'); "
                    + "if hourly >= tonumber(ARGV[2]) then return -2; end; "
                    + "redis.call('set', KEYS[1], '1', 'EX', tonumber(ARGV[1])); "
                    + "local next = redis.call('incr', KEYS[2]); "
                    + "if next == 1 then redis.call('expire', KEYS[2], tonumber(ARGV[3])); end; "
                    + "return 1",
            Long.class);

    private final StringRedisTemplate redis;
    private final LimitProperties properties;

    public void checkIp(String clientIp) {
        String key = IP_KEY_PREFIX + clientIp;
        Long hits = redis.execute(INCR_WITH_EXPIRE, List.of(key), String.valueOf(HOUR_WINDOW.getSeconds()));
        if (hits != null && hits > properties.emailCodePerHourPerIp()) {
            log.warn("注册验证码 IP 限流命中：ip={} {} 次/小时", clientIp, properties.emailCodePerHourPerIp());
            throw ApiException.rateLimited();
        }
    }

    /** 人机验证前的只读预检：避免已处于冷却或超限的邮箱白耗阿里云验证调用。 */
    public void ensureEmailNotLimited(String normalizedEmail) {
        if (Boolean.TRUE.equals(redis.hasKey(EMAIL_COOLDOWN_KEY_PREFIX + normalizedEmail))) {
            log.warn("注册验证码邮箱冷却命中：email={} {} 秒", normalizedEmail, properties.emailCodeCooldownSeconds());
            throw ApiException.rateLimited();
        }
        String raw = redis.opsForValue().get(EMAIL_HOURLY_KEY_PREFIX + normalizedEmail);
        if (raw != null && Long.parseLong(raw) >= properties.emailCodePerHourPerEmail()) {
            log.warn("注册验证码邮箱小时限流命中：email={} {} 次/小时", normalizedEmail, properties.emailCodePerHourPerEmail());
            throw ApiException.rateLimited();
        }
    }

    /** 人机验证通过后原子占下 60 秒冷却与 1 小时额度。 */
    public void acquireEmailSlot(String normalizedEmail) {
        Long result = redis.execute(
                ACQUIRE_EMAIL_SLOT,
                List.of(EMAIL_COOLDOWN_KEY_PREFIX + normalizedEmail, EMAIL_HOURLY_KEY_PREFIX + normalizedEmail),
                String.valueOf(properties.emailCodeCooldownSeconds()),
                String.valueOf(properties.emailCodePerHourPerEmail()),
                String.valueOf(HOUR_WINDOW.getSeconds()));
        if (result == null || result < 0) {
            log.warn("注册验证码邮箱限流命中：email={} code={}", normalizedEmail, result);
            throw ApiException.rateLimited();
        }
    }

    /** 发信异常时释放 60 秒冷却，让用户可立即重试，保留小时计数以防故障风暴。 */
    public void releaseCooldown(String normalizedEmail) {
        redis.delete(EMAIL_COOLDOWN_KEY_PREFIX + normalizedEmail);
    }

    public int cooldownSeconds() {
        return properties.emailCodeCooldownSeconds();
    }
}
