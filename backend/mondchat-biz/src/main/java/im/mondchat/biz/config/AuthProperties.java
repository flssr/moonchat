package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** `mondchat.auth.*`：登录 JWT 自签自验用的密钥、时长与 Dispatch 校验的发行方/受众。 */
@ConfigurationProperties("mondchat.auth")
public record AuthProperties(String jwtSecret, Duration loginTokenTtl, String issuer, String audience) {

    public AuthProperties {
        issuer = issuer == null || issuer.isBlank() ? "mondchat" : issuer;
        audience = audience == null || audience.isBlank() ? "mondchat-client" : audience;
    }
}
