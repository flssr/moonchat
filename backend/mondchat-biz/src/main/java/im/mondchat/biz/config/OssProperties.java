package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.oss.*`：私有 OSS 桶的连接与预签名配置。
 *
 * <p>AK/SK 只从环境变量读，没有默认值；桶名与地域有部署默认值。缺少 AK/SK 时应用照常启动，
 * 只有真正需要对象存储的接口返回 `upstream_unavailable`，本地开发不配 OSS 也能用其它功能。
 */
@ConfigurationProperties("mondchat.oss")
public record OssProperties(String accessKeyId, String accessKeySecret, String bucket, String endpoint,
        Duration uploadTtl, Boolean initBuiltinAvatars) {

    public OssProperties {
        bucket = isBlank(bucket) ? "moonchat-flssr" : bucket;
        endpoint = isBlank(endpoint) ? "https://oss-cn-beijing.aliyuncs.com" : endpoint;
        uploadTtl = uploadTtl == null || uploadTtl.isNegative() || uploadTtl.isZero()
                ? Duration.ofMinutes(10) : uploadTtl;
        initBuiltinAvatars = initBuiltinAvatars == null ? Boolean.TRUE : initBuiltinAvatars;
    }

    public boolean shouldInitBuiltinAvatars() {
        return Boolean.TRUE.equals(initBuiltinAvatars);
    }

    public boolean configured() {
        return !isBlank(accessKeyId) && !isBlank(accessKeySecret);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
