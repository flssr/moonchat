package im.mondchat.biz.config;

import java.time.Duration;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** `mondchat.dispatch.*`：提交后通知的有界执行与内部 gRPC 目标。 */
@ConfigurationProperties("mondchat.dispatch")
public record DispatchProperties(
        List<String> targets, String gatewayUrl, int poolSize, int queueCapacity, Duration timeout, int maxChannels) {

    public DispatchProperties {
        targets = targets == null ? List.of() : List.copyOf(targets);
        gatewayUrl = gatewayUrl == null || gatewayUrl.isBlank() ? "ws://localhost:10510/im" : gatewayUrl;
        poolSize = poolSize > 0 ? poolSize : 2;
        queueCapacity = queueCapacity > 0 ? queueCapacity : 256;
        timeout = timeout == null || timeout.isNegative() || timeout.isZero() ? Duration.ofSeconds(2) : timeout;
        maxChannels = maxChannels > 0 ? maxChannels : 16;
    }
}
