package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** `mondchat.message.*`：默认 PG 主链路；legacy 只用于显式兼容旧 Turms 客户端。 */
@ConfigurationProperties("mondchat.message")
public record MessageProperties(boolean pgEnabled, Duration dedupeTtl) {

    public MessageProperties {
        if (dedupeTtl == null || dedupeTtl.isNegative() || dedupeTtl.isZero()) {
            dedupeTtl = Duration.ofMinutes(10);
        }
    }
}
