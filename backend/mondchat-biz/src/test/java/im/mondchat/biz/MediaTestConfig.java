package im.mondchat.biz;

import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/** 媒体接口测试统一换成内存对象存储，避免 CI 依赖真实 OSS 凭证或网络。 */
@TestConfiguration
public class MediaTestConfig {

    @Bean
    @Primary
    FakeObjectStorage fakeObjectStorage() {
        return new FakeObjectStorage();
    }
}
