package im.mondchat.biz;

import im.mondchat.biz.service.media.ObjectStorage;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/** 测试用对象存储：不联网，只记住 key → 字节，用来验证上传确认与读取链路。 */
public class FakeObjectStorage implements ObjectStorage {

    public final Map<String, StoredFile> objects = new ConcurrentHashMap<>();
    public final List<String> deleted = new CopyOnWriteArrayList<>();

    public void put(String key, String contentType, byte[] bytes) {
        objects.put(key, new StoredFile(bytes, contentType));
    }

    @Override
    public PresignedUpload presignPut(String key, String contentType) {
        return new PresignedUpload("https://oss.example/" + key + "?X-Test=1",
                Instant.now().plusSeconds(600));
    }

    @Override
    public StoredObject head(String key) {
        StoredFile file = objects.get(key);
        return file == null ? null : new StoredObject(file.contentType(), file.bytes().length);
    }

    @Override
    public StoredFile read(String key, long maxBytes) {
        StoredFile file = objects.get(key);
        return file == null || file.bytes().length > maxBytes ? null : file;
    }

    @Override
    public void delete(String key) {
        deleted.add(key);
        objects.remove(key);
    }
}
