package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** `mondchat.message.*`：PG 消息主链路的防重配置。 */
@ConfigurationProperties("mondchat.message")
public record MessageProperties(Duration dedupeTtl) {

    public MessageProperties {
        if (dedupeTtl == null || dedupeTtl.isNegative() || dedupeTtl.isZero()) {
            dedupeTtl = Duration.ofMinutes(10);
        }
    }
}
