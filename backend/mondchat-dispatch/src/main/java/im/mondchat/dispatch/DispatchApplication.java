package im.mondchat.dispatch;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

@SpringBootApplication
@EnableConfigurationProperties(DispatchProperties.class)
public class DispatchApplication {
    public static void main(String[] args) {
        SpringApplication.run(DispatchApplication.class, args);
    }

    @Bean
    DispatchRuntime dispatchRuntime(DispatchProperties properties, StringRedisTemplate redis,
            RedisConnectionFactory redisConnectionFactory) {
        return new DispatchRuntime(properties, redis, redisConnectionFactory);
    }
}
