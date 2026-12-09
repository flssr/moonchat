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
import im.mondchat.biz.service.media.ImageRules;
import im.mondchat.biz.service.media.ObjectStorage;
import im.mondchat.biz.service.sticker.StickerService;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
public class StickerServiceImpl implements StickerService {

    /** 个人表情包上限：够用且能挡住无界增长；超出时给可读的 `limit_exceeded`。 */
    private static final int MAX_PACKS = 20;
    private static final int MAX_STICKERS_PER_PACK = 100;

    private final StickerPackMapper packMapper;
    private final StickerMapper stickerMapper;
    private final ObjectStorage objectStorage;

    @Override
    public StickerResponses.PacksResponse packs(CurrentAccount me) {
        List<StickerPack> packs = packMapper.selectList(new LambdaQueryWrapper<StickerPack>()
                .eq(StickerPack::getOwnerAccountId, me.accountId())
                .isNull(StickerPack::getDeletedAt)
                .orderByAsc(StickerPack::getCreatedAt)
                .orderByAsc(StickerPack::getId));
        if (packs.isEmpty()) {
            return new StickerResponses.PacksResponse(List.of());
        }
        List<Long> packIds = packs.stream().map(StickerPack::getId).toList();
        Map<Long, List<Sticker>> stickers = stickerMapper.selectList(new LambdaQueryWrapper<Sticker>()
                        .in(Sticker::getPackId, packIds)
                        .isNull(Sticker::getDeletedAt)
                        .orderByAsc(Sticker::getCreatedAt)
                        .orderByAsc(Sticker::getStickerId))
                .stream()
                .collect(Collectors.groupingBy(Sticker::getPackId));
        List<StickerResponses.PackItem> items = new ArrayList<>(packs.size());
        for (StickerPack pack : packs) {
            List<StickerResponses.StickerItem> stickersOfPack = stickers
                    .getOrDefault(pack.getId(), List.of())
                    .stream()
                    .map(StickerServiceImpl::toItem)
                    .toList();
            items.add(new StickerResponses.PackItem(pack.getId(), pack.getName(), instant(pack.getCreatedAt()),
                    stickersOfPack));
        }
        return new StickerResponses.PacksResponse(items);
    }

    @Override
    @Transactional
    public StickerResponses.PackItem createPack(CurrentAccount me, StickerRequests.CreatePackRequest request) {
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
        return new StickerResponses.PackItem(pack.getId(), pack.getName(), now.toInstant(), List.of());
    }

    /** 软删：列表里消失，但历史消息仍可按 sticker_id 读取原图。重复删除按幂等处理。 */
    @Override
    @Transactional
    public void deletePack(CurrentAccount me, long packId) {
        StickerPack pack = packMapper.selectById(packId);
        if (pack == null || pack.getOwnerAccountId() != me.accountId()) {
            throw ApiException.notFound("表情包不存在");
        }
        if (pack.getDeletedAt() != null) {
            return;
        }
        packMapper.update(null, new LambdaUpdateWrapper<StickerPack>()
                .eq(StickerPack::getId, packId)
                .set(StickerPack::getDeletedAt, OffsetDateTime.now()));
    }

    @Override
    public StickerResponses.UploadTicket uploadTicket(CurrentAccount me, long packId,
            StickerRequests.UploadRequest request) {
        ownedPack(me, packId);
        long count = stickerMapper.selectCount(new LambdaQueryWrapper<Sticker>()
                .eq(Sticker::getPackId, packId)
                .isNull(Sticker::getDeletedAt));
        if (count >= MAX_STICKERS_PER_PACK) {
            throw ApiException.limitExceeded("每个表情包最多 100 个表情");
        }
        ImageRules.requireSticker(request.contentType(), request.sizeBytes());
        String stickerId = UUID.randomUUID().toString();
        String key = "stickers/" + packId + "/" + stickerId + "."
                + ImageRules.stickerExtension(request.contentType());
        ObjectStorage.PresignedUpload upload = objectStorage.presignPut(key, request.contentType());
        return new StickerResponses.UploadTicket(stickerId, key, upload.url(), upload.expiresAt());
    }

    @Override
    @Transactional
    public StickerResponses.StickerItem addSticker(CurrentAccount me, long packId,
            StickerRequests.AddStickerRequest request) {
        ownedPack(me, packId);
        ImageRules.StickerKey key = ImageRules.stickerKey(request.objectKey(), packId);
        if (key == null || !key.stickerId().equals(request.stickerId())) {
            throw ApiException.validationFailed("object_key", "object_key 与 sticker_id 不匹配");
        }
        if (stickerMapper.selectById(request.stickerId()) != null) {
            throw ApiException.conflict("这个表情已经存在");
        }
        ObjectStorage.StoredObject meta = objectStorage.head(key.key());
        if (meta == null) {
            throw ApiException.uploadNotReady("表情还没上传完成，请重试");
        }
        if (meta.sizeBytes() <= 0) {
            objectStorage.delete(key.key());
            throw ApiException.validationFailed("size_bytes", "表情文件为空");
        }
        if (meta.sizeBytes() > ImageRules.STICKER_MAX_BYTES) {
            objectStorage.delete(key.key());
            throw ApiException.fileTooLarge("表情不能超过 1MB");
        }
        String expected = ImageRules.contentTypeOfExtension(key.extension());
        if (meta.contentType() != null && !meta.contentType().isBlank()
                && !meta.contentType().equalsIgnoreCase(expected)) {
            objectStorage.delete(key.key());
            throw ApiException.unsupportedImageType("表情类型与扩展名不一致");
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
        return new StickerResponses.StickerItem(sticker.getStickerId(), sticker.getContentType(),
                sticker.getSizeBytes(), now.toInstant());
    }

    /** 软删：从面板消失，但历史消息里的同一 sticker_id 仍能取图。 */
    @Override
    @Transactional
    public void deleteSticker(CurrentAccount me, long packId, String stickerId) {
        ownedPack(me, packId);
        Sticker sticker = stickerMapper.selectById(stickerId);
        if (sticker == null || !sticker.getPackId().equals(packId)) {
            throw ApiException.notFound("表情不存在");
        }
        if (sticker.getDeletedAt() != null) {
            return;
        }
        stickerMapper.update(null, new LambdaUpdateWrapper<Sticker>()
                .eq(Sticker::getStickerId, stickerId)
                .set(Sticker::getDeletedAt, OffsetDateTime.now()));
    }

    @Override
    public ObjectStorage.StoredFile stickerImage(String stickerId) {
        Sticker sticker = stickerMapper.selectById(stickerId);
        if (sticker == null) {
            throw ApiException.notFound("表情不存在");
        }
        ObjectStorage.StoredFile file = objectStorage.read(sticker.getObjectKey(), ImageRules.STICKER_MAX_BYTES);
        if (file == null) {
            throw ApiException.notFound("表情不存在");
        }
        return file;
    }

    private StickerPack ownedPack(CurrentAccount me, long packId) {
        StickerPack pack = packMapper.selectById(packId);
        if (pack == null || pack.getDeletedAt() != null || pack.getOwnerAccountId() != me.accountId()) {
            throw ApiException.notFound("表情包不存在");
        }
        return pack;
    }

    private static StickerResponses.StickerItem toItem(Sticker sticker) {
        return new StickerResponses.StickerItem(sticker.getStickerId(), sticker.getContentType(),
                sticker.getSizeBytes() == null ? 0 : sticker.getSizeBytes(), instant(sticker.getCreatedAt()));
    }

    private static Instant instant(OffsetDateTime time) {
        return time == null ? Instant.EPOCH : time.toInstant();
    }
}
