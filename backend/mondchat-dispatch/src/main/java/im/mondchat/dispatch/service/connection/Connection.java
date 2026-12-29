package im.mondchat.dispatch.service.connection;

import im.mondchat.dispatch.auth.JwtAuthenticator;
import im.mondchat.dispatch.repository.route.ConnectionRoute;
import im.mondchat.dispatch.repository.route.ConnectionRouteRepository;
import im.mondchat.dispatch.service.NodeState;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class Connection {
    private static final Logger log = LoggerFactory.getLogger(Connection.class);
    private static final long TYPING_INTERVAL_NANOS = Duration.ofSeconds(1).toNanos();

    public enum Lifecycle {
        AUTHENTICATING,
        REGISTERING,
        READY,
        CLOSING,
        CLOSED
    }

    private final UUID connectionId;
    private final ConnectionPolicy policy;
    private final JwtAuthenticator jwt;
    private final ConnectionRouteRepository routes;
    private final NodeState nodeState;
    private final ConnectionTransport transport;
    private final ConnectionExecutor executor;
    private final Consumer<Connection> removed;
    private final LongSupplier typingClock;
    private final long typingFanoutWindowNanos;
    private final int typingMaxDistinctPeers;

    private final AtomicReference<Lifecycle> lifecycle = new AtomicReference<>(Lifecycle.AUTHENTICATING);
    private final CompletableFuture<Void> registrationSettled = new CompletableFuture<>();
    private final CompletableFuture<Void> closed = new CompletableFuture<>();
    private final AtomicBoolean cleanupStarted = new AtomicBoolean();

    private volatile String accountId;
    private volatile boolean registering;
    private volatile Instant jwtExpiresAt;
    private volatile long leaseDeadlineNanos;
    private volatile long lastInboundNanos;
    private volatile ConnectionExecutor.ScheduledTask renewalTask;
    private volatile ConnectionExecutor.ScheduledTask leaseDeadlineTask;
    private volatile ConnectionExecutor.ScheduledTask unwritableTask;
    private volatile ConnectionExecutor.ScheduledTask idleTask;
    private volatile long lastTypingNanos;
    private long typingWindowStartNanos = Long.MIN_VALUE;
    private final Set<String> typingPeers = new HashSet<>();

    Connection(
            UUID connectionId,
            ConnectionPolicy policy,
            JwtAuthenticator jwt,
            ConnectionRouteRepository routes,
            NodeState nodeState,
            ConnectionTransport transport,
            ConnectionExecutor executor,
            Consumer<Connection> removed) {
        this(connectionId, policy, jwt, routes, nodeState, transport, executor, removed, System::nanoTime);
    }

    Connection(
            UUID connectionId,
            ConnectionPolicy policy,
            JwtAuthenticator jwt,
            ConnectionRouteRepository routes,
            NodeState nodeState,
            ConnectionTransport transport,
            ConnectionExecutor executor,
            Consumer<Connection> removed,
            LongSupplier typingClock) {
        this.connectionId = connectionId;
        this.policy = policy;
        this.jwt = jwt;
        this.routes = routes;
        this.nodeState = nodeState;
        this.transport = transport;
        this.executor = executor;
        this.removed = removed;
        this.typingClock = typingClock;
        this.typingFanoutWindowNanos = policy.typingFanoutWindow().toNanos();
        this.typingMaxDistinctPeers = policy.typingMaxDistinctPeers();
        this.lastTypingNanos = typingClock.getAsLong() - TYPING_INTERVAL_NANOS;
        transport.onWritabilityChanged(this::writabilityChanged);
        if (!transport.isWritable()) {
            startUnwritableTimer();
        }
        lastInboundNanos = System.nanoTime();
    }

    public UUID connectionId() {
        return connectionId;
    }

    public String nodeId() {
        return policy.nodeId();
    }

    public String accountId() {
        return accountId;
    }

    public Lifecycle lifecycle() {
        return lifecycle.get();
    }

    public CompletableFuture<Void> closed() {
        return closed;
    }

    boolean isReadyFor(String expectedAccountId) {
        return lifecycle.get() == Lifecycle.READY && expectedAccountId != null && expectedAccountId.equals(accountId);
    }

    public void authenticate(String token) {
        if (lifecycle.get() != Lifecycle.AUTHENTICATING || nodeState.draining()) {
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
        ConnectionRoute route = new ConnectionRoute(connectionId, account.id(), policy.nodeId(), policy.grpcTarget());
        routes.register(route, policy.leaseTtlSeconds(), policy.registrationTimeout())
                .whenComplete((registered, error) -> onExecutor(() -> registrationFinished(registered, error)));
    }

    /** 输入状态是纯提示：不可写、执行器拒绝或写失败都只丢弃，不因此关闭聊天连接。 */
    public CompletableFuture<Boolean> pushEphemeral(String expectedAccountId, byte[] serverFrame) {
        CompletableFuture<Boolean> result = new CompletableFuture<>();
        if (executor.isShuttingDown()) {
            result.complete(false);
            return result;
        }
        try {
            executor.execute(() -> {
                if (!isReadyFor(expectedAccountId) || !transport.isWritable()) {
                    result.complete(false);
                    return;
                }
                try {
                    transport
                            .sendServerFrame(serverFrame)
                            .whenComplete((sent, error) -> onExecutor(() -> ephemeralFinished(result, sent, error)));
                } catch (RuntimeException e) {
                    result.complete(false);
                }
            });
        } catch (RejectedExecutionException e) {
            result.complete(false);
        }
        return result;
    }

    public boolean allowTyping() {
        return consumeTypingSlot(typingClock.getAsLong());
    }

    public boolean allowTyping(String peerAccountId) {
        if (peerAccountId == null) {
            return false;
        }
        long now = typingClock.getAsLong();
        if (!consumeTypingSlot(now)) {
            return false;
        }
        if (typingWindowStartNanos == Long.MIN_VALUE || now - typingWindowStartNanos >= typingFanoutWindowNanos) {
            typingPeers.clear();
            typingWindowStartNanos = now;
        }
        if (typingPeers.contains(peerAccountId)) {
            return true;
        }
        if (typingPeers.size() >= typingMaxDistinctPeers) {
            return false;
        }
        typingPeers.add(peerAccountId);
        return true;
    }

    private boolean consumeTypingSlot(long now) {
        if (lifecycle.get() != Lifecycle.READY) {
            return false;
        }
        if (now - lastTypingNanos < TYPING_INTERVAL_NANOS) {
            return false;
        }
        lastTypingNanos = now;
        return true;
    }

    public CompletableFuture<Boolean> push(String expectedAccountId, byte[] serverFrame) {
        CompletableFuture<Boolean> result = new CompletableFuture<>();
        if (executor.isShuttingDown()) {
            result.complete(false);
            close();
            return result;
        }
        try {
            executor.execute(() -> {
                if (!isReadyFor(expectedAccountId)) {
                    result.complete(false);
                    return;
                }
                if (!transport.isWritable()) {
                    result.complete(false);
                    close();
                    return;
                }
                try {
                    transport
                            .sendServerFrame(serverFrame)
                            .whenComplete((sent, error) -> onExecutor(() -> pushFinished(result, sent, error)));
                    enforcePendingBytes();
                } catch (RuntimeException e) {
                    result.complete(false);
                    close();
                }
            });
        } catch (RejectedExecutionException e) {
            result.complete(false);
        }
        return result;
    }

    public void heartbeat() {
        if (lifecycle.get() != Lifecycle.READY || jwtExpired()) {
            close();
            return;
        }
        try {
            transport.sendHeartbeatAck().whenComplete((sent, error) -> {
                if (error != null || !Boolean.TRUE.equals(sent)) {
                    log.warn("WS heartbeat write failed, closing connection {}: {}", connectionId, error);
                    close();
                }
            });
            enforcePendingBytes();
        } catch (RuntimeException e) {
            close();
        }
    }

    public void onInboundFrame() {
        lastInboundNanos = System.nanoTime();
    }

    public void close() {
        if (executor.isShuttingDown()) {
            beginClose();
            return;
        }
        try {
            executor.execute(this::beginClose);
        } catch (RejectedExecutionException e) {
            beginClose();
        }
    }

    private void registrationFinished(Boolean registered, Throwable error) {
        registrationSettled.complete(null);
        if (error != null
                || !Boolean.TRUE.equals(registered)
                || lifecycle.get() != Lifecycle.REGISTERING
                || nodeState.draining()
                || jwtExpired()) {
            close();
            return;
        }
        leaseDeadlineNanos = System.nanoTime() + policy.leaseTtl().toNanos();
        int heartbeatIntervalMs = (int) policy.heartbeatInterval().toMillis();
        transport
                .sendReady(connectionId.toString(), heartbeatIntervalMs)
                .whenComplete((sent, sendError) ->
                        onExecutor(() -> readyWritten(sendError == null && Boolean.TRUE.equals(sent))));
    }

    private void readyWritten(boolean success) {
        if (!success
                || lifecycle.get() != Lifecycle.REGISTERING
                || nodeState.draining()
                || jwtExpired()
                || leaseExpired()) {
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
            scheduleIdleCheck();
        }
    }

    private void ephemeralFinished(CompletableFuture<Boolean> result, Boolean sent, Throwable error) {
        if (error != null || !Boolean.TRUE.equals(sent)) {
            log.debug("WS typing write dropped, connection {}: {}", connectionId, error);
        }
        result.complete(error == null && Boolean.TRUE.equals(sent));
    }

    private void pushFinished(CompletableFuture<Boolean> result, Boolean sent, Throwable error) {
        if (error != null || !Boolean.TRUE.equals(sent)) {
            log.warn("WS write failed, closing connection {}: {}", connectionId, error);
            close();
            result.complete(false);
        } else {
            result.complete(true);
        }
    }

    private void scheduleRenewal() {
        long delay = Math.max(1, policy.leaseTtl().toNanos() / 2);
        renewalTask = executor.schedule(this::renew, delay);
    }

    private void scheduleLeaseDeadline() {
        cancelTask(leaseDeadlineTask);
        long delay = Math.max(1, leaseDeadlineNanos - System.nanoTime());
        leaseDeadlineTask = executor.schedule(this::enforceLeaseDeadline, delay);
    }

    private void scheduleIdleCheck() {
        idleTask = executor.schedule(
                this::enforceIdleDeadline, policy.idleTimeout().toNanos());
    }

    private void enforceIdleDeadline() {
        Lifecycle current = lifecycle.get();
        if (current == Lifecycle.CLOSING || current == Lifecycle.CLOSED) {
            return;
        }
        long remaining = policy.idleTimeout().toNanos() - (System.nanoTime() - lastInboundNanos);
        if (remaining <= 0) {
            log.info("WS idle timeout, closing connection {} account={}", connectionId, accountId);
            close();
            return;
        }
        idleTask = executor.schedule(this::enforceIdleDeadline, remaining);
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
        routes.renew(
                        connectionId,
                        accountId,
                        policy.leaseTtlSeconds(),
                        policy.leaseTtl().dividedBy(4))
                .whenComplete((renewed, error) -> onExecutor(() -> renewalFinished(renewed, error, previousDeadline)));
    }

    private void renewalFinished(Boolean renewed, Throwable error, long previousDeadline) {
        if (error != null || !Boolean.TRUE.equals(renewed) || lifecycle.get() != Lifecycle.READY || jwtExpired()) {
            close();
            return;
        }
        if (System.nanoTime() >= previousDeadline) {
            close();
            return;
        }
        leaseDeadlineNanos = System.nanoTime() + policy.leaseTtl().toNanos();
        scheduleLeaseDeadline();
        scheduleRenewal();
    }

    private void beginClose() {
        Lifecycle previous = lifecycle.get();
        if (previous == Lifecycle.CLOSING
                || previous == Lifecycle.CLOSED
                || !lifecycle.compareAndSet(previous, Lifecycle.CLOSING)) {
            return;
        }
        cancelTask(renewalTask);
        cancelTask(leaseDeadlineTask);
        cancelTask(unwritableTask);
        cancelTask(idleTask);
        removed.accept(this);
        transport.close();
        if (!registering) {
            registrationSettled.complete(null);
        }
        if (registrationSettled.isDone()) {
            startCleanup();
        } else {
            registrationSettled
                    .orTimeout(policy.registrationTimeout().toMillis(), TimeUnit.MILLISECONDS)
                    .whenComplete((ignored, error) -> onExecutor(this::startCleanup));
        }
    }

    private void startCleanup() {
        if (cleanupStarted.compareAndSet(false, true)) {
            routes.cleanup(connectionId, accountId, policy.cleanupTimeout())
                    .whenComplete((ignored, error) -> onExecutor(() -> {
                        lifecycle.set(Lifecycle.CLOSED);
                        closed.complete(null);
                    }));
        }
    }

    private void writabilityChanged(boolean writable) {
        if (writable) {
            cancelUnwritableTimer();
        } else {
            startUnwritableTimer();
        }
    }

    private void startUnwritableTimer() {
        if (lifecycle.get() == Lifecycle.CLOSING || lifecycle.get() == Lifecycle.CLOSED || unwritableTask != null) {
            return;
        }
        unwritableTask =
                executor.schedule(this::close, policy.unwritableTimeout().toNanos());
    }

    private void cancelUnwritableTimer() {
        cancelTask(unwritableTask);
        unwritableTask = null;
    }

    private void enforcePendingBytes() {
        if (transport.pendingWriteBytes() > policy.maxPendingBytes()) {
            close();
        }
    }

    private boolean jwtExpired() {
        return jwtExpiresAt == null || !jwtExpiresAt.isAfter(Instant.now());
    }

    private boolean leaseExpired() {
        return System.nanoTime() >= leaseDeadlineNanos;
    }

    private void onExecutor(Runnable action) {
        if (executor.isShuttingDown()) {
            action.run();
            return;
        }
        try {
            executor.execute(action);
        } catch (RejectedExecutionException e) {
            beginClose();
            action.run();
        }
    }

    private static void cancelTask(ConnectionExecutor.ScheduledTask task) {
        if (task != null) {
            task.cancel();
        }
    }
}
