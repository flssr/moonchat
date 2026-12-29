package im.mondchat.biz;

import com.redis.testcontainers.RedisContainer;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * 测试期的外部世界：真 PG、真 Redis。
 * 单例是为了让所有测试类共用一套容器（Spring 上下文因此能缓存）。
 */
final class TestStack {

    static final String LOGIN_JWT_SECRET = "test-login-jwt-secret-0123456789abcdef";
    static final String AGENT_KEY_PEPPER = "test-agent-key-pepper-0123456789abcdef";

    /** Small limits keep 429 tests cheap while leaving normal API scenarios below the cap. */
    static final int ACCOUNT_RATE_PER_MINUTE = 12;

    /** Per-conversation bucket stays smaller than the account bucket. */
    static final int CONVERSATION_RATE_PER_MINUTE = 8;

    /** 注销确认桶：覆盖成功与失败尝试，测试里限制为 2 次/分钟。 */
    static final int ACCOUNT_DELETION_RATE_PER_MINUTE = 2;

    /** 媒体上传签发/确认桶：生产默认 60，测试调到 6 便于验证连发通过与超限 429。 */
    static final int MEDIA_UPLOAD_RATE_PER_MINUTE = 6;

    /** Profile lookup bucket; production default is 60. */
    static final int ACCOUNT_PROFILE_RATE_PER_MINUTE = 3;

    static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(DockerImageName.parse("postgres:17-alpine"));
    static final RedisContainer REDIS = new RedisContainer(DockerImageName.parse("redis:8.0.3-alpine"));

    static {
        POSTGRES.start();
        REDIS.start();
    }

    private TestStack() {}

    static void register(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.data.redis.host", REDIS::getRedisHost);
        registry.add("spring.data.redis.port", REDIS::getRedisPort);
        registry.add("mondchat.auth.jwt-secret", () -> LOGIN_JWT_SECRET);
        registry.add("mondchat.agent.key-pepper", () -> AGENT_KEY_PEPPER);
        registry.add("mondchat.limit.account-per-minute", () -> Integer.toString(ACCOUNT_RATE_PER_MINUTE));
        registry.add("mondchat.limit.conversation-per-minute", () -> Integer.toString(CONVERSATION_RATE_PER_MINUTE));
        registry.add(
                "mondchat.limit.account-deletion-per-minute", () -> Integer.toString(ACCOUNT_DELETION_RATE_PER_MINUTE));
        registry.add("mondchat.limit.media-upload-per-minute", () -> Integer.toString(MEDIA_UPLOAD_RATE_PER_MINUTE));
        registry.add(
                "mondchat.limit.account-profile-per-minute", () -> Integer.toString(ACCOUNT_PROFILE_RATE_PER_MINUTE));
        // 测试期禁止启动时访问外部 OSS（即使宿主机存在旧环境变量），内置头像初始化由专用测试覆盖。
        registry.add("mondchat.oss.init-builtin-avatars", () -> "false");
        // 测试期强制使用日志模式发信、清空外部人机验证 AK/SK，保证不触碰外网。
        registry.add("mondchat.mail.mode", () -> "log");
        registry.add("mondchat.captcha.ak-id", () -> "");
        registry.add("mondchat.captcha.ak-secret", () -> "");
    }
}
