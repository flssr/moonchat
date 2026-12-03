package im.mondchat.dispatch;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.common.ws.Authenticate;
import im.mondchat.common.ws.ClientFrame;
import im.mondchat.common.ws.Heartbeat;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelOutboundHandlerAdapter;
import io.netty.channel.ChannelOutboundBuffer;
import io.netty.channel.ChannelPipeline;
import io.netty.channel.Channel.Unsafe;
import io.netty.channel.ChannelPromise;
import io.netty.channel.EventLoop;
import io.netty.channel.embedded.EmbeddedChannel;
import io.netty.handler.codec.http.websocketx.BinaryWebSocketFrame;
import io.netty.util.ReferenceCountUtil;
import io.netty.util.concurrent.GenericFutureListener;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class ConnectionTest {
    @Test
    void readyFrameIsFlushedBeforeStateBecomesReady() throws Exception {
        Fixture fixture = new Fixture();
        AtomicReference<Connection.Lifecycle> stateAtReadyWrite = new AtomicReference<>();
        fixture.channel.pipeline().addLast(new ChannelOutboundHandlerAdapter() {
            @Override
            public void write(ChannelHandlerContext ctx, Object msg, ChannelPromise promise) throws Exception {
                stateAtReadyWrite.compareAndSet(null, fixture.connection.lifecycle());
                super.write(ctx, msg, promise);
            }
        });

        fixture.authenticate();
        assertEquals(Connection.Lifecycle.REGISTERING, fixture.connection.lifecycle());
        CompletableFuture<Boolean> earlyPush = fixture.connection.push("42", new byte[]{1});
        fixture.drain();
        assertFalse(earlyPush.get(1, TimeUnit.SECONDS));
        assertNull(fixture.channel.readOutbound());

        fixture.registration.complete(true);
        fixture.drain();

        assertEquals(Connection.Lifecycle.REGISTERING, stateAtReadyWrite.get());
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
        var ready = DispatchTestSupport.serverFrame(fixture.readFrame()).getReady();
        assertEquals(fixture.connection.connectionId().toString(), ready.getConnectionId());
        assertEquals(100, ready.getHeartbeatIntervalMs());
        assertEquals("42", fixture.connection.accountId());
    }

    @Test
    void duplicateAuthenticationAndHeartbeatBeforeReadyCloseConnection() {
        Fixture duplicate = new Fixture();
        duplicate.authenticate();
        duplicate.registration.complete(true);
        duplicate.drain();
        duplicate.readFrame();

        duplicate.connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(authFrame()))));
        duplicate.drain();
        assertEquals(Connection.Lifecycle.CLOSED, duplicate.connection.lifecycle());

        Fixture earlyHeartbeat = new Fixture();
        earlyHeartbeat.connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(ClientFrame.newBuilder().setHeartbeat(Heartbeat.newBuilder()).build()))));
        earlyHeartbeat.drain();
        assertEquals(Connection.Lifecycle.CLOSED, earlyHeartbeat.connection.lifecycle());
    }

    @Test
    void malformedLengthPrefixClosesWithoutRegistering() {
        Fixture fixture = new Fixture();
        fixture.connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(new byte[]{5, 1})));
        fixture.drain();
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
        verify(fixture.routes, never()).register(any(), anyString(), anyString(), anyString(), anyInt(), any());
    }

    @Test
    void pushKeepsPayloadOpaqueAndChecksExpectedAccount() throws Exception {
        Fixture fixture = new Fixture();
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();
        fixture.readFrame();

        CompletableFuture<Boolean> wrongAccount = fixture.connection.push("43", new byte[]{1, 2, 3});
        fixture.drain();
        assertFalse(wrongAccount.get(1, TimeUnit.SECONDS));
        assertNull(fixture.channel.readOutbound());

        byte[] opaque = new byte[]{0, (byte) 0xff, 7, 8};
        CompletableFuture<Boolean> accepted = fixture.connection.push("42", opaque);
        fixture.drain();
        assertTrue(accepted.get(1, TimeUnit.SECONDS));
        assertArrayEquals(DispatchTestSupport.encode(opaque), fixture.readFrame());

        fixture.connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(ClientFrame.newBuilder().setHeartbeat(Heartbeat.newBuilder()).build()))));
        assertTrue(DispatchTestSupport.serverFrame(fixture.readFrame()).hasHeartbeatAck());
    }

    @Test
    void oversizedOutboundFrameClosesInsteadOfWriting() throws Exception {
        Fixture fixture = new Fixture();
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();
        fixture.readFrame();

        CompletableFuture<Boolean> write = fixture.connection.push("42", new byte[1024]);
        fixture.drain();
        assertFalse(write.get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
        assertNull(fixture.channel.readOutbound());
    }

    @Test
    void asynchronousWriteFailureClosesConnection() throws Exception {
        Fixture fixture = new Fixture();
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();
        fixture.readFrame();
        fixture.channel.close();
        fixture.drain();

        CompletableFuture<Boolean> write = fixture.connection.push("42", new byte[]{1});
        fixture.drain();
        assertFalse(write.get(1, TimeUnit.SECONDS));
        fixture.drain();
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void pendingBytesAboveLimitCloseConnection() throws Exception {
        RedisRoutes routes = mock(RedisRoutes.class);
        when(routes.register(any(), eq("42"), eq("node-a"), eq("node-a:10511"), anyInt(), any()))
                .thenReturn(CompletableFuture.completedFuture(true));
        when(routes.cleanup(any(), eq("42"), any())).thenReturn(CompletableFuture.completedFuture(true));
        Channel channel = mock(Channel.class);
        EventLoop eventLoop = mock(EventLoop.class);
        Unsafe unsafe = mock(Unsafe.class);
        ChannelOutboundBuffer outbound = mock(ChannelOutboundBuffer.class);
        when(channel.pipeline()).thenReturn(mock(ChannelPipeline.class));
        when(channel.isWritable()).thenReturn(true);
        when(channel.eventLoop()).thenReturn(eventLoop);
        when(channel.unsafe()).thenReturn(unsafe);
        when(unsafe.outboundBuffer()).thenReturn(outbound);
        when(outbound.totalPendingWriteBytes()).thenReturn(65L);
        doAnswer(invocation -> {
            invocation.getArgument(0, Runnable.class).run();
            return null;
        }).when(eventLoop).execute(any(Runnable.class));
        ChannelFuture write = mock(ChannelFuture.class);
        when(write.isSuccess()).thenReturn(true);
        doAnswer(invocation -> {
            invocation.getArgument(0, ChannelFutureListener.class).operationComplete(write);
            return write;
        }).when(write).addListener(any(GenericFutureListener.class));
        when(channel.writeAndFlush(any())).thenReturn(write);

        Connection connection = new Connection(UUID.randomUUID(), "node-a", channel,
                DispatchTestSupport.properties(Duration.ofMillis(100), Duration.ofMillis(300), 64),
                routes, new JwtAuthenticator(DispatchTestSupport.SECRET), () -> false, ignored -> { });
        connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(authFrame()))));

        assertEquals(Connection.Lifecycle.READY, connection.lifecycle());
        assertTrue(connection.push("42", new byte[]{1}).get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.CLOSED, connection.lifecycle());
    }

    @Test
    void renewalFailureClosesConnection() throws Exception {
        Fixture fixture = new Fixture();
        when(fixture.routes.renew(any(), eq("42"), anyInt(), any())).thenReturn(CompletableFuture.completedFuture(false));
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();
        fixture.readFrame();

        fixture.channel.advanceTimeBy(200, TimeUnit.MILLISECONDS);
        fixture.channel.runScheduledPendingTasks();
        fixture.drain();
        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void cleanupFailureStillMovesToClosed() throws Exception {
        Fixture fixture = new Fixture();
        when(fixture.routes.cleanup(any(), eq("42"), any()))
                .thenReturn(CompletableFuture.failedFuture(new TimeoutException("redis")));
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();

        fixture.connection.close();
        fixture.drain();
        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void eventLoopRejectionCannotPublishReady() {
        RedisRoutes routes = mock(RedisRoutes.class);
        CompletableFuture<Boolean> registration = new CompletableFuture<>();
        when(routes.register(any(), anyString(), anyString(), anyString(), anyInt(), any()))
                .thenReturn(registration);
        when(routes.cleanup(any(), anyString(), any())).thenReturn(CompletableFuture.completedFuture(true));
        Channel channel = mock(Channel.class);
        EventLoop eventLoop = mock(EventLoop.class);
        when(channel.pipeline()).thenReturn(mock(io.netty.channel.ChannelPipeline.class));
        when(channel.eventLoop()).thenReturn(eventLoop);
        doThrow(new RejectedExecutionException()).when(eventLoop).execute(any(Runnable.class));
        Connection connection = new Connection(UUID.randomUUID(), "node", channel,
                DispatchTestSupport.properties(), routes, new JwtAuthenticator(DispatchTestSupport.SECRET),
                () -> false, ignored -> { });

        connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(authFrame()))));
        registration.complete(true);

        assertEquals(Connection.Lifecycle.CLOSED, connection.lifecycle());
        assertTrue(connection.closed().isDone());
        verify(routes).cleanup(any(), eq("42"), any());
        verify(channel, never()).writeAndFlush(any(ByteBuf.class));
    }

    @Test
    void jwtExpiryAfterReadyClosesConnection() throws Exception {
        String shortLived = DispatchTestSupport.token("42", DispatchTestSupport.ISSUER,
                DispatchTestSupport.AUDIENCE, Instant.now().plusSeconds(1));
        Fixture fixture = new Fixture(shortLived,
                DispatchTestSupport.properties(Duration.ofSeconds(3), Duration.ofSeconds(10), 1024));
        when(fixture.routes.renew(any(), eq("42"), anyInt(), any()))
                .thenReturn(CompletableFuture.completedFuture(true));
        fixture.authenticate();
        fixture.registration.complete(true);
        fixture.drain();
        fixture.readFrame();
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());

        Thread.sleep(1100);
        fixture.connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                DispatchTestSupport.frame(ClientFrame.newBuilder().setHeartbeat(Heartbeat.newBuilder()).build()))));
        fixture.drain();

        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    private static ClientFrame authFrame() {
        return authFrame(DispatchTestSupport.validToken());
    }

    private static ClientFrame authFrame(String token) {
        return ClientFrame.newBuilder()
                .setAuthenticate(Authenticate.newBuilder().setJwt(token))
                .build();
    }

    private static final class Fixture {
        final EmbeddedChannel channel = new EmbeddedChannel();
        final RedisRoutes routes = mock(RedisRoutes.class);
        final CompletableFuture<Boolean> registration = new CompletableFuture<>();
        final String token;
        final DispatchProperties properties;
        final Connection connection;

        Fixture() {
            this(DispatchTestSupport.validToken(), DispatchTestSupport.properties());
        }

        Fixture(String token, DispatchProperties properties) {
            this.token = token;
            this.properties = properties;
            when(routes.register(any(), eq("42"), eq("node-a"), eq("node-a:10511"), anyInt(), any()))
                    .thenReturn(registration);
            when(routes.cleanup(any(), eq("42"), any())).thenReturn(CompletableFuture.completedFuture(true));
            connection = new Connection(UUID.randomUUID(), "node-a", channel, properties, routes,
                    new JwtAuthenticator(DispatchTestSupport.SECRET), () -> false, ignored -> { });
        }

        void authenticate() {
            connection.onFrame(new BinaryWebSocketFrame(Unpooled.wrappedBuffer(
                    DispatchTestSupport.frame(authFrame(token)))));
            drain();
        }

        void drain() {
            channel.runPendingTasks();
            channel.runPendingTasks();
        }

        byte[] readFrame() {
            BinaryWebSocketFrame frame = channel.readOutbound();
            if (frame == null) {
                return null;
            }
            try {
                byte[] bytes = new byte[frame.content().readableBytes()];
                frame.content().getBytes(frame.content().readerIndex(), bytes);
                return bytes;
            } finally {
                ReferenceCountUtil.release(frame);
            }
        }
    }
}
