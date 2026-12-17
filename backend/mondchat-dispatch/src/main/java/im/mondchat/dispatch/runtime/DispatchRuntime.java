package im.mondchat.dispatch.runtime;

import im.mondchat.dispatch.access.grpc.DispatchGrpcServer;
import im.mondchat.dispatch.access.ws.DispatchWebSocketServer;
import im.mondchat.dispatch.repository.route.redis.RedisConnectionRouteRepository;
import im.mondchat.dispatch.service.NodeState;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.data.redis.connection.RedisConnectionFactory;

public final class DispatchRuntime implements NodeState {
    private final ConnectionRegistry registry;
    private final DispatchGrpcServer grpcServer;
    private final DispatchWebSocketServer webSocketServer;
    private final RedisConnectionRouteRepository routes;
    private final RedisConnectionFactory redisConnectionFactory;
    private final Duration cleanupTimeout;
    private final AtomicBoolean draining = new AtomicBoolean();
    private final AtomicBoolean running = new AtomicBoolean();

    public DispatchRuntime(
            ConnectionRegistry registry,
            DispatchGrpcServer grpcServer,
            DispatchWebSocketServer webSocketServer,
            RedisConnectionRouteRepository routes,
            RedisConnectionFactory redisConnectionFactory,
            Duration cleanupTimeout) {
        this.registry = registry;
        this.grpcServer = grpcServer;
        this.webSocketServer = webSocketServer;
        this.routes = routes;
        this.redisConnectionFactory = redisConnectionFactory;
        this.cleanupTimeout = cleanupTimeout;
    }

    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        try {
            grpcServer.start();
            webSocketServer.start();
        } catch (RuntimeException e) {
            stop();
            throw e;
        }
    }

    public void stop() {
        if (!running.compareAndSet(true, false)) {
            return;
        }
        draining.set(true);
        List<CompletableFuture<Void>> closing = new ArrayList<>();
        for (Connection connection : registry.all()) {
            connection.close();
            closing.add(connection.closed());
        }
        try {
            CompletableFuture.allOf(closing.toArray(CompletableFuture[]::new))
                    .get(cleanupTimeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
            // TTL remains the cleanup fallback when Redis or a registration is stuck.
        }
        grpcServer.stop();
        webSocketServer.stop();
        try {
            routes.close();
        } finally {
            if (redisConnectionFactory instanceof DisposableBean disposable) {
                try {
                    disposable.destroy();
                } catch (Exception e) {
                    // The Spring context will make a second, idempotent destroy attempt.
                }
            }
        }
    }

    @Override
    public boolean draining() {
        return draining.get();
    }
}
