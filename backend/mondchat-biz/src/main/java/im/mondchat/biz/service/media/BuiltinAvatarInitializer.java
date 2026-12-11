package im.mondchat.biz.service.media;

import im.mondchat.biz.config.OssProperties;
import java.io.IOException;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

/**
 * 启动期幂等同步 9 张平台内置头像到私有 OSS 桶（`avatars/builtin/{type}-{n}.webp`）。
 *
 * <p>采用启动初始化而不是独立脚本，部署新环境/新桶无需人工补跑；每张图先 `HEAD`、存在即跳过，
 * 重复启动不产生副本；未配置 OSS 或 OSS 暂不可用时仅记录告警，不阻塞应用启动。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class BuiltinAvatarInitializer implements ApplicationRunner {

    private final OssProperties ossProperties;
    private final ObjectStorage objectStorage;

    @Override
    public void run(ApplicationArguments args) {
        if (!ossProperties.shouldInitBuiltinAvatars() || !objectStorage.isConfigured()) {
            return;
        }
        // readiness 不能依赖外部对象存储：启动线程立即返回，同步放虚拟线程里跑，失败只记告警。
        Thread.ofVirtual().name("builtin-avatar-sync").start(this::syncQuietly);
    }

    private void syncQuietly() {
        try {
            SyncResult result = sync();
            log.info("内置头像同步完成：uploaded={} skipped={}", result.uploaded(), result.skipped());
        } catch (RuntimeException | IOException e) {
            log.warn("内置头像启动同步失败（不影响服务启动）：{}", e.getMessage());
        }
    }

    /** 幂等上传全部 9 张内置头像；已存在的对象跳过不覆盖。 */
    public SyncResult sync() throws IOException {
        int uploaded = 0;
        int skipped = 0;
        for (String key : ImageRules.ALL_BUILTIN_AVATARS) {
            if (objectStorage.head(key) != null) {
                skipped++;
                continue;
            }
            ClassPathResource resource = new ClassPathResource(key);
            byte[] bytes = resource.getContentAsByteArray();
            objectStorage.put(key, "image/webp", bytes);
            uploaded++;
        }
        return new SyncResult(uploaded, skipped);
    }

    public record SyncResult(int uploaded, int skipped) {
    }
}
