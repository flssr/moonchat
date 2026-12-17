package im.mondchat.biz;

import im.mondchat.biz.service.media.ImageRules;
import im.mondchat.biz.service.media.ObjectStorage;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

/** 测试用对象存储：不联网，只记住 key → 字节，用来验证去重、上传确认、内置头像与按引用清理。 */
public class FakeObjectStorage implements ObjectStorage {

    public final Map<String, StoredFile> objects = new ConcurrentHashMap<>();
    public final List<String> deleted = new CopyOnWriteArrayList<>();
    public final AtomicInteger putCalls = new AtomicInteger();
    public final AtomicInteger presignCalls = new AtomicInteger();
    public final AtomicInteger readCalls = new AtomicInteger();
    public volatile boolean configured = true;

    @Override
    public boolean isConfigured() {
        return configured;
    }

    @Override
    public void put(String key, String contentType, byte[] bytes) {
        putCalls.incrementAndGet();
        objects.put(key, new StoredFile(bytes, contentType));
    }

    @Override
    public PresignedUpload presignPut(String key, String contentType) {
        presignCalls.incrementAndGet();
        return new PresignedUpload(
                "https://oss.example/" + key + "?X-Test=1", Instant.now().plusSeconds(600));
    }

    @Override
    public StoredObject head(String key) {
        StoredFile file = objects.get(key);
        return file == null ? null : new StoredObject(file.contentType(), file.bytes().length);
    }

    @Override
    public StoredFile read(String key, long maxBytes) {
        readCalls.incrementAndGet();
        StoredFile file = objects.get(key);
        return file == null || file.bytes().length > maxBytes ? null : file;
    }

    @Override
    public void delete(String key) {
        if (ImageRules.isBuiltinAvatar(key)) {
            throw new AssertionError("测试期绝不允许删除平台内置头像：" + key);
        }
        deleted.add(key);
        objects.remove(key);
    }
}
