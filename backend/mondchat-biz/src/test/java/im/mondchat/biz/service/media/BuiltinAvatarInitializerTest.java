package im.mondchat.biz.service.media;

import static org.assertj.core.api.Assertions.assertThat;

import im.mondchat.biz.FakeObjectStorage;
import im.mondchat.biz.config.OssProperties;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.boot.DefaultApplicationArguments;

/** 内置头像启动同步：首次幂等上传 9 张 WebP，重复执行全跳过；OSS 未配置或故障时不阻塞启动。 */
class BuiltinAvatarInitializerTest {

    private static OssProperties enabledProperties() {
        return new OssProperties(
                "ak", "sk", "moonchat-flssr", "https://oss-cn-beijing.aliyuncs.com", Duration.ofMinutes(10), true);
    }

    @Test
    void 首次上传全部9张内置头像再次执行全部跳过() throws Exception {
        FakeObjectStorage storage = new FakeObjectStorage();
        BuiltinAvatarInitializer initializer = new BuiltinAvatarInitializer(enabledProperties(), storage);

        BuiltinAvatarInitializer.SyncResult first = initializer.sync();
        assertThat(first.uploaded()).isEqualTo(9);
        assertThat(first.skipped()).isZero();
        assertThat(storage.putCalls.get()).isEqualTo(9);
        assertThat(storage.objects.keySet()).containsExactlyInAnyOrderElementsOf(ImageRules.ALL_BUILTIN_AVATARS);

        for (String key : ImageRules.ALL_BUILTIN_AVATARS) {
            ObjectStorage.StoredFile file = storage.objects.get(key);
            assertThat(file).isNotNull();
            assertThat(file.contentType()).isEqualTo("image/webp");
            assertThat(file.bytes().length).isGreaterThan(100);
            assertThat(new String(file.bytes(), 0, 4, StandardCharsets.US_ASCII))
                    .isEqualTo("RIFF");
            assertThat(new String(file.bytes(), 8, 4, StandardCharsets.US_ASCII))
                    .isEqualTo("WEBP");
        }

        BuiltinAvatarInitializer.SyncResult second = initializer.sync();
        assertThat(second.uploaded()).isZero();
        assertThat(second.skipped()).isEqualTo(9);
        assertThat(storage.putCalls.get()).isEqualTo(9);
    }

    @Test
    void 未配置OSS或关闭开关时启动跳过且不抛异常() {
        FakeObjectStorage storage = new FakeObjectStorage();
        storage.configured = false;
        BuiltinAvatarInitializer unconfigured = new BuiltinAvatarInitializer(enabledProperties(), storage);
        unconfigured.run(new DefaultApplicationArguments());
        assertThat(storage.objects).isEmpty();

        storage.configured = true;
        OssProperties disabled = new OssProperties(
                "ak", "sk", "moonchat-flssr", "https://oss-cn-beijing.aliyuncs.com", Duration.ofMinutes(10), false);
        new BuiltinAvatarInitializer(disabled, storage).run(new DefaultApplicationArguments());
        assertThat(storage.objects).isEmpty();
    }

    @Test
    void 启动同步不阻塞readiness_OSS挂住时run立即返回() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        ObjectStorage blocking = new ObjectStorage() {
            @Override
            public PresignedUpload presignPut(String key, String contentType) {
                return null;
            }

            @Override
            public void put(String key, String contentType, byte[] bytes) {}

            @Override
            public StoredObject head(String key) {
                try {
                    release.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return null;
            }

            @Override
            public StoredFile read(String key, long maxBytes) {
                return null;
            }

            @Override
            public void delete(String key) {}
        };
        BuiltinAvatarInitializer initializer = new BuiltinAvatarInitializer(enabledProperties(), blocking);
        long started = System.nanoTime();
        initializer.run(new DefaultApplicationArguments());
        long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started);
        release.countDown();
        assertThat(elapsedMs).isLessThan(1000);
    }

    @Test
    void OSS异常时记录告警不阻断启动() {
        ObjectStorage failing = new ObjectStorage() {
            @Override
            public PresignedUpload presignPut(String key, String contentType) {
                throw new IllegalStateException("boom");
            }

            @Override
            public void put(String key, String contentType, byte[] bytes) {
                throw new IllegalStateException("boom");
            }

            @Override
            public StoredObject head(String key) {
                throw new IllegalStateException("boom");
            }

            @Override
            public StoredFile read(String key, long maxBytes) {
                throw new IllegalStateException("boom");
            }

            @Override
            public void delete(String key) {}
        };
        BuiltinAvatarInitializer initializer = new BuiltinAvatarInitializer(enabledProperties(), failing);
        initializer.run(new DefaultApplicationArguments());
    }
}
