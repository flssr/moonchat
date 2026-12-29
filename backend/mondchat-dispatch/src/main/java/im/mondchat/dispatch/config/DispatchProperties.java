package im.mondchat.dispatch.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties("mondchat")
public record DispatchProperties(
        Auth auth,
        String nodeId,
        String host,
        int wsPort,
        int grpcPort,
        String grpcTarget,
        Duration heartbeatInterval,
        Duration leaseTtl,
        Duration registrationTimeout,
        Duration cleanupTimeout,
        Duration unwritableTimeout,
        Duration shutdownTimeout,
        Duration typingFanoutWindow,
        int typingMaxDistinctPeers,
        int maxFrameBytes,
        int maxPushBytes,
        int maxPendingBytes,
        int maxTargets,
        int writeBufferLowBytes,
        int writeBufferHighBytes,
        int maxBatchRequests,
        int maxBatchBytes,
        int maxBatchTargets) {

    public DispatchProperties {
        if (auth == null || auth.jwtSecret() == null || auth.jwtSecret().isBlank()) {
            throw new IllegalArgumentException("mondchat.auth.jwt-secret must be explicitly configured");
        }
        if (auth.jwtSecret().getBytes(java.nio.charset.StandardCharsets.UTF_8).length < 32) {
            throw new IllegalArgumentException("mondchat.auth.jwt-secret must contain at least 32 bytes");
        }
        if (nodeId == null
                || nodeId.isBlank()
                || host == null
                || host.isBlank()
                || grpcTarget == null
                || grpcTarget.isBlank()) {
            throw new IllegalArgumentException("node-id, host and grpc-target must not be blank");
        }
        if (wsPort < 1 || wsPort > 65535 || grpcPort < 1 || grpcPort > 65535) {
            throw new IllegalArgumentException("invalid port");
        }
        if (leaseTtl == null
                || heartbeatInterval == null
                || !leaseTtl.isPositive()
                || !heartbeatInterval.isPositive()
                || heartbeatInterval.toMillis() > Integer.MAX_VALUE
                || leaseTtl.compareTo(heartbeatInterval.multipliedBy(3)) < 0) {
            throw new IllegalArgumentException("lease-ttl must be at least three positive heartbeat intervals");
        }
        if (maxFrameBytes < 1
                || maxPushBytes < 1
                || maxPushBytes > maxFrameBytes
                || maxPendingBytes < 1
                || maxTargets < 1
                || writeBufferLowBytes < 1
                || writeBufferHighBytes <= writeBufferLowBytes
                || maxBatchRequests < 1
                || maxBatchBytes < 1
                || maxBatchTargets < 1) {
            throw new IllegalArgumentException("invalid size or watermark configuration");
        }
        if (registrationTimeout == null
                || cleanupTimeout == null
                || unwritableTimeout == null
                || shutdownTimeout == null
                || registrationTimeout.isNegative()
                || cleanupTimeout.isNegative()
                || unwritableTimeout.isNegative()
                || shutdownTimeout.isNegative()) {
            throw new IllegalArgumentException("invalid timeout configuration");
        }
        if (typingFanoutWindow == null || !typingFanoutWindow.isPositive()) {
            throw new IllegalArgumentException("typing-fanout-window must be positive");
        }
        if (typingMaxDistinctPeers < 1) {
            throw new IllegalArgumentException("typing-max-distinct-peers must be positive");
        }
    }

    public record Auth(String jwtSecret, String issuer, String audience) {
        public Auth {
            if (issuer == null || issuer.isBlank() || audience == null || audience.isBlank()) {
                throw new IllegalArgumentException("JWT issuer and audience must not be blank");
            }
        }
    }
}
