package im.mondchat.biz.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.agent.*`：agent 账号密钥的 HMAC pepper。
 * 与登录 JWT 密钥是两把独立 secret（docs/truth/backend/persistence.md）。
 */
@ConfigurationProperties("mondchat.agent")
public record AgentProperties(String keyPepper) {
}
