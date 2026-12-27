package im.mondchat.biz.config;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.oss.*`: private bucket connection and presigning configuration.
 *
 * <p>Credentials, bucket, and endpoint must come from deployment environment variables. When any of
 * them is missing the application still starts, and object storage endpoints return
 * `upstream_unavailable`.
 */
@ConfigurationProperties("mondchat.oss")
public record OssProperties(
        String accessKeyId,
        String accessKeySecret,
        String bucket,
        String endpoint,
        Duration uploadTtl,
        Boolean initBuiltinAvatars) {

    public OssProperties {
        bucket = isBlank(bucket) ? "" : bucket;
        endpoint = normalizeEndpoint(endpoint);
        uploadTtl =
                uploadTtl == null || uploadTtl.isNegative() || uploadTtl.isZero() ? Duration.ofMinutes(10) : uploadTtl;
        initBuiltinAvatars = initBuiltinAvatars == null ? Boolean.TRUE : initBuiltinAvatars;
    }

    public boolean shouldInitBuiltinAvatars() {
        return Boolean.TRUE.equals(initBuiltinAvatars);
    }

    public boolean configured() {
        return !isBlank(accessKeyId) && !isBlank(accessKeySecret) && !isBlank(bucket) && !isBlank(endpoint);
    }

    /** Accept region-only endpoints by prefixing `https://` and dropping trailing slashes for presigned URLs. */
    private static String normalizeEndpoint(String value) {
        if (isBlank(value)) {
            return "";
        }
        String endpoint = value.trim();
        if (!endpoint.startsWith("http://") && !endpoint.startsWith("https://")) {
            endpoint = "https://" + endpoint;
        }
        int schemeEnd = endpoint.indexOf("://") + 3;
        int end = endpoint.length();
        while (end > schemeEnd && endpoint.charAt(end - 1) == '/') {
            end--;
        }
        return endpoint.substring(0, end);
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
