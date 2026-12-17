package im.mondchat.biz.service.account.impl;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.MailProperties;
import im.mondchat.biz.service.account.EmailVerificationCodeService;
import java.security.SecureRandom;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

/**
 * 基于 Redis 的注册邮箱验证码实现。
 *
 * <p>键格式 `mondchat:verify:email:register:{email}`，值格式 `{6位码}:{已错次数}`，
 * 写入即带 TTL；校验与消费在单次 Lua 脚本里原子完成，错误递增时保留剩余 TTL。
 */
@Service
@RequiredArgsConstructor
public class EmailVerificationCodeServiceImpl implements EmailVerificationCodeService {

    public static final String REGISTER_KEY_PREFIX = "mondchat:verify:email:register:";

    private static final SecureRandom RANDOM = new SecureRandom();

    /**
     * 原子校验：
     * 0 = 不存在或已过期；
     * 1 = 匹配并已一次性删除；
     * 2 = 不匹配且达到错误次数上限，已作废删除；
     * 3 = 不匹配但未达上限，已递增错误次数并保持剩余 TTL。
     */
    private static final DefaultRedisScript<Long> VERIFY_AND_CONSUME = new DefaultRedisScript<>(
            "local val = redis.call('GET', KEYS[1]); "
                    + "if not val then return 0; end; "
                    + "local sep = string.find(val, ':', 1, true); "
                    + "if not sep then redis.call('DEL', KEYS[1]); return 0; end; "
                    + "local code = string.sub(val, 1, sep - 1); "
                    + "local attempts = tonumber(string.sub(val, sep + 1)) or 0; "
                    + "if code == ARGV[1] then redis.call('DEL', KEYS[1]); return 1; end; "
                    + "attempts = attempts + 1; "
                    + "if attempts >= tonumber(ARGV[2]) then redis.call('DEL', KEYS[1]); return 2; end; "
                    + "local pttl = redis.call('PTTL', KEYS[1]); "
                    + "if pttl > 0 then "
                    + "  redis.call('SET', KEYS[1], code .. ':' .. tostring(attempts), 'PX', pttl); "
                    + "  return 3; "
                    + "else "
                    + "  redis.call('DEL', KEYS[1]); return 0; "
                    + "end",
            Long.class);

    private final StringRedisTemplate redis;
    private final MailProperties mailProperties;

    @Override
    public String issueRegisterCode(String normalizedEmail) {
        String code = String.format("%06d", RANDOM.nextInt(1_000_000));
        redis.opsForValue().set(keyOf(normalizedEmail), code + ":0", mailProperties.codeTtl());
        return code;
    }

    @Override
    public void verifyAndConsumeRegisterCode(String normalizedEmail, String code) {
        Long result = redis.execute(
                VERIFY_AND_CONSUME,
                List.of(keyOf(normalizedEmail)),
                code,
                String.valueOf(mailProperties.codeMaxAttempts()));
        if (result == null || result == 0L || result == 3L) {
            throw ApiException.invalidEmailCode();
        }
        if (result == 2L) {
            throw ApiException.emailCodeTooManyAttempts();
        }
    }

    @Override
    public void revokeRegisterCode(String normalizedEmail) {
        redis.delete(keyOf(normalizedEmail));
    }

    @Override
    public int ttlSeconds() {
        return Math.toIntExact(mailProperties.codeTtl().toSeconds());
    }

    private static String keyOf(String normalizedEmail) {
        return REGISTER_KEY_PREFIX + normalizedEmail;
    }
}
