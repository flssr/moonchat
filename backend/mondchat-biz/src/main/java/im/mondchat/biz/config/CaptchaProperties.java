package im.mondchat.biz.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * `mondchat.captcha.*`：阿里云验证码 2.0 接入配置。
 *
 * <p>AK/SK 与场景配置缺省时应用照常启动，仅发码与取配置接口返回 `503 captcha_unavailable`；
 * 密钥字段不输出到 `toString()`，避免误进日志。
 */
@ConfigurationProperties("mondchat.captcha")
public record CaptchaProperties(
        String prefix, String ekey, String sceneId, String akId, String akSecret, String region, String endpoint) {

    public CaptchaProperties {
        prefix = trimToEmpty(prefix);
        ekey = trimToEmpty(ekey);
        sceneId = trimToEmpty(sceneId);
        akId = trimToEmpty(akId);
        akSecret = trimToEmpty(akSecret);
        region = isBlank(region) ? "cn" : region.trim();
        endpoint = normalizeEndpoint(endpoint);
    }

    /** 客户端初始化与服务端 `VerifyIntelligentCaptcha` 校验所需的最小完备配置。 */
    public boolean configured() {
        return !isBlank(prefix) && !isBlank(sceneId) && !isBlank(akId) && !isBlank(akSecret);
    }

    @Override
    public String toString() {
        return "CaptchaProperties[prefix=" + prefix + ", sceneId=" + sceneId + ", region=" + region + ", endpoint="
                + endpoint + ", configured=" + configured() + "]";
    }

    private static String normalizeEndpoint(String value) {
        if (isBlank(value)) {
            return "captcha.cn-shanghai.aliyuncs.com";
        }
        String normalized = value.trim();
        if (normalized.startsWith("https://")) {
            normalized = normalized.substring("https://".length());
        } else if (normalized.startsWith("http://")) {
            normalized = normalized.substring("http://".length());
        }
        while (normalized.endsWith("/")) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        return normalized.isEmpty() ? "captcha.cn-shanghai.aliyuncs.com" : normalized;
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
