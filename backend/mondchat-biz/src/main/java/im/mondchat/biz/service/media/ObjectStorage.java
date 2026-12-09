package im.mondchat.biz.service.media;

import java.time.Instant;

/**
 * 私有对象存储的最小接口。业务层只认 key、内容类型与字节，不接触 OSS SDK 或签名细节；
 * 测试可以换成内存实现，不需要真实桶。
 */
public interface ObjectStorage {

    /** 是否已配置有效凭证；未配置时启动初始化自动跳过，上传/读取接口按契约回 503。 */
    default boolean isConfigured() {
        return true;
    }

    /** 签发一次性 PUT 地址；key 与内容类型都参与签名，过期后不能再用。 */
    PresignedUpload presignPut(String key, String contentType);

    /** 后端直接写入小对象（例如平台内置头像初始化），不走分片上传。 */
    void put(String key, String contentType, byte[] bytes);

    /** 对象元数据；对象不存在返回 null。 */
    StoredObject head(String key);

    /** 读取对象；对象不存在返回 null，超过上限按拒绝处理。 */
    StoredFile read(String key, long maxBytes);

    /** 尽力删除；失败只记录日志，不改变已经提交的业务结果。 */
    void delete(String key);

    record PresignedUpload(String url, Instant expiresAt) {
    }

    record StoredObject(String contentType, long sizeBytes) {
    }

    record StoredFile(byte[] bytes, String contentType) {
    }
}
