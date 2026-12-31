package im.mondchat.biz.service.media.impl;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.OssProperties;
import im.mondchat.biz.service.media.ObjectStorage;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** 预签名是纯本地计算：这里验证参数、过期时间与内容类型确实参与签名，不访问网络。 */
class OssObjectStorageTest {

    private static OssProperties properties() {
        return new OssProperties(
                "test-access-key",
                "test-access-secret",
                "example-bucket",
                "https://oss.example.com",
                Duration.ofMinutes(10),
                false);
    }

    @Test
    void 预签名PUT带签名参数且内容类型参与签名() {
        OssObjectStorage storage = new OssObjectStorage(properties());
        try {
            ObjectStorage.PresignedUpload png = storage.presignPut("avatars/1/a.png", "image/png");
            ObjectStorage.PresignedUpload webp = storage.presignPut("avatars/1/a.png", "image/webp");

            assertThat(png.url())
                    .contains("OSSAccessKeyId=test-access-key")
                    .contains("Expires=")
                    .contains("Signature=");
            assertThat(png.url()).isNotEqualTo(webp.url());
            assertThat(png.expiresAt()).isAfter(Instant.now());
        } finally {
            storage.shutdown();
        }
    }

    @Test
    void 没配AKSK时签名直接回upstream_unavailable() {
        OssObjectStorage storage = new OssObjectStorage(
                new OssProperties("", "", "bucket", "https://oss.example.com", Duration.ofMinutes(10), false));
        try {
            assertThat(storage.isConfigured()).isFalse();
            assertThatThrownBy(() -> storage.presignPut("avatars/1/a.png", "image/png"))
                    .isInstanceOf(ApiException.class)
                    .extracting("code")
                    .isEqualTo("upstream_unavailable");
        } finally {
            storage.shutdown();
        }
    }

    @Test
    void OSS客户端使用调宽后的超时与重试参数() {
        assertThat(OssObjectStorage.CONNECTION_TIMEOUT_MS).isEqualTo(3_000);
        assertThat(OssObjectStorage.SOCKET_TIMEOUT_MS).isEqualTo(15_000);
        assertThat(OssObjectStorage.MAX_ERROR_RETRY).isEqualTo(2);
    }

    @Test
    void 不可达endpoint在五秒内返回upstream_unavailable() {
        OssObjectStorage storage = new OssObjectStorage(
                new OssProperties("ak", "sk", "bucket", "http://127.0.0.1:1", Duration.ofMinutes(10), false));
        long started = System.nanoTime();
        try {
            assertThatThrownBy(() -> storage.head("avatars/1/a.webp"))
                    .isInstanceOf(ApiException.class)
                    .extracting("code")
                    .isEqualTo("upstream_unavailable");
        } finally {
            storage.shutdown();
        }
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)).isLessThan(5000);
    }

    @Test
    void 平台内置头像绝不触发删除() {
        OssObjectStorage storage = new OssObjectStorage(properties());
        try {
            // 传入无效凭证配置下若调用真实 deleteObject 会打外网，这里内置头像在入口被拦截直接返回。
            storage.delete("avatars/builtin/human-1.webp");
        } finally {
            storage.shutdown();
        }
    }
}
