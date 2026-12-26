package im.mondchat.biz.service.sticker.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.dto.sticker.StickerRequests;
import im.mondchat.biz.dto.sticker.StickerResponses;
import im.mondchat.biz.entity.Sticker;
import im.mondchat.biz.entity.StickerPack;
import im.mondchat.biz.mapper.sticker.StickerMapper;
import im.mondchat.biz.mapper.sticker.StickerPackMapper;
import im.mondchat.biz.service.limiter.MediaUploadRateLimiter;
import im.mondchat.biz.service.media.ImageRules;
import im.mondchat.biz.service.media.MediaEtags;
import im.mondchat.biz.service.media.ObjectStorage;
import im.mondchat.biz.service.sticker.BuiltinStickers;
import im.mondchat.biz.service.sticker.StickerService;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
@RequiredArgsConstructor
public class StickerServiceImpl implements StickerService {

    /** 个人表情包上限：够用且能挡住无界增长；超出时给可读的 `limit_exceeded`。 */
    private static final int MAX_PACKS = 20;

    private static final int MAX_STICKERS_PER_PACK = 100;

    private final StickerPackMapper packMapper;
    private final StickerMapper stickerMapper;
    private final ObjectStorage objectStorage;
    private final MediaUploadRateLimiter mediaUploadRateLimiter;
    private final BuiltinStickers builtinStickers;

    @Override
    public VersionedPacks packs(CurrentAccount me, String ifNoneMatch) {
        String etag = computeEtag(me.accountId());
        if (MediaEtags.matches(ifNoneMatch, etag)) {
            return new VersionedPacks(null, etag, true);
        }
        List<StickerPack> packs = packMapper.selectList(new LambdaQueryWrapper<StickerPack>()
                .eq(StickerPack::getOwnerAccountId, me.accountId())
                .isNull(StickerPack::getDeletedAt)
                .orderByAsc(StickerPack::getCreatedAt)
                .orderByAsc(StickerPack::getId));
        if (packs.isEmpty()) {
            return new VersionedPacks(new StickerResponses.PacksResponse(List.of(builtinStickers.pack())), etag, false);
        }
        List<Long> packIds = packs.stream().map(StickerPack::getId).toList();
        Map<Long, List<Sticker>> stickers = stickerMapper
                .selectList(new LambdaQueryWrapper<Sticker>()
                        .in(Sticker::getPackId, packIds)
                        .isNull(Sticker::getDeletedAt)
                        .orderByAsc(Sticker::getCreatedAt)
                        .orderByAsc(Sticker::getStickerId))
                .stream()
                .collect(Collectors.groupingBy(Sticker::getPackId));
        List<StickerResponses.PackItem> items = new ArrayList<>(packs.size() + 1);
        for (StickerPack pack : packs) {
            List<StickerResponses.StickerItem> stickersOfPack = stickers.getOrDefault(pack.getId(), List.of()).stream()
                    .map(StickerServiceImpl::toItem)
                    .toList();
            items.add(new StickerResponses.PackItem(
                    pack.getId(), pack.getName(), instant(pack.getCreatedAt()), stickersOfPack));
        }
        items.add(builtinStickers.pack());
        return new VersionedPacks(new StickerResponses.PacksResponse(items), etag, false);
    }

    @Override
    @Transactional
    public Versioned<StickerResponses.PackItem> createPack(
            CurrentAccount me, StickerRequests.CreatePackRequest request) {
        long count = packMapper.selectCount(new LambdaQueryWrapper<StickerPack>()
                .eq(StickerPack::getOwnerAccountId, me.accountId())
                .isNull(StickerPack::getDeletedAt));
        if (count >= MAX_PACKS) {
            throw ApiException.limitExceeded("最多 20 个表情包");
        }
        OffsetDateTime now = OffsetDateTime.now();
        StickerPack pack = StickerPack.builder()
                .ownerAccountId(me.accountId())
                .name(request.name())
                .createdAt(now)
                .build();
        packMapper.insert(pack);
        StickerResponses.PackItem item =
                new StickerResponses.PackItem(pack.getId(), pack.getName(), now.toInstant(), List.of());
        return new Versioned<>(item, computeEtag(me.accountId()));
    }

    /** 只改包名；软删的包不在这里复活，归属校验与列表一致。 */
    @Override
    @Transactional
    public String renamePack(CurrentAccount me, long packId, StickerRequests.RenamePackRequest request) {
        ownedPack(me, packId);
        packMapper.update(
                null,
                new LambdaUpdateWrapper<StickerPack>()
                        .eq(StickerPack::getId, packId)
                        .set(StickerPack::getName, request.name()));
        return computeEtag(me.accountId());
    }

    /** 软删：列表里消失，但历史消息仍可按 sticker_id 读取原图；按引用计数决定对象是否清理。 */
    @Override
    @Transactional
    public String deletePack(CurrentAccount me, long packId) {
        StickerPack pack = packMapper.selectById(packId);
        if (pack == null || pack.getOwnerAccountId() != me.accountId()) {
            throw ApiException.notFound("表情包不存在");
        }
        if (pack.getDeletedAt() != null) {
            return computeEtag(me.accountId());
        }
        packMapper.update(
                null,
                new LambdaUpdateWrapper<StickerPack>()
                        .eq(StickerPack::getId, packId)
                        .set(StickerPack::getDeletedAt, OffsetDateTime.now()));
        List<String> keys = stickerMapper
                .selectList(new LambdaQueryWrapper<Sticker>()
                        .eq(Sticker::getPackId, packId)
                        .select(Sticker::getObjectKey))
                .stream()
                .map(Sticker::getObjectKey)
                .distinct()
                .toList();
        for (String key : keys) {
            deleteObjectIfUnreferencedAfterCommit(key);
        }
        return computeEtag(me.accountId());
    }

    @Override
    public StickerResponses.UploadTicket uploadTicket(
            CurrentAccount me, long packId, StickerRequests.UploadRequest request) {
        mediaUploadRateLimiter.check(me.accountId());
        ownedPack(me, packId);
        long count = stickerMapper.selectCount(
                new LambdaQueryWrapper<Sticker>().eq(Sticker::getPackId, packId).isNull(Sticker::getDeletedAt));
        if (count >= MAX_STICKERS_PER_PACK) {
            throw ApiException.limitExceeded("每个表情包最多 100 个表情");
        }
        ImageRules.requireSticker(request.contentType(), request.sizeBytes());
        String stickerId = UUID.randomUUID().toString();
        String key = ImageRules.stickerObjectKey(packId, request.contentSha256(), request.contentType());
        ObjectStorage.StoredObject existing = objectStorage.head(key);
        if (ImageRules.matchesDeclared(existing, request.contentType(), request.sizeBytes())) {
            return new StickerResponses.UploadTicket(stickerId, key, null, null, true);
        }
        ObjectStorage.PresignedUpload upload = objectStorage.presignPut(key, request.contentType());
        return new StickerResponses.UploadTicket(stickerId, key, upload.url(), upload.expiresAt(), false);
    }

    @Override
    @Transactional
    public Versioned<StickerResponses.StickerItem> addSticker(
            CurrentAccount me, long packId, StickerRequests.AddStickerRequest request) {
        mediaUploadRateLimiter.check(me.accountId());
        ownedPack(me, packId);
        long count = stickerMapper.selectCount(
                new LambdaQueryWrapper<Sticker>().eq(Sticker::getPackId, packId).isNull(Sticker::getDeletedAt));
        if (count >= MAX_STICKERS_PER_PACK) {
            throw ApiException.limitExceeded("每个表情包最多 100 个表情");
        }
        ImageRules.StickerKey key = ImageRules.stickerKey(request.objectKey(), packId);
        if (key == null || !key.sha256().equals(request.contentSha256())) {
            throw ApiException.validationFailed("object_key", "object_key 与本包或 content_sha256 不匹配");
        }
        String expected = ImageRules.contentTypeOfExtension(key.extension());
        if (!expected.equalsIgnoreCase(request.contentType())) {
            throw ApiException.unsupportedImageType("表情类型与扩展名不一致");
        }
        if (stickerMapper.selectById(request.stickerId()) != null) {
            throw ApiException.conflict("这个表情已经存在");
        }
        ObjectStorage.StoredObject meta = objectStorage.head(key.key());
        if (meta == null) {
            throw ApiException.uploadNotReady("表情还没上传完成，请重试");
        }
        if (meta.sizeBytes() <= 0) {
            deleteObjectIfUnreferenced(key.key());
            throw ApiException.validationFailed("size_bytes", "表情文件为空");
        }
        if (meta.sizeBytes() > ImageRules.STICKER_MAX_BYTES) {
            deleteObjectIfUnreferenced(key.key());
            throw ApiException.fileTooLarge("表情不能超过 1MB");
        }
        if (meta.sizeBytes() != request.sizeBytes()) {
            deleteObjectIfUnreferenced(key.key());
            throw ApiException.validationFailed("size_bytes", "对象大小与声明不一致");
        }
        if (meta.contentType() == null
                || meta.contentType().isBlank()
                || !meta.contentType().equalsIgnoreCase(expected)) {
            deleteObjectIfUnreferenced(key.key());
            throw ApiException.unsupportedImageType("表情类型与扩展名不一致");
        }
        // 去重不能只信客户端声明的 SHA-256：从 OSS 读回内容重算一次，防止顶替同包对象。
        ObjectStorage.StoredFile file = objectStorage.read(key.key(), ImageRules.STICKER_MAX_BYTES);
        if (file == null) {
            throw ApiException.uploadNotReady("表情还没上传完成，请重试");
        }
        if (!ImageRules.sha256Hex(file.bytes()).equals(key.sha256())) {
            deleteObjectIfUnreferenced(key.key());
            throw ApiException.contentMismatch("表情内容与声明的 SHA-256 不一致");
        }
        OffsetDateTime now = OffsetDateTime.now();
        Sticker sticker = Sticker.builder()
                .stickerId(request.stickerId())
                .packId(packId)
                .objectKey(key.key())
                .contentType(expected)
                .sizeBytes(meta.sizeBytes())
                .createdAt(now)
                .build();
        stickerMapper.insert(sticker);
        StickerResponses.StickerItem item = new StickerResponses.StickerItem(
                sticker.getStickerId(), sticker.getContentType(), sticker.getSizeBytes(), now.toInstant());
        return new Versioned<>(item, computeEtag(me.accountId()));
    }

    /** 软删：从面板消失，但历史消息里的同一 sticker_id 仍能取图；无任何记录引用时才删对象。 */
    @Override
    @Transactional
    public String deleteSticker(CurrentAccount me, long packId, String stickerId) {
        ownedPack(me, packId);
        Sticker sticker = stickerMapper.selectById(stickerId);
        if (sticker == null || !sticker.getPackId().equals(packId)) {
            throw ApiException.notFound("表情不存在");
        }
        if (sticker.getDeletedAt() != null) {
            return computeEtag(me.accountId());
        }
        stickerMapper.update(
                null,
                new LambdaUpdateWrapper<Sticker>()
                        .eq(Sticker::getStickerId, stickerId)
                        .set(Sticker::getDeletedAt, OffsetDateTime.now()));
        deleteObjectIfUnreferencedAfterCommit(sticker.getObjectKey());
        return computeEtag(me.accountId());
    }

    @Override
    public StickerImage stickerImage(String stickerId, String ifNoneMatch) {
        StickerImage builtin = builtinStickers.image(stickerId);
        if (builtin != null) {
            return MediaEtags.matches(ifNoneMatch, builtin.etag())
                    ? new StickerImage(builtin.etag(), null, null, true)
                    : builtin;
        }
        Sticker sticker = stickerMapper.selectById(stickerId);
        if (sticker == null) {
            throw ApiException.notFound("表情不存在");
        }
        Long packId = sticker.getPackId();
        ImageRules.StickerKey key = packId == null ? null : ImageRules.stickerKey(sticker.getObjectKey(), packId);
        String etag = key == null ? null : MediaEtags.ofSha256(key.sha256());
        if (etag != null && MediaEtags.matches(ifNoneMatch, etag)) {
            return new StickerImage(etag, null, null, true);
        }
        ObjectStorage.StoredFile file = objectStorage.read(sticker.getObjectKey(), ImageRules.STICKER_MAX_BYTES);
        if (file == null) {
            throw ApiException.notFound("表情不存在");
        }
        if (etag == null) {
            etag = MediaEtags.ofContent(file.bytes());
        }
        return new StickerImage(etag, file.contentType(), file.bytes(), false);
    }

    @Override
    public boolean deleteObjectIfUnreferenced(String objectKey) {
        if (objectKey == null || ImageRules.isBuiltinAvatar(objectKey) || !objectKey.startsWith("stickers/")) {
            return false;
        }
        // 包含软删记录在内的所有 sticker 行都计入引用，保护历史消息仍能取图。
        long refs = stickerMapper.selectCount(new LambdaQueryWrapper<Sticker>().eq(Sticker::getObjectKey, objectKey));
        if (refs == 0) {
            objectStorage.delete(objectKey);
            return true;
        }
        return false;
    }

    private void deleteObjectIfUnreferencedAfterCommit(String objectKey) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    deleteObjectIfUnreferenced(objectKey);
                }
            });
        } else {
            deleteObjectIfUnreferenced(objectKey);
        }
    }

    private String computeEtag(long ownerAccountId) {
        String fingerprint = packMapper.versionFingerprint(ownerAccountId);
        String source = fingerprint == null ? "empty" : fingerprint;
        return "\"sp-" + sha256Prefix(source + "|" + builtinStickers.version()) + "\"";
    }

    private static String sha256Prefix(String value) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash, 0, 8);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private StickerPack ownedPack(CurrentAccount me, long packId) {
        StickerPack pack = packMapper.selectById(packId);
        if (pack == null || pack.getDeletedAt() != null || pack.getOwnerAccountId() != me.accountId()) {
            throw ApiException.notFound("表情包不存在");
        }
        return pack;
    }

    private static StickerResponses.StickerItem toItem(Sticker sticker) {
        return new StickerResponses.StickerItem(
                sticker.getStickerId(),
                sticker.getContentType(),
                sticker.getSizeBytes() == null ? 0 : sticker.getSizeBytes(),
                instant(sticker.getCreatedAt()));
    }

    private static Instant instant(OffsetDateTime time) {
        return time == null ? Instant.EPOCH : time.toInstant();
    }
}
