package im.mondchat.dispatch.access.ws;

import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.ServerFrame;
import im.mondchat.common.ws.Typing;
import im.mondchat.common.ws.TypingSignal;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionFactory;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import im.mondchat.dispatch.service.typing.LocalTypingRelay;
import io.netty.channel.ChannelOption;
import io.netty.channel.WriteBufferWaterMark;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicReference;
import reactor.core.publisher.Mono;
import reactor.netty.DisposableServer;
import reactor.netty.http.server.HttpServer;
import reactor.netty.http.server.WebsocketServerSpec;
import reactor.netty.resources.LoopResources;

public final class DispatchWebSocketServer {
    private static final int TYPING_EXPIRES_IN_MS = 5000;

    private final String host;
    private final int port;
    private final int maxFrameBytes;
    private final int writeBufferLowBytes;
    private final int writeBufferHighBytes;
    private final Duration shutdownTimeout;
    private final ConnectionFactory connectionFactory;
    private final ConnectionRegistry registry;
    private final LocalTypingRelay typingRelay;
    private final WebSocketFrameCodec codec;

    private volatile LoopResources loopResources;
    private volatile DisposableServer server;

    public DispatchWebSocketServer(
            String host,
            int port,
            int maxFrameBytes,
            int writeBufferLowBytes,
            int writeBufferHighBytes,
            Duration shutdownTimeout,
            ConnectionFactory connectionFactory,
            ConnectionRegistry registry,
            LocalTypingRelay typingRelay) {
        this.host = host;
        this.port = port;
        this.maxFrameBytes = maxFrameBytes;
        this.writeBufferLowBytes = writeBufferLowBytes;
        this.writeBufferHighBytes = writeBufferHighBytes;
        this.shutdownTimeout = shutdownTimeout;
        this.connectionFactory = connectionFactory;
        this.registry = registry;
        this.typingRelay = typingRelay;
        this.codec = new WebSocketFrameCodec(maxFrameBytes);
    }

    public void start() {
        // 非 daemon：Dispatch 不是 Spring Web 应用，主线程返回后没有别的非 daemon 线程时
        // JVM 会以 0 退出（容器就被 restart 策略反复拉起）。事件循环必须自己续住进程。
        loopResources = LoopResources.create("mondchat-dispatch", 1, 4, false);
        WebsocketServerSpec websocketSpec = WebsocketServerSpec.builder()
                .maxFramePayloadLength(maxFrameBytes)
                .build();
        server = HttpServer.create()
                .host(host)
                .port(port)
                .option(
                        ChannelOption.WRITE_BUFFER_WATER_MARK,
                        new WriteBufferWaterMark(writeBufferLowBytes, writeBufferHighBytes))
                .runOn(loopResources)
                .handle((request, response) -> {
                    String uri = request.uri();
                    if (uri.equals("/health") || uri.startsWith("/health?")) {
                        return response.status(200).sendString(Mono.just("OK"));
                    }
                    if (!uri.equals("/im") && !uri.startsWith("/im?")) {
                        return response.status(404).send();
                    }
                    AtomicReference<Connection> connectionRef = new AtomicReference<>();
                    return response.withConnection(nettyConnection -> {
                                WebSocketConnectionTransport transport =
                                        new WebSocketConnectionTransport(nettyConnection.channel(), codec);
                                NettyConnectionExecutor executor = new NettyConnectionExecutor(
                                        nettyConnection.channel().eventLoop());
                                connectionRef.set(connectionFactory.create(transport, executor));
                            })
                            .sendWebsocket(
                                    (inbound, outbound) -> {
                                        Connection connection = connectionRef.get();
                                        if (connection == null) {
                                            return Mono.error(
                                                    new IllegalStateException("WebSocket channel unavailable"));
                                        }
                                        registry.add(connection);
                                        return inbound.receiveFrames()
                                                .doOnNext(frame -> onFrame(connection, frame))
                                                .doOnError(ignored -> connection.close())
                                                .doFinally(signal -> connection.close())
                                                .thenMany(Mono.never());
                                    },
                                    websocketSpec);
                })
                .bindNow();
    }

    public void stop() {
        DisposableServer currentServer = server;
        server = null;
        try {
            if (currentServer != null) {
                currentServer.disposeNow(shutdownTimeout);
            }
            LoopResources currentLoops = loopResources;
            loopResources = null;
            if (currentLoops != null) {
                currentLoops.disposeLater(shutdownTimeout, shutdownTimeout).block(shutdownTimeout.plusSeconds(1));
            }
        } catch (RuntimeException ignored) {
            // Shutdown must still reach gRPC, the Redis executor and the Redis client.
        }
    }

    void onFrame(Connection connection, WebSocketFrame frame) {
        if (!(frame instanceof BinaryWebSocketFrame binary)) {
            connection.close();
            return;
        }
        ClientFrame clientFrame;
        try {
            clientFrame = codec.decode(binary);
        } catch (WebSocketFrameCodec.InvalidFrameException e) {
            connection.close();
            return;
        }
        connection.onInboundFrame();
        switch (clientFrame.getPayloadCase()) {
            case AUTHENTICATE ->
                connection.authenticate(clientFrame.getAuthenticate().getJwt());
            case HEARTBEAT -> connection.heartbeat();
            case TYPING -> onTyping(connection, clientFrame.getTyping());
            default -> connection.close();
        }
    }

    private void onTyping(Connection connection, TypingSignal signal) {
        if (connection.lifecycle() != Connection.Lifecycle.READY) {
            connection.close();
            return;
        }
        String senderId = connection.accountId();
        String peerId = signal.getPeerAccountId();
        if (!validPeer(senderId, peerId) || !connection.allowTyping(peerId)) {
            return;
        }
        byte[] payload = ServerFrame.newBuilder()
                .setTyping(Typing.newBuilder()
                        .setSenderId(senderId)
                        .setSentAt(Instant.now().toString())
                        .setExpiresInMs(TYPING_EXPIRES_IN_MS))
                .build()
                .toByteArray();
        typingRelay.relay(peerId, payload);
    }

    private static boolean validPeer(String senderId, String peerId) {
        if (senderId == null || peerId == null || peerId.isEmpty() || peerId.length() > 19 || senderId.equals(peerId)) {
            return false;
        }
        for (int i = 0; i < peerId.length(); i++) {
            if (!Character.isDigit(peerId.charAt(i))) {
                return false;
            }
        }
        try {
            return Long.parseLong(peerId) > 0;
        } catch (NumberFormatException e) {
            return false;
        }
    }
}
