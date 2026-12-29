package im.mondchat.dispatch.service.connection;

import java.time.Duration;

public record ConnectionPolicy(
        String nodeId,
        String grpcTarget,
        Duration heartbeatInterval,
        Duration leaseTtl,
        Duration registrationTimeout,
        Duration cleanupTimeout,
        Duration unwritableTimeout,
        Duration typingFanoutWindow,
        int typingMaxDistinctPeers,
        int maxPendingBytes) {

    public int leaseTtlSeconds() {
        return (int) Math.ceil(leaseTtl.toMillis() / 1000.0);
    }

    public Duration idleTimeout() {
        return heartbeatInterval.multipliedBy(3);
    }
}
