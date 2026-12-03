package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;

import im.mondchat.biz.client.turms.TurmsAdminClient;
import im.mondchat.biz.config.TurmsProperties;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.ComponentScan;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.FilterType;

/** 四容器默认不提供 Turms 密钥/Admin 配置时，属性可绑定且旧客户端 bean 不创建。 */
class DefaultTurmsConfigurationTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withUserConfiguration(Config.class)
            .withPropertyValues("mondchat.turms.enabled=false", "mondchat.turms.jwt-secret-file=");

    @Test
    void 默认模式不创建TurmsAdminClient() {
        runner.run(context -> {
            assertThat(context).hasSingleBean(TurmsProperties.class);
            assertThat(context.getBean(TurmsProperties.class).enabled()).isFalse();
            assertThat(context).doesNotHaveBean(TurmsAdminClient.class);
        });
    }

    @Configuration(proxyBeanMethods = false)
    @EnableConfigurationProperties(TurmsProperties.class)
    @ComponentScan(basePackageClasses = TurmsAdminClient.class, useDefaultFilters = false,
            includeFilters = @ComponentScan.Filter(type = FilterType.ANNOTATION, classes = org.springframework.stereotype.Component.class))
    static class Config {
    }
}
