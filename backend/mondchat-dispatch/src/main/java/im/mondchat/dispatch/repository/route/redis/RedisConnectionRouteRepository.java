package im.mondchat.dispatch.repository.route.redis;

import im.mondchat.dispatch.repository.route.ConnectionRoute;
import im.mondchat.dispatch.repository.route.ConnectionRouteRepository;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.data.redis.core.script.RedisScript;

public final class RedisConnectionRouteRepository implements ConnectionRouteRepository, AutoCloseable {
    static final String CONNECTION_PREFIX = "mondchat:route:";
    static final String ACCOUNT_PREFIX = "mondchat:account:";

    private static final RedisScript<Long> REGISTER = new DefaultRedisScript<>("""
            if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
            redis.call('HSET', KEYS[1], 'account_id', ARGV[1], 'node_id', ARGV[2], 'grpc_target', ARGV[3])
            redis.call('SADD', KEYS[2], ARGV[4])
            redis.call('EXPIRE', KEYS[1], ARGV[5])
            redis.call('EXPIRE', KEYS[2], ARGV[5])
            return 1
            """, Long.class);

    private static final RedisScript<Long> RENEW = new DefaultRedisScript<>("""
            if redis.call('HGET', KEYS[1], 'account_id') ~= ARGV[1] then return 0 end
            if redis.call('SISMEMBER', KEYS[2], ARGV[2]) ~= 1 then return 0 end
            redis.call('EXPIRE', KEYS[1], ARGV[3])
            redis.call('EXPIRE', KEYS[2], ARGV[3])
            return 1
            """, Long.class);

    private static final RedisScript<Long> CLEANUP = new DefaultRedisScript<>("""
            if redis.call('EXISTS', KEYS[1]) == 1 then
                local account = redis.call('HGET', KEYS[1], 'account_id')
                if not account or account ~= ARGV[2] then return 0 end
                redis.call('DEL', KEYS[1])
            end
            redis.call('SREM', KEYS[2], ARGV[1])
            if redis.call('SCARD', KEYS[2]) == 0 then redis.call('DEL', KEYS[2]) end
            return 1
            """, Long.class);

    private final StringRedisTemplate redis;
    private final Executor executor;
    private final Duration shutdownTimeout;

    public RedisConnectionRouteRepository(StringRedisTemplate redis, Executor executor, Duration shutdownTimeout) {
        this.redis = redis;
        this.executor = executor;
        this.shutdownTimeout = shutdownTimeout;
    }

    @Override
    public CompletableFuture<Boolean> register(ConnectionRoute route, int ttlSeconds, Duration timeout) {
        return execute(
                () -> Long.valueOf(1)
                        .equals(redis.execute(
                                REGISTER,
                                keys(route.connectionId(), route.accountId()),
                                route.accountId(),
                                route.nodeId(),
                                route.grpcTarget(),
                                route.connectionId().toString(),
                                Integer.toString(ttlSeconds))),
                timeout);
    }

    @Override
    public CompletableFuture<Boolean> renew(UUID connectionId, String accountId, int ttlSeconds, Duration timeout) {
        return execute(
                () -> Long.valueOf(1)
                        .equals(redis.execute(
                                RENEW,
                                keys(connectionId, accountId),
                                accountId,
                                connectionId.toString(),
                                Integer.toString(ttlSeconds))),
                timeout);
    }

    @Override
    public CompletableFuture<Boolean> cleanup(UUID connectionId, String accountId, Duration timeout) {
        if (accountId == null) {
            return CompletableFuture.completedFuture(false);
        }
        return execute(
                () -> Long.valueOf(1)
                        .equals(redis.execute(
                                CLEANUP, keys(connectionId, accountId), connectionId.toString(), accountId)),
                timeout);
    }

    static String routeKey(UUID connectionId) {
        return CONNECTION_PREFIX + connectionId;
    }

    static String accountKey(String accountId) {
        return ACCOUNT_PREFIX + accountId;
    }

    private List<String> keys(UUID connectionId, String accountId) {
        return List.of(routeKey(connectionId), accountKey(accountId));
    }

    private CompletableFuture<Boolean> execute(Callable<Boolean> action, Duration timeout) {
        CompletableFuture<Boolean> result = new CompletableFuture<>();
        result.orTimeout(Math.max(1, timeout.toMillis()), TimeUnit.MILLISECONDS);
        try {
            executor.execute(() -> {
                try {
                    result.complete(action.call());
                } catch (Exception e) {
                    result.completeExceptionally(e);
                }
            });
        } catch (RejectedExecutionException e) {
            result.completeExceptionally(e);
        }
        return result;
    }

    @Override
    public void close() {
        if (!(executor instanceof ExecutorService service)) {
            return;
        }
        service.shutdown();
        try {
            service.awaitTermination(shutdownTimeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            service.shutdownNow();
        }
    }
}
