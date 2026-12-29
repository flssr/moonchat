package im.mondchat.dispatch.config;

import im.mondchat.dispatch.access.grpc.DispatchGrpcEndpoint;
import im.mondchat.dispatch.access.grpc.DispatchGrpcServer;
import im.mondchat.dispatch.access.ws.DispatchWebSocketServer;
import im.mondchat.dispatch.auth.JwtAuthenticator;
import im.mondchat.dispatch.repository.route.ConnectionRouteRepository;
import im.mondchat.dispatch.repository.route.redis.RedisConnectionRouteRepository;
import im.mondchat.dispatch.runtime.DispatchRuntime;
import im.mondchat.dispatch.service.NodeState;
import im.mondchat.dispatch.service.connection.ConnectionFactory;
import im.mondchat.dispatch.service.connection.ConnectionPolicy;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import im.mondchat.dispatch.service.push.LocalPushPolicy;
import im.mondchat.dispatch.service.push.LocalPushService;
import im.mondchat.dispatch.service.typing.LocalTypingRelay;
import io.netty.util.concurrent.DefaultThreadFactory;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Lazy;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

@Configuration(proxyBeanMethods = false)
public class DispatchConfiguration {
    @Bean
    JwtAuthenticator jwtAuthenticator(DispatchProperties properties) {
        return new JwtAuthenticator(
                properties.auth().jwtSecret(),
                properties.auth().issuer(),
                properties.auth().audience());
    }

    @Bean
    ConnectionPolicy connectionPolicy(DispatchProperties properties) {
        return new ConnectionPolicy(
                properties.nodeId(),
                properties.grpcTarget(),
                properties.heartbeatInterval(),
                properties.leaseTtl(),
                properties.registrationTimeout(),
                properties.cleanupTimeout(),
                properties.unwritableTimeout(),
                properties.typingFanoutWindow(),
                properties.typingMaxDistinctPeers(),
                properties.maxPendingBytes());
    }

    @Bean
    LocalPushPolicy localPushPolicy(DispatchProperties properties) {
        return new LocalPushPolicy(properties.unwritableTimeout().plusSeconds(1));
    }

    @Bean
    ConnectionRegistry connectionRegistry() {
        return new ConnectionRegistry();
    }

    @Bean
    ConnectionFactory connectionFactory(
            ConnectionPolicy policy,
            JwtAuthenticator jwt,
            ConnectionRouteRepository routes,
            @Lazy NodeState nodeState,
            ConnectionRegistry registry) {
        return new ConnectionFactory(policy, jwt, routes, nodeState, registry);
    }

    @Bean(destroyMethod = "close")
    RedisConnectionRouteRepository connectionRouteRepository(StringRedisTemplate redis, DispatchProperties properties) {
        ThreadPoolExecutor executor = new ThreadPoolExecutor(
                2,
                4,
                30,
                TimeUnit.SECONDS,
                new LinkedBlockingQueue<>(32),
                new DefaultThreadFactory("dispatch-redis", true));
        return new RedisConnectionRouteRepository(redis, executor, properties.shutdownTimeout());
    }

    @Bean
    LocalPushService localPushService(ConnectionRegistry registry, LocalPushPolicy policy) {
        return new LocalPushService(registry, policy);
    }

    @Bean
    LocalTypingRelay localTypingRelay(ConnectionRegistry registry) {
        return new LocalTypingRelay(registry);
    }

    @Bean
    DispatchGrpcEndpoint dispatchGrpcEndpoint(
            @Lazy NodeState nodeState,
            LocalPushService localPush,
            ConnectionRegistry registry,
            DispatchProperties properties) {
        return new DispatchGrpcEndpoint(
                nodeState,
                localPush,
                registry,
                properties.maxTargets(),
                properties.maxPushBytes(),
                properties.maxBatchRequests(),
                properties.maxBatchBytes(),
                properties.maxBatchTargets());
    }

    @Bean
    DispatchGrpcServer dispatchGrpcServer(DispatchProperties properties, DispatchGrpcEndpoint endpoint) {
        return new DispatchGrpcServer(properties.grpcPort(), endpoint, properties.shutdownTimeout());
    }

    @Bean
    DispatchWebSocketServer dispatchWebSocketServer(
            DispatchProperties properties,
            ConnectionFactory factory,
            ConnectionRegistry registry,
            LocalTypingRelay typingRelay) {
        return new DispatchWebSocketServer(
                properties.host(),
                properties.wsPort(),
                properties.maxFrameBytes(),
                properties.writeBufferLowBytes(),
                properties.writeBufferHighBytes(),
                properties.shutdownTimeout(),
                factory,
                registry,
                typingRelay);
    }

    @Bean(initMethod = "start", destroyMethod = "stop")
    DispatchRuntime dispatchRuntime(
            ConnectionRegistry registry,
            DispatchGrpcServer grpcServer,
            DispatchWebSocketServer webSocketServer,
            RedisConnectionRouteRepository routes,
            RedisConnectionFactory redisConnectionFactory,
            DispatchProperties properties) {
        return new DispatchRuntime(
                registry, grpcServer, webSocketServer, routes, redisConnectionFactory, properties.cleanupTimeout());
    }
}
