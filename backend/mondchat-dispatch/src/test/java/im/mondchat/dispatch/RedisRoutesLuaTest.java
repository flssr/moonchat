package im.mondchat.dispatch;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.redis.testcontainers.RedisContainer;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledIfSystemProperty;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

@Testcontainers(disabledWithoutDocker = true)
@DisabledIfSystemProperty(named = "dispatch.skip-redis-integration", matches = "true")
class RedisRoutesLuaTest {
    @Container
    static final RedisContainer REDIS = new RedisContainer(DockerImageName.parse("redis:8.0.3-alpine"));

    private static LettuceConnectionFactory factory;
    private static StringRedisTemplate redis;
    private static RedisRoutes routes;

    @BeforeAll
    static void startRedis() {
        factory = new LettuceConnectionFactory(REDIS.getHost(), REDIS.getFirstMappedPort());
        factory.afterPropertiesSet();
        factory.start();
        redis = new StringRedisTemplate(factory);
        routes = new RedisRoutes(redis, Runnable::run);
    }

    @AfterAll
    static void stopRedis() {
        if (factory != null) {
            factory.destroy();
        }
    }

    @BeforeEach
    void clearRoutes() {
        for (String key : redis.keys("mondchat:route:*")) {
            redis.delete(key);
        }
        for (String key : redis.keys("mondchat:account:*")) {
            redis.delete(key);
        }
    }

    @Test
    void registerWritesContractAndRejectsCollision() throws Exception {
        UUID id = UUID.randomUUID();
        assertTrue(await(routes.register(id, "42", "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        String route = RedisRoutes.routeKey(id);
        assertEquals("42", redis.opsForHash().get(route, "account_id"));
        assertEquals("node-a", redis.opsForHash().get(route, "node_id"));
        assertEquals("node-a:10511", redis.opsForHash().get(route, "grpc_target"));
        assertTrue(redis.opsForSet().isMember(RedisRoutes.accountKey("42"), id.toString()));
        assertTrue(redis.getExpire(route, TimeUnit.SECONDS) > 0);
        assertTrue(redis.getExpire(RedisRoutes.accountKey("42"), TimeUnit.SECONDS) > 0);
        assertFalse(await(routes.register(id, "99", "node-b", "node-b:10511", 60, Duration.ofSeconds(1))));
        assertEquals("42", redis.opsForHash().get(route, "account_id"));
    }

    @Test
    void renewalNeverRecreatesMissingRouteOrIndex() throws Exception {
        UUID id = UUID.randomUUID();
        assertTrue(await(routes.register(id, "42", "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        assertFalse(await(routes.renew(id, "43", 60, Duration.ofSeconds(1))));
        redis.delete(RedisRoutes.routeKey(id));
        assertFalse(await(routes.renew(id, "42", 60, Duration.ofSeconds(1))));
        assertFalse(redis.hasKey(RedisRoutes.routeKey(id)));

        assertTrue(await(routes.register(id, "42", "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        redis.opsForSet().remove(RedisRoutes.accountKey("42"), id.toString());
        assertFalse(await(routes.renew(id, "42", 60, Duration.ofSeconds(1))));
        assertFalse(redis.hasKey(RedisRoutes.accountKey("42")));
    }

    @Test
    void cleanupRemovesOnlyExactMemberAndPreservesOtherConnections() throws Exception {
        String account = UUID.randomUUID().toString();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        assertTrue(await(routes.register(first, account, "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        assertTrue(await(routes.register(second, account, "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        redis.delete(RedisRoutes.routeKey(first));

        assertTrue(await(routes.cleanup(first, account, Duration.ofSeconds(1))));
        assertFalse(redis.opsForSet().isMember(RedisRoutes.accountKey(account), first.toString()));
        assertTrue(redis.opsForSet().isMember(RedisRoutes.accountKey(account), second.toString()));

        UUID other = UUID.randomUUID();
        assertTrue(await(routes.register(other, "other", "node-a", "node-a:10511", 60, Duration.ofSeconds(1))));
        assertFalse(await(routes.cleanup(other, account, Duration.ofSeconds(1))));
        assertTrue(redis.hasKey(RedisRoutes.routeKey(other)));
        assertTrue(redis.opsForSet().isMember(RedisRoutes.accountKey("other"), other.toString()));
    }

    private static boolean await(CompletableFuture<Boolean> future) throws Exception {
        return future.get(2, TimeUnit.SECONDS);
    }
}
