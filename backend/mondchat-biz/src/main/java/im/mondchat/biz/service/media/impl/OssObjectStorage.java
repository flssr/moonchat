package im.mondchat.biz.service.media.impl;

import com.aliyun.oss.ClientBuilderConfiguration;
import com.aliyun.oss.ClientException;
import com.aliyun.oss.HttpMethod;
import com.aliyun.oss.OSS;
import com.aliyun.oss.OSSClientBuilder;
import com.aliyun.oss.OSSException;
import com.aliyun.oss.model.GeneratePresignedUrlRequest;
import com.aliyun.oss.model.OSSObject;
import com.aliyun.oss.model.ObjectMetadata;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.OssProperties;
import im.mondchat.biz.service.media.ImageRules;
import im.mondchat.biz.service.media.ObjectStorage;
import jakarta.annotation.PreDestroy;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.Date;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * 阿里云 OSS 实现：桶保持私有，上传只发预签名 PUT，读取由 Biz 代理后按账号鉴权返回。
 * 客户端拿不到长期地址，AK/SK 也永远不出后端。
 */
@Slf4j
@Service
public class OssObjectStorage implements ObjectStorage {

    private final OssProperties properties;
    private final OSS client;

    /** Cross-border OSS stalls 5-20s intermittently: 3s connect, 15s read, 2 retries stays below the client timeout. */
    static final int CONNECTION_TIMEOUT_MS = 3_000;

    static final int SOCKET_TIMEOUT_MS = 15_000;

    static final int MAX_ERROR_RETRY = 2;

    public OssObjectStorage(OssProperties properties) {
        this.properties = properties;
        this.client = properties.configured()
                ? new OSSClientBuilder()
                        .build(
                                properties.endpoint(),
                                properties.accessKeyId(),
                                properties.accessKeySecret(),
                                configuration())
                : null;
        if (client == null) {
            log.warn("OSS 未启用：缺少 OSS 配置（AK/SK、bucket 或 endpoint），图片上传与读取将返回 upstream_unavailable");
        } else {
            log.info("OSS 已启用：bucket={} endpoint={}", properties.bucket(), properties.endpoint());
        }
    }

    @Override
    public boolean isConfigured() {
        return client != null;
    }

    @Override
    public PresignedUpload presignPut(String key, String contentType) {
        OSS oss = client();
        Instant expiresAt = Instant.now().plus(properties.uploadTtl());
        GeneratePresignedUrlRequest request = new GeneratePresignedUrlRequest(properties.bucket(), key, HttpMethod.PUT);
        request.setExpiration(Date.from(expiresAt));
        // 内容类型参与签名：客户端 PUT 时必须带同一个头，换类型会让签名失效。
        request.setContentType(contentType);
        return new PresignedUpload(oss.generatePresignedUrl(request).toString(), expiresAt);
    }

    @Override
    public void put(String key, String contentType, byte[] bytes) {
        OSS oss = client();
        ObjectMetadata metadata = new ObjectMetadata();
        metadata.setContentType(contentType);
        metadata.setContentLength(bytes.length);
        try {
            oss.putObject(properties.bucket(), key, new ByteArrayInputStream(bytes), metadata);
        } catch (OSSException | ClientException e) {
            throw unavailable(e);
        }
    }

    @Override
    public StoredObject head(String key) {
        try {
            ObjectMetadata metadata = client().getObjectMetadata(properties.bucket(), key);
            return new StoredObject(metadata.getContentType(), metadata.getContentLength());
        } catch (OSSException e) {
            if (isMissing(e)) {
                return null;
            }
            throw unavailable(e);
        } catch (ClientException e) {
            throw unavailable(e);
        }
    }

    @Override
    public StoredFile read(String key, long maxBytes) {
        try (OSSObject object = client().getObject(properties.bucket(), key)) {
            long length = object.getObjectMetadata().getContentLength();
            if (length > maxBytes) {
                return null;
            }
            try (InputStream input = object.getObjectContent()) {
                byte[] bytes = input.readNBytes((int) maxBytes + 1);
                if (bytes.length > maxBytes) {
                    return null;
                }
                return new StoredFile(bytes, object.getObjectMetadata().getContentType());
            }
        } catch (OSSException e) {
            if (isMissing(e)) {
                return null;
            }
            throw unavailable(e);
        } catch (ClientException | IOException e) {
            throw unavailable(e);
        }
    }

    /** 清理是尽力而为：对象存储失败只记 key，不把已提交的换头像/删表情变回 500；内置头像永不删除。 */
    @Override
    public void delete(String key) {
        if (client == null) {
            return;
        }
        if (ImageRules.isBuiltinAvatar(key)) {
            log.warn("拒绝删除平台内置头像：key={}", key);
            return;
        }
        try {
            client.deleteObject(properties.bucket(), key);
        } catch (RuntimeException e) {
            log.warn("删除 OSS 对象失败：key={} error={}", key, e.getMessage());
        }
    }

    @PreDestroy
    void shutdown() {
        if (client != null) {
            client.shutdown();
        }
    }

    private static ClientBuilderConfiguration configuration() {
        ClientBuilderConfiguration config = new ClientBuilderConfiguration();
        config.setConnectionTimeout(CONNECTION_TIMEOUT_MS);
        config.setSocketTimeout(SOCKET_TIMEOUT_MS);
        config.setMaxErrorRetry(MAX_ERROR_RETRY);
        return config;
    }

    private OSS client() {
        if (client == null) {
            throw ApiException.upstreamUnavailable("对象存储未配置");
        }
        return client;
    }

    private static boolean isMissing(OSSException e) {
        String code = e.getErrorCode();
        return "NoSuchKey".equals(code) || "NoSuchObject".equals(code);
    }

    private static ApiException unavailable(Exception e) {
        // 只记类型与 message：OSS SDK 的 message 不含签名，但不能把 AK/SK 或预签名 URL 带进日志。
        log.warn("OSS 操作失败：type={} message={}", e.getClass().getSimpleName(), e.getMessage());
        return ApiException.upstreamUnavailable("对象存储暂时不可用，请重试");
    }
}
