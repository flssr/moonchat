package im.mondchat.dispatch;

import java.io.IOException;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.Ready;
import im.mondchat.common.ws.ServerFrame;
import im.mondchat.common.ws.HeartbeatAck;
import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.channel.EventLoop;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** One WS message is a varint32 byte-length prefix followed by exactly one Protobuf message. */
final class Connection {
    private static final Logger log = LoggerFactory.getLogger(Connection.class);

    enum Lifecycle {
        AUTHENTICATING, REGISTERING, READY, CLOSING, CLOSED
    }

    private final UUID connectionId;
    private final String nodeId;
    private final Channel channel;
    private final DispatchProperties properties;
    private final RedisRoutes routes;
    private final JwtAuthenticator jwt;
    private final BooleanSupplier draining;
    private final Consumer<Connection> removed;

    private final AtomicReference<Lifecycle> lifecycle = new AtomicReference<>(Lifecycle.AUTHENTICATING);
    private final CompletableFuture<Void> registrationSettled = new CompletableFuture<>();
    private final CompletableFuture<Void> closed = new CompletableFuture<>();
    private final AtomicBoolean cleanupStarted = new AtomicBoolean();

    private volatile String accountId;
    private volatile boolean registering;
    private volatile java.time.Instant jwtExpiresAt;
    private volatile long leaseDeadlineNanos;
    private volatile ScheduledFuture<?> renewalTask;
    private volatile ScheduledFuture<?> leaseDeadlineTask;
    private volatile ScheduledFuture<?> unwritableTask;

    Connection(UUID connectionId, String nodeId, Channel channel, DispatchProperties properties,
               RedisRoutes routes, JwtAuthenticator jwt, BooleanSupplier draining,
               Consumer<Connection> removed) {
        this.connectionId = connectionId;
        this.nodeId = nodeId;
        this.channel = channel;
        this.properties = properties;
        this.routes = routes;
        this.jwt = jwt;
        this.draining = draining;
        this.removed = removed;
        channel.pipeline().addLast("dispatch-backpressure", new ChannelInboundHandlerAdapter() {
            @Override
            public void channelWritabilityChanged(ChannelHandlerContext ctx) {
                if (ctx.channel().isWritable()) {
                    cancelUnwritableTimer();
                } else {
                    startUnwritableTimer();
                }
            }
        });
        if (!channel.isWritable()) {
            startUnwritableTimer();
        }
    }

    UUID connectionId() {
        return connectionId;
    }

    String nodeId() {
        return nodeId;
    }

    String accountId() {
        return accountId;
    }

    Lifecycle lifecycle() {
        return lifecycle.get();
    }

    CompletableFuture<Void> closed() {
        return closed;
    }

    boolean isReadyFor(String expectedAccountId) {
        return lifecycle.get() == Lifecycle.READY && expectedAccountId != null
                && expectedAccountId.equals(accountId);
    }

    void onFrame(WebSocketFrame frame) {
        // Reactor Netty owns receiveFrames() messages and releases them after onNext returns.
        if (!(frame instanceof BinaryWebSocketFrame) || frame.content().readableBytes() > properties.maxFrameBytes()) {
            close();
            return;
        }
        byte[] bytes = new byte[frame.content().readableBytes()];
        frame.content().getBytes(frame.content().readerIndex(), bytes);
        ClientFrame clientFrame;
        try {
            CodedInputStream input = CodedInputStream.newInstance(bytes);
            int length = input.readRawVarint32();
            int prefixBytes = input.getTotalBytesRead();
            if (prefixBytes > 5 || length < 0 || length != bytes.length - prefixBytes) {
                close();
                return;
            }
            clientFrame = ClientFrame.parseFrom(input);
            if (!input.isAtEnd()) {
                close();
                return;
            }
        } catch (IOException e) {
            close();
            return;
        }
        switch (clientFrame.getPayloadCase()) {
            case AUTHENTICATE -> authenticate(clientFrame.getAuthenticate().getJwt());
            case HEARTBEAT -> heartbeat();
            default -> close();
        }
    }

    CompletableFuture<Boolean> push(String expectedAccountId, byte[] serverFrame) {
        CompletableFuture<Boolean> result = new CompletableFuture<>();
        if (channel.eventLoop().isShuttingDown()) {
            result.complete(false);
            close();
            return result;
        }
        try {
            channel.eventLoop().execute(() -> {
                if (!isReadyFor(expectedAccountId)) {
                    result.complete(false);
                    return;
                }
                if (!channel.isWritable()) {
                    result.complete(false);
                    close();
                    return;
                }
                byte[] framed = encode(serverFrame);
                if (framed.length > properties.maxFrameBytes()) {
                    close();
                    result.complete(false);
                    return;
                }
                ByteBuf payload = Unpooled.wrappedBuffer(framed);
                try {
                    ChannelFuture write = channel.writeAndFlush(new BinaryWebSocketFrame(payload));
                    write.addListener((ChannelFutureListener) future -> {
                        if (!future.isSuccess()) {
                            log.warn("WS write failed, closing connection {}: {}", connectionId, future.cause());
                            close();
                            result.complete(false);
                        } else {
                            result.complete(true);
                        }
                    });
                    enforcePendingBytes();
                } catch (RuntimeException e) {
                    ReferenceCountUtil.release(payload);
                    result.complete(false);
                    close();
                }
            });
        } catch (RejectedExecutionException e) {
            result.complete(false);
        }
        return result;
    }

    void close() {
        if (channel.eventLoop().isShuttingDown()) {
            beginClose();
            return;
        }
        try {
            channel.eventLoop().execute(this::beginClose);
        } catch (RejectedExecutionException e) {
            beginClose();
        }
    }

    private void authenticate(String token) {
        if (lifecycle.get() != Lifecycle.AUTHENTICATING || draining.getAsBoolean()) {
            close();
            return;
        }
        JwtAuthenticator.Account account;
        try {
            account = jwt.verify(token);
        } catch (JwtAuthenticator.AuthenticationException e) {
            close();
            return;
        }
        accountId = account.id();
        jwtExpiresAt = account.expiresAt();
        if (!lifecycle.compareAndSet(Lifecycle.AUTHENTICATING, Lifecycle.REGISTERING)) {
            close();
            return;
        }
        registering = true;
        int ttlSeconds = leaseTtlSeconds();
        routes.register(connectionId, account.id(), nodeId, properties.grpcTarget(), ttlSeconds,
                        properties.registrationTimeout())
                .whenComplete((registered, error) -> onEventLoop(() -> registrationFinished(registered, error)));
    }

    private void registrationFinished(Boolean registered, Throwable error) {
        registrationSettled.complete(null);
        if (error != null || !Boolean.TRUE.equals(registered) || lifecycle.get() != Lifecycle.REGISTERING
                || draining.getAsBoolean() || jwtExpired()) {
            close();
            return;
        }
        leaseDeadlineNanos = System.nanoTime() + properties.leaseTtl().toNanos();
        ServerFrame ready = ServerFrame.newBuilder()
                .setReady(Ready.newBuilder()
                        .setConnectionId(connectionId.toString())
                        .setHeartbeatIntervalMs((int) properties.heartbeatInterval().toMillis()))
                .build();
        ByteBuf payload = Unpooled.wrappedBuffer(encode(ready.toByteArray()));
        try {
            channel.writeAndFlush(new BinaryWebSocketFrame(payload)).addListener((ChannelFutureListener) future ->
                    onEventLoop(() -> readyWritten(future.isSuccess())));
        } catch (RuntimeException e) {
            ReferenceCountUtil.release(payload);
            close();
        }
    }

    private void readyWritten(boolean success) {
        if (!success || lifecycle.get() != Lifecycle.REGISTERING || draining.getAsBoolean()
                || jwtExpired() || leaseExpired()) {
            if (!success) {
                log.warn("WS READY write failed, closing connection {}", connectionId);
            }
            close();
            return;
        }
        lifecycle.compareAndSet(Lifecycle.REGISTERING, Lifecycle.READY);
        if (lifecycle.get() == Lifecycle.READY) {
            scheduleLeaseDeadline();
            scheduleRenewal();
        }
    }

    private void heartbeat() {
        if (lifecycle.get() != Lifecycle.READY || jwtExpired()) {
            close();
            return;
        }
        ByteBuf payload = Unpooled.wrappedBuffer(encode(ServerFrame.newBuilder()
                .setHeartbeatAck(HeartbeatAck.newBuilder()).build().toByteArray()));
        try {
            channel.writeAndFlush(new BinaryWebSocketFrame(payload)).addListener((ChannelFutureListener) future -> {
                if (!future.isSuccess()) {
                    log.warn("WS heartbeat write failed, closing connection {}: {}", connectionId, future.cause());
                    close();
                }
            });
            enforcePendingBytes();
        } catch (RuntimeException e) {
            ReferenceCountUtil.release(payload);
            close();
        }
    }

    private void scheduleRenewal() {
        long delay = Math.max(1, properties.leaseTtl().toNanos() / 2);
        renewalTask = channel.eventLoop().schedule(this::renew, delay, TimeUnit.NANOSECONDS);
    }

    private void scheduleLeaseDeadline() {
        cancelTask(leaseDeadlineTask);
        long delay = Math.max(1, leaseDeadlineNanos - System.nanoTime());
        leaseDeadlineTask = channel.eventLoop().schedule(this::enforceLeaseDeadline, delay, TimeUnit.NANOSECONDS);
    }

    private void enforceLeaseDeadline() {
        if (lifecycle.get() != Lifecycle.READY || jwtExpired() || leaseExpired()) {
            close();
        }
    }

    private void renew() {
        if (lifecycle.get() != Lifecycle.READY || jwtExpired()) {
            close();
            return;
        }
        long previousDeadline = leaseDeadlineNanos;
        if (leaseExpired()) {
            close();
            return;
        }
        int ttlSeconds = leaseTtlSeconds();
        routes.renew(connectionId, accountId, ttlSeconds, properties.leaseTtl().dividedBy(4))
                .whenComplete((renewed, error) ->
                        onEventLoop(() -> renewalFinished(renewed, error, previousDeadline)));
    }

    private void renewalFinished(Boolean renewed, Throwable error, long previousDeadline) {
        if (error != null || !Boolean.TRUE.equals(renewed) || lifecycle.get() != Lifecycle.READY
                || jwtExpired()) {
            close();
            return;
        }
        if (System.nanoTime() >= previousDeadline) {
            close();
            return;
        }
        leaseDeadlineNanos = System.nanoTime() + properties.leaseTtl().toNanos();
        scheduleLeaseDeadline();
        scheduleRenewal();
    }

    private void beginClose() {
        Lifecycle previous = lifecycle.get();
        if (previous == Lifecycle.CLOSING || previous == Lifecycle.CLOSED
                || !lifecycle.compareAndSet(previous, Lifecycle.CLOSING)) {
            return;
        }
        cancelTask(renewalTask);
        cancelTask(leaseDeadlineTask);
        cancelTask(unwritableTask);
        removed.accept(this);
        channel.close();
        if (!registering) {
            registrationSettled.complete(null);
        }
        if (registrationSettled.isDone()) {
            startCleanup();
        } else {
            registrationSettled.orTimeout(properties.registrationTimeout().toMillis(), TimeUnit.MILLISECONDS)
                    .whenComplete((ignored, error) -> onEventLoop(this::startCleanup));
        }
    }

    private void startCleanup() {
        if (cleanupStarted.compareAndSet(false, true)) {
            routes.cleanup(connectionId, accountId, properties.cleanupTimeout()).whenComplete((ignored, error) ->
                    onEventLoop(() -> {
                        lifecycle.set(Lifecycle.CLOSED);
                        closed.complete(null);
                    }));
        }
    }

    private void startUnwritableTimer() {
        if (lifecycle.get() == Lifecycle.CLOSING || lifecycle.get() == Lifecycle.CLOSED || unwritableTask != null) {
            return;
        }
        unwritableTask = channel.eventLoop().schedule(this::close,
                properties.unwritableTimeout().toNanos(), TimeUnit.NANOSECONDS);
    }

    private void cancelUnwritableTimer() {
        cancelTask(unwritableTask);
        unwritableTask = null;
    }

    private void enforcePendingBytes() {
        if (channel.unsafe().outboundBuffer().totalPendingWriteBytes() > properties.maxPendingBytes()) {
            close();
        }
    }

    private int leaseTtlSeconds() {
        return (int) Math.ceil(properties.leaseTtl().toMillis() / 1000.0);
    }

    private boolean jwtExpired() {
        return jwtExpiresAt == null || !jwtExpiresAt.isAfter(java.time.Instant.now());
    }

    private boolean leaseExpired() {
        return System.nanoTime() >= leaseDeadlineNanos;
    }

    private static byte[] encode(byte[] message) {
        byte[] framed = new byte[CodedOutputStream.computeUInt32SizeNoTag(message.length) + message.length];
        CodedOutputStream output = CodedOutputStream.newInstance(framed);
        try {
            output.writeUInt32NoTag(message.length);
            output.writeRawBytes(message);
            output.checkNoSpaceLeft();
            return framed;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private void onEventLoop(Runnable action) {
        if (channel.eventLoop().isShuttingDown()) {
            action.run();
            return;
        }
        try {
            channel.eventLoop().execute(action);
        } catch (RejectedExecutionException e) {
            beginClose();
            action.run();
        }
    }

    private static void cancelTask(ScheduledFuture<?> task) {
        if (task != null) {
            task.cancel(false);
        }
    }
}
