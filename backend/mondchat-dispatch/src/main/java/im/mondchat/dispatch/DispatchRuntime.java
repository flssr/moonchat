package im.mondchat.dispatch;

import io.grpc.Server;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import io.netty.channel.ChannelOption;
import io.netty.channel.WriteBufferWaterMark;
import io.netty.util.concurrent.DefaultThreadFactory;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;
import reactor.netty.DisposableServer;
import reactor.netty.http.server.HttpServer;
import reactor.netty.http.server.WebsocketServerSpec;
import reactor.netty.resources.LoopResources;

public final class DispatchRuntime {
    private final DispatchProperties properties;
    private final RedisRoutes routes;
    private final JwtAuthenticator jwt;
    private final ExecutorService redisExecutor;
    private final RedisConnectionFactory redisConnectionFactory;
    private final ConcurrentHashMap<UUID, Connection> connections = new ConcurrentHashMap<>();
    private final AtomicBoolean draining = new AtomicBoolean();
    private final AtomicBoolean running = new AtomicBoolean();

    private volatile LoopResources loopResources;
    private volatile DisposableServer webSocketServer;
    private volatile Server grpcServer;

    public DispatchRuntime(DispatchProperties properties, StringRedisTemplate redis,
                    RedisConnectionFactory redisConnectionFactory) {
        this.properties = properties;
        this.redisConnectionFactory = redisConnectionFactory;
        this.jwt = new JwtAuthenticator(properties.auth().jwtSecret(),
                properties.auth().issuer(), properties.auth().audience());
        this.redisExecutor = new ThreadPoolExecutor(2, 4, 30, TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(32), new DefaultThreadFactory("dispatch-redis", true));
        this.routes = new RedisRoutes(redis, redisExecutor);
    }

    @PostConstruct
    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        try {
            grpcServer = NettyServerBuilder.forPort(properties.grpcPort())
                    .addService(new DispatchGrpcService(this, properties))
                    .build()
                    .start();
            // 非 daemon：Dispatch 不是 Spring Web 应用，主线程返回后没有别的非 daemon 线程时
            // JVM 会以 0 退出（容器就被 restart 策略反复拉起）。事件循环必须自己续住进程。
            loopResources = LoopResources.create("mondchat-dispatch", 1, 4, false);
            WebsocketServerSpec websocketSpec = WebsocketServerSpec.builder()
                    .maxFramePayloadLength(properties.maxFrameBytes())
                    .build();
            webSocketServer = HttpServer.create()
                    .host(properties.host())
                    .port(properties.wsPort())
                    .option(ChannelOption.WRITE_BUFFER_WATER_MARK,
                            new WriteBufferWaterMark(properties.writeBufferLowBytes(), properties.writeBufferHighBytes()))
                    .runOn(loopResources)
                    .handle((request, response) -> {
                        String uri = request.uri();
                        if (uri.equals("/health") || uri.startsWith("/health?")) {
                            return response.status(200).sendString(reactor.core.publisher.Mono.just("OK"));
                        }
                        if (!uri.equals("/im") && !uri.startsWith("/im?")) {
                            return response.status(404).send();
                        }
                        java.util.concurrent.atomic.AtomicReference<Connection> connectionRef =
                                new java.util.concurrent.atomic.AtomicReference<>();
                        return response.withConnection(connection -> {
                                    Connection[] created = new Connection[1];
                                    created[0] = new Connection(UUID.randomUUID(), properties.nodeId(),
                                            connection.channel(), properties, routes, jwt, draining::get,
                                            ignored -> connections.remove(created[0].connectionId(), created[0]));
                                    connectionRef.set(created[0]);
                                })
                                .sendWebsocket((inbound, outbound) -> {
                                    Connection connection = connectionRef.get();
                                    if (connection == null) {
                                        return reactor.core.publisher.Mono.error(
                                                new IllegalStateException("WebSocket channel unavailable"));
                                    }
                                    connections.putIfAbsent(connection.connectionId(), connection);
                                    return inbound.receiveFrames()
                                            .doOnNext(connection::onFrame)
                                            .doOnError(ignored -> connection.close())
                                            .doFinally(signal -> connection.close())
                                            .thenMany(reactor.core.publisher.Mono.never());
                                }, websocketSpec);
                    })
                    .bindNow();
        } catch (RuntimeException | java.io.IOException e) {
            stop();
            if (e instanceof RuntimeException runtime) {
                throw runtime;
            }
            throw new IllegalStateException("gRPC server failed to start", e);
        }
    }

    @PreDestroy
    public void stop() {
        if (!running.compareAndSet(true, false)) {
            return;
        }
        draining.set(true);
        List<CompletableFuture<Void>> closing = new ArrayList<>();
        for (Connection connection : connections.values()) {
            connection.close();
            closing.add(connection.closed());
        }
        try {
            CompletableFuture.allOf(closing.toArray(CompletableFuture[]::new))
                    .get(properties.cleanupTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
            // TTL remains the cleanup fallback when Redis or a registration is stuck.
        }
        stopGrpc();
        try {
            if (webSocketServer != null) {
                webSocketServer.disposeNow(properties.shutdownTimeout());
            }
            if (loopResources != null) {
                loopResources.disposeLater(properties.shutdownTimeout(), properties.shutdownTimeout())
                        .block(properties.shutdownTimeout().plusSeconds(1));
            }
        } catch (RuntimeException ignored) {
            // Shutdown must still reach the Redis executor and client.
        }
        redisExecutor.shutdown();
        try {
            redisExecutor.awaitTermination(properties.shutdownTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            redisExecutor.shutdownNow();
        }
        if (redisConnectionFactory instanceof DisposableBean disposable) {
            try {
                disposable.destroy();
            } catch (Exception e) {
                // The Spring context will make a second, idempotent destroy attempt.
            }
        }
    }

    boolean draining() {
        return draining.get();
    }

    Connection connection(UUID connectionId) {
        return connections.get(connectionId);
    }

    private void stopGrpc() {
        if (grpcServer == null) {
            return;
        }
        grpcServer.shutdown();
        try {
            if (!grpcServer.awaitTermination(properties.shutdownTimeout().toMillis(), TimeUnit.MILLISECONDS)) {
                grpcServer.shutdownNow();
                grpcServer.awaitTermination(properties.shutdownTimeout().toMillis(), TimeUnit.MILLISECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            grpcServer.shutdownNow();
        }
    }
}
