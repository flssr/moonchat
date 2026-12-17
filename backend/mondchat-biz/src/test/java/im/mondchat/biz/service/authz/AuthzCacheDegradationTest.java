package im.mondchat.biz.service.authz;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.AuthzCacheProperties;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.data.redis.core.script.RedisScript;

class AuthzCacheDegradationTest {

    @Test
    void redis读写异常时自动回退PG且提交后失效不抛异常() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> ops = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(ops);
        when(ops.get(anyString())).thenThrow(new RedisConnectionFailureException("down"));
        when(ops.multiGet(anyCollection())).thenThrow(new RedisConnectionFailureException("down"));
        when(redis.execute(any(RedisScript.class), anyList(), any(Object[].class)))
                .thenThrow(new RedisConnectionFailureException("down"));
        when(redis.delete(anyString())).thenThrow(new RedisConnectionFailureException("down"));
        when(redis.delete(anyCollection())).thenThrow(new RedisConnectionFailureException("down"));

        AuthzCache cache = new AuthzCache(redis, defaultProps(true));
        AtomicInteger pgCalls = new AtomicInteger();

        // 单 key 与多 key 读失败均回退 PG
        cache.check(List.of(AuthzKeys.accountActive(1L)), pgCalls::incrementAndGet);
        cache.check(List.of(AuthzKeys.accountActive(2L), AuthzKeys.dm(1L, 2L)), pgCalls::incrementAndGet);
        assertThat(pgCalls.get()).isEqualTo(2);

        // PG 业务拒绝异常原样透传
        assertThatThrownBy(() -> cache.check(List.of(AuthzKeys.dm(1L, 2L)), () -> {
                    throw ApiException.blocked();
                }))
                .isInstanceOf(ApiException.class)
                .extracting(e -> ((ApiException) e).getCode())
                .isEqualTo("blocked");

        // 写后失效 Redis 异常只记 warn，绝不把已提交 2xx 变 500
        assertThatCode(() -> cache.evictDmAfterCommit(1L, 2L)).doesNotThrowAnyException();
        assertThatCode(() -> cache.evictRoomAfterCommit(10L, 1L)).doesNotThrowAnyException();
        assertThatCode(() -> cache.evictAccountAfterCommit(List.of(1L, 2L))).doesNotThrowAnyException();
    }

    @Test
    void 总开关关闭时完全绕过Redis直查PG() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        AuthzCache cache = new AuthzCache(redis, defaultProps(false));
        AtomicInteger pgCalls = new AtomicInteger();

        cache.check(List.of(AuthzKeys.accountActive(1L)), pgCalls::incrementAndGet);
        cache.evictDmAfterCommit(1L, 2L);
        cache.evictRoomAfterCommit(10L, 1L);
        cache.evictAccountAfterCommit(List.of(1L));

        assertThat(pgCalls.get()).isEqualTo(1);
        verifyNoInteractions(redis);
    }

    private static AuthzCacheProperties defaultProps(boolean enabled) {
        return new AuthzCacheProperties(
                enabled,
                Duration.ofSeconds(30),
                Duration.ofSeconds(5),
                3,
                Duration.ofMillis(15),
                Duration.ofMillis(15));
    }
}
