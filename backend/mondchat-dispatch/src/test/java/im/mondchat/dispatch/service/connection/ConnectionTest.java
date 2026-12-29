package im.mondchat.dispatch.service.connection;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.dispatch.DispatchTestSupport;
import im.mondchat.dispatch.auth.JwtAuthenticator;
import im.mondchat.dispatch.repository.route.ConnectionRouteRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import org.junit.jupiter.api.Test;

class ConnectionTest {
    @Test
    void readyFrameIsFlushedBeforeStateBecomesReady() throws Exception {
        Fixture fixture = new Fixture();
        AtomicReference<Connection.Lifecycle> stateAtReadyWrite = new AtomicReference<>();
        fixture.transport.onReady = () -> stateAtReadyWrite.set(fixture.connection.lifecycle());

        fixture.authenticate();
        assertEquals(Connection.Lifecycle.REGISTERING, fixture.connection.lifecycle());
        CompletableFuture<Boolean> earlyPush = fixture.connection.push("42", new byte[] {1});
        fixture.executor.runAll();
        assertFalse(earlyPush.get(1, TimeUnit.SECONDS));
        assertTrue(fixture.transport.serverFrames.isEmpty());

        fixture.registration.complete(true);
        fixture.executor.runAll();

        assertEquals(Connection.Lifecycle.REGISTERING, stateAtReadyWrite.get());
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
        assertEquals(fixture.connection.connectionId().toString(), fixture.transport.readyConnectionId);
        assertEquals(100, fixture.transport.readyHeartbeatIntervalMs);
        assertEquals("42", fixture.connection.accountId());
    }

    @Test
    void duplicateAuthenticationAndHeartbeatBeforeReadyCloseConnection() {
        Fixture duplicate = new Fixture();
        duplicate.finishReady();

        duplicate.connection.authenticate(DispatchTestSupport.validToken());
        duplicate.executor.runAll();
        assertEquals(Connection.Lifecycle.CLOSED, duplicate.connection.lifecycle());
        assertSame(duplicate.connection, duplicate.removed.get());

        Fixture earlyHeartbeat = new Fixture();
        earlyHeartbeat.connection.heartbeat();
        earlyHeartbeat.executor.runAll();
        assertEquals(Connection.Lifecycle.CLOSED, earlyHeartbeat.connection.lifecycle());
    }

    @Test
    void pushKeepsPayloadOpaqueAndChecksExpectedAccount() throws Exception {
        Fixture fixture = new Fixture();
        fixture.finishReady();

        CompletableFuture<Boolean> wrongAccount = fixture.connection.push("43", new byte[] {1, 2, 3});
        fixture.executor.runAll();
        assertFalse(wrongAccount.get(1, TimeUnit.SECONDS));
        assertTrue(fixture.transport.serverFrames.isEmpty());

        byte[] opaque = new byte[] {0, (byte) 0xff, 7, 8};
        CompletableFuture<Boolean> accepted = fixture.connection.push("42", opaque);
        fixture.executor.runAll();
        assertTrue(accepted.get(1, TimeUnit.SECONDS));
        assertArrayEquals(opaque, fixture.transport.serverFrames.get(0));

        fixture.connection.heartbeat();
        assertEquals(1, fixture.transport.heartbeatAcks);
    }

    @Test
    void ephemeralPushSendsOpaquePayloadAndDropsWithoutClosingWhenUnwritable() throws Exception {
        Fixture fixture = new Fixture();
        fixture.finishReady();

        byte[] opaque = new byte[] {9, 8, 7};
        CompletableFuture<Boolean> accepted = fixture.connection.pushEphemeral("42", opaque);
        fixture.executor.runAll();
        assertTrue(accepted.get(1, TimeUnit.SECONDS));
        assertArrayEquals(opaque, fixture.transport.serverFrames.get(0));

        fixture.transport.writable = false;
        CompletableFuture<Boolean> dropped = fixture.connection.pushEphemeral("42", new byte[] {1});
        fixture.executor.runAll();
        assertFalse(dropped.get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());

        fixture.transport.writeResult = CompletableFuture.completedFuture(false);
        fixture.transport.writable = true;
        CompletableFuture<Boolean> failed = fixture.connection.pushEphemeral("42", new byte[] {2});
        fixture.executor.runAll();
        assertFalse(failed.get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
    }

    @Test
    void typingRateLimitAllowsOneFramePerInterval() {
        Fixture fixture = new Fixture();
        fixture.finishReady();

        assertTrue(fixture.connection.allowTyping("43"));
        assertFalse(fixture.connection.allowTyping("43"));
    }

    @Test
    void typingToSamePeerContinuesBeyondDistinctPeerCap() {
        MutableClock clock = new MutableClock();
        Fixture fixture = typingFixture(clock, Duration.ofSeconds(60), 2);
        fixture.finishReady();

        assertTrue(fixture.connection.allowTyping("43"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("43"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("43"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("44"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("43"));
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
    }

    @Test
    void typingDropsNewPeerBeyondDistinctPeerCapWithoutClosingConnection() {
        MutableClock clock = new MutableClock();
        Fixture fixture = typingFixture(clock, Duration.ofSeconds(60), 2);
        fixture.finishReady();

        assertTrue(fixture.connection.allowTyping("43"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("44"));
        clock.advance(Duration.ofSeconds(1));
        assertFalse(fixture.connection.allowTyping("45"));
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
        assertFalse(fixture.transport.closed);

        clock.advance(Duration.ofSeconds(1));
        assertFalse(fixture.connection.allowTyping("45"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("43"));
    }

    @Test
    void typingFanoutWindowExpiryAllowsNewDistinctPeers() {
        MutableClock clock = new MutableClock();
        Fixture fixture = typingFixture(clock, Duration.ofSeconds(10), 2);
        fixture.finishReady();

        assertTrue(fixture.connection.allowTyping("43"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("44"));
        clock.advance(Duration.ofSeconds(1));
        assertFalse(fixture.connection.allowTyping("45"));
        clock.advance(Duration.ofSeconds(7));
        assertFalse(fixture.connection.allowTyping("45"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("46"));
        clock.advance(Duration.ofSeconds(1));
        assertTrue(fixture.connection.allowTyping("47"));
        clock.advance(Duration.ofSeconds(1));
        assertFalse(fixture.connection.allowTyping("43"));
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());
    }

    @Test
    void rejectedOutboundWriteClosesConnection() throws Exception {
        Fixture fixture = new Fixture();
        fixture.finishReady();
        fixture.transport.writeResult = CompletableFuture.completedFuture(false);

        CompletableFuture<Boolean> write = fixture.connection.push("42", new byte[1024]);
        fixture.executor.runAll();

        assertFalse(write.get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void asynchronousWriteFailureClosesConnection() throws Exception {
        Fixture fixture = new Fixture();
        fixture.finishReady();
        fixture.transport.writeResult = new CompletableFuture<>();

        CompletableFuture<Boolean> write = fixture.connection.push("42", new byte[] {1});
        fixture.executor.runAll();
        fixture.transport.writeResult.complete(false);
        fixture.executor.runAll();

        assertFalse(write.get(1, TimeUnit.SECONDS));
        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void pendingBytesAboveLimitCloseConnection() throws Exception {
        Fixture fixture = new Fixture(
                DispatchTestSupport.validToken(),
                DispatchTestSupport.connectionPolicy(Duration.ofMillis(100), Duration.ofMillis(300), 64));
        fixture.finishReady();
        fixture.transport.pendingWriteBytes = 65;

        CompletableFuture<Boolean> write = fixture.connection.push("42", new byte[] {1});
        fixture.executor.runAll();
        assertTrue(write.get(1, TimeUnit.SECONDS));
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void renewalFailureClosesConnection() throws Exception {
        Fixture fixture = new Fixture();
        fixture.finishReady();
        when(fixture.routes.renew(any(), anyString(), anyInt(), any()))
                .thenReturn(CompletableFuture.completedFuture(false));

        fixture.executor.runScheduled();
        fixture.executor.runAll();
        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void closeWaitsForRegistrationSettleBeforeCleaningRoutes() {
        Fixture fixture = new Fixture();
        fixture.authenticate();

        fixture.connection.close();
        fixture.executor.runAll();
        verify(fixture.routes, never()).cleanup(any(), any(), any());

        fixture.registration.complete(false);
        fixture.executor.runAll();
        verify(fixture.routes).cleanup(any(), any(), any());
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void closeIsIdempotentAndRemovesTheConnectionOnce() {
        Fixture fixture = new Fixture();
        fixture.finishReady();

        fixture.connection.close();
        fixture.connection.close();
        fixture.executor.runAll();

        assertEquals(1, fixture.removedCount.get());
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void cleanupFailureStillMovesToClosed() throws Exception {
        Fixture fixture = new Fixture();
        when(fixture.routes.cleanup(any(), any(), any()))
                .thenReturn(CompletableFuture.failedFuture(new TimeoutException("redis")));
        fixture.finishReady();

        fixture.connection.close();
        fixture.executor.runAll();
        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void eventLoopRejectionCannotPublishReady() {
        Fixture fixture = new Fixture();
        when(fixture.routes.register(any(), anyInt(), any())).thenReturn(CompletableFuture.completedFuture(true));
        fixture.executor.reject = true;

        fixture.connection.authenticate(DispatchTestSupport.validToken());

        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
        assertTrue(fixture.connection.closed().isDone());
        verify(fixture.routes).cleanup(any(), any(), any());
        assertEquals(0, fixture.transport.readySends);
    }

    @Test
    void jwtExpiryAfterReadyClosesConnection() throws Exception {
        String shortLived = DispatchTestSupport.token(
                "42",
                DispatchTestSupport.ISSUER,
                DispatchTestSupport.AUDIENCE,
                Instant.now().plusSeconds(1));
        Fixture fixture = new Fixture(
                shortLived, DispatchTestSupport.connectionPolicy(Duration.ofSeconds(3), Duration.ofSeconds(10), 1024));
        when(fixture.routes.renew(any(), anyString(), anyInt(), any()))
                .thenReturn(CompletableFuture.completedFuture(true));
        fixture.finishReady();
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());

        Thread.sleep(1100);
        fixture.connection.heartbeat();
        fixture.executor.runAll();

        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void idleConnectionClosesAfterThreeHeartbeats() throws Exception {
        Fixture fixture = new Fixture(
                DispatchTestSupport.validToken(),
                DispatchTestSupport.connectionPolicy(Duration.ofMillis(500), Duration.ofSeconds(10), 1024));
        fixture.finishReady();

        Thread.sleep(1700);
        fixture.executor.runScheduled();
        fixture.executor.runAll();

        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    @Test
    void inboundFrameResetsIdleDeadline() throws Exception {
        Fixture fixture = new Fixture(
                DispatchTestSupport.validToken(),
                DispatchTestSupport.connectionPolicy(Duration.ofMillis(500), Duration.ofSeconds(10), 1024));
        fixture.finishReady();

        Thread.sleep(700);
        fixture.connection.onInboundFrame();
        Thread.sleep(700);
        fixture.executor.runScheduled();
        fixture.executor.runAll();
        assertEquals(Connection.Lifecycle.READY, fixture.connection.lifecycle());

        Thread.sleep(1000);
        fixture.executor.runScheduled();
        fixture.executor.runAll();

        fixture.connection.closed().get(1, TimeUnit.SECONDS);
        assertEquals(Connection.Lifecycle.CLOSED, fixture.connection.lifecycle());
    }

    private static final class Fixture {
        final FakeTransport transport = new FakeTransport();
        final FakeExecutor executor = new FakeExecutor();
        final ConnectionRouteRepository routes = mock(ConnectionRouteRepository.class);
        final CompletableFuture<Boolean> registration = new CompletableFuture<>();
        final AtomicReference<Connection> removed = new AtomicReference<>();
        final AtomicInteger removedCount = new AtomicInteger();
        final String token;
        final Connection connection;

        Fixture() {
            this(DispatchTestSupport.validToken(), DispatchTestSupport.connectionPolicy(), System::nanoTime);
        }

        Fixture(String token, ConnectionPolicy policy) {
            this(token, policy, System::nanoTime);
        }

        Fixture(String token, ConnectionPolicy policy, LongSupplier typingClock) {
            this.token = token;
            when(routes.register(any(), anyInt(), any())).thenReturn(registration);
            when(routes.renew(any(), any(), anyInt(), any())).thenReturn(CompletableFuture.completedFuture(true));
            when(routes.cleanup(any(), any(), any())).thenReturn(CompletableFuture.completedFuture(true));
            connection = new Connection(
                    UUID.randomUUID(),
                    policy,
                    new JwtAuthenticator(
                            DispatchTestSupport.SECRET, DispatchTestSupport.ISSUER, DispatchTestSupport.AUDIENCE),
                    routes,
                    () -> false,
                    transport,
                    executor,
                    connection -> {
                        removed.set(connection);
                        removedCount.incrementAndGet();
                    },
                    typingClock);
        }

        void authenticate() {
            connection.authenticate(token);
            executor.runAll();
        }

        void finishReady() {
            authenticate();
            registration.complete(true);
            executor.runAll();
            assertEquals(Connection.Lifecycle.READY, connection.lifecycle());
        }
    }

    private static Fixture typingFixture(MutableClock clock, Duration fanoutWindow, int maxDistinctPeers) {
        return new Fixture(
                DispatchTestSupport.validToken(),
                DispatchTestSupport.connectionPolicy(
                        Duration.ofSeconds(1), Duration.ofSeconds(10), 1024, fanoutWindow, maxDistinctPeers),
                clock);
    }

    private static final class MutableClock implements LongSupplier {
        private long nanos;

        @Override
        public long getAsLong() {
            return nanos;
        }

        void advance(Duration duration) {
            nanos += duration.toNanos();
        }
    }

    private static final class FakeTransport implements ConnectionTransport {
        final List<byte[]> serverFrames = new ArrayList<>();
        CompletableFuture<Boolean> readyResult = CompletableFuture.completedFuture(true);
        CompletableFuture<Boolean> writeResult = CompletableFuture.completedFuture(true);
        Consumer<Boolean> writabilityListener;
        Runnable onReady;
        String readyConnectionId;
        int readyHeartbeatIntervalMs;
        int readySends;
        int heartbeatAcks;
        boolean writable = true;
        long pendingWriteBytes;
        boolean closed;

        @Override
        public void onWritabilityChanged(Consumer<Boolean> listener) {
            writabilityListener = listener;
        }

        @Override
        public CompletableFuture<Boolean> sendReady(String connectionId, int heartbeatIntervalMs) {
            readySends++;
            readyConnectionId = connectionId;
            readyHeartbeatIntervalMs = heartbeatIntervalMs;
            if (onReady != null) {
                onReady.run();
            }
            return readyResult;
        }

        @Override
        public CompletableFuture<Boolean> sendHeartbeatAck() {
            heartbeatAcks++;
            return CompletableFuture.completedFuture(true);
        }

        @Override
        public CompletableFuture<Boolean> sendServerFrame(byte[] serverFrame) {
            serverFrames.add(serverFrame);
            return writeResult;
        }

        @Override
        public boolean isWritable() {
            return writable;
        }

        @Override
        public long pendingWriteBytes() {
            return pendingWriteBytes;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    private static final class FakeExecutor implements ConnectionExecutor {
        final Deque<Runnable> tasks = new ArrayDeque<>();
        final List<ScheduledTaskImpl> scheduled = new ArrayList<>();
        boolean reject;
        boolean shuttingDown;

        @Override
        public boolean isShuttingDown() {
            return shuttingDown;
        }

        @Override
        public void execute(Runnable task) {
            if (reject) {
                throw new RejectedExecutionException();
            }
            tasks.add(task);
        }

        @Override
        public ScheduledTask schedule(Runnable task, long delayNanos) {
            ScheduledTaskImpl scheduledTask = new ScheduledTaskImpl(task);
            scheduled.add(scheduledTask);
            return scheduledTask;
        }

        void runAll() {
            int guard = 0;
            while (!tasks.isEmpty() && guard++ < 10_000) {
                tasks.poll().run();
            }
        }

        void runScheduled() {
            List<ScheduledTaskImpl> snapshot = List.copyOf(scheduled);
            scheduled.clear();
            for (ScheduledTaskImpl task : snapshot) {
                if (!task.cancelled) {
                    task.task.run();
                }
            }
        }

        private static final class ScheduledTaskImpl implements ScheduledTask {
            final Runnable task;
            boolean cancelled;

            ScheduledTaskImpl(Runnable task) {
                this.task = task;
            }

            @Override
            public void cancel() {
                cancelled = true;
            }
        }
    }
}
