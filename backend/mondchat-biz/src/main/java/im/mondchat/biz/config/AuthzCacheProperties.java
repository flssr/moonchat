package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** `mondchat.authz-cache.*`：鉴权与授权正向缓存配置（Lease + Lua + 有界抖动自旋）。 */
@ConfigurationProperties("mondchat.authz-cache")
public record AuthzCacheProperties(
        Boolean enabled,
        Duration ttl,
        Duration leaseTtl,
        Integer spinMaxAttempts,
        Duration spinBaseWait,
        Duration spinJitterWait) {

    public AuthzCacheProperties {
        if (enabled == null) {
            enabled = true;
        }
        if (ttl == null || ttl.isNegative() || ttl.isZero()) {
            ttl = Duration.ofSeconds(30);
        }
        if (leaseTtl == null || leaseTtl.isNegative() || leaseTtl.isZero()) {
            leaseTtl = Duration.ofSeconds(5);
        }
        if (spinMaxAttempts == null || spinMaxAttempts < 0) {
            spinMaxAttempts = 3;
        }
        if (spinBaseWait == null || spinBaseWait.isNegative()) {
            spinBaseWait = Duration.ofMillis(15);
        }
        if (spinJitterWait == null || spinJitterWait.isNegative()) {
            spinJitterWait = Duration.ofMillis(15);
        }
    }

    public boolean isEnabled() {
        return Boolean.TRUE.equals(enabled);
    }
}
