package im.mondchat.biz.service.turms.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import im.mondchat.biz.client.turms.TurmsAdminClient;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.entity.DomainEvent;
import im.mondchat.biz.entity.RoomInfo;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.entity.TurmsSyncState;
import im.mondchat.biz.mapper.projection.DomainEventMapper;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.projection.ProjectionEvents;
import im.mondchat.biz.service.turms.RoomProjectionService;
import java.time.OffsetDateTime;
import java.util.HashSet;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * 投影按 PG 重算：`room_member` 的有效行是唯一真相，Turms 的成员集合只是副本。
 * 整组对齐成功后唤醒本群待处理的成员事件。
 */
@Slf4j
@Service
@RequiredArgsConstructor
@ConditionalOnProperty(name = "mondchat.turms.enabled", havingValue = "true")
public class RoomProjectionServiceImpl implements RoomProjectionService {

    private final RoomInfoMapper roomInfoMapper;
    private final RoomMemberMapper roomMemberMapper;
    private final DomainEventMapper events;
    private final TurmsAdminClient turmsAdmin;

    @Override
    public void reconcile(long roomId) {
        RoomInfo room = roomInfoMapper.selectById(roomId);
        if (room == null) {
            return;
        }
        try {
            long turmsGroupId = room.getTurmsGroupId() == null || !turmsAdmin.groupExists(room.getTurmsGroupId())
                    ? createGroup(room)
                    : room.getTurmsGroupId();

            Set<Long> wanted = validMemberIds(roomId);
            Set<Long> projected = turmsAdmin.groupMemberIds(turmsGroupId);
            wanted.stream()
                    .filter(accountId -> !projected.contains(accountId))
                    .forEach(accountId -> turmsAdmin.addGroupMember(turmsGroupId, accountId));
            projected.stream()
                    .filter(accountId -> !wanted.contains(accountId))
                    .forEach(accountId -> turmsAdmin.removeGroupMember(turmsGroupId, accountId));

            markSynced(roomId);
            wakeRoomMemberEvents(roomId);
        } catch (ApiException e) {
            // 投影失败不回滚业务写：留在 pending，重放器下一轮按 PG 重算（§4 的 S3 边界）
            log.warn("群投影失败，留在 pending：roomId={}", roomId, e);
        }
    }

    /** 定时扫一遍 pending：间隔是 `mondchat.turms.replay-interval`（30 秒，未确认）。 */
    @Override
    @Scheduled(fixedDelayString = "${mondchat.turms.replay-interval}")
    public void replayPending() {
        Set<Long> pendingRoomIds = new HashSet<>();
        roomInfoMapper.selectList(new LambdaQueryWrapper<RoomInfo>()
                        .eq(RoomInfo::getTurmsSyncState, TurmsSyncState.PENDING))
                .forEach(room -> pendingRoomIds.add(room.getId()));
        if (pendingRoomIds.isEmpty()) {
            return;
        }
        log.info("重放群投影：{} 个 pending", pendingRoomIds.size());
        pendingRoomIds.forEach(this::reconcile);
    }

    /** Turms 那边没有这个群（从没建过，或者被丢了）：重建立刻回填 group id，否则成员无处可投影。 */
    private long createGroup(RoomInfo room) {
        Long turmsGroupId = turmsAdmin.createGroup(room.getOwnerAccountId(), room.getName());
        roomInfoMapper.update(null, new LambdaUpdateWrapper<RoomInfo>()
                .eq(RoomInfo::getId, room.getId())
                .set(RoomInfo::getTurmsGroupId, turmsGroupId)
                .set(RoomInfo::getUpdatedAt, OffsetDateTime.now()));
        return turmsGroupId;
    }

    /** 投影只读 `room_member`：`account_room` 是查询镜像，不参与投影。 */
    private Set<Long> validMemberIds(long roomId) {
        Set<Long> accountIds = new HashSet<>();
        roomMemberMapper.selectList(new LambdaQueryWrapper<RoomMember>()
                        .eq(RoomMember::getRoomId, roomId)
                        .isNull(RoomMember::getDeletedAt))
                .forEach(member -> accountIds.add(member.getAccountId()));
        return accountIds;
    }

    private void markSynced(long roomId) {
        roomInfoMapper.update(null, new LambdaUpdateWrapper<RoomInfo>()
                .eq(RoomInfo::getId, roomId)
                .set(RoomInfo::getTurmsSyncState, TurmsSyncState.SYNCED)
                .set(RoomInfo::getUpdatedAt, OffsetDateTime.now()));
    }

    /** 只改重试时间：事件仍带着原目标状态与失败次数，由派发器正常收敛。 */
    private void wakeRoomMemberEvents(long roomId) {
        events.update(null, new LambdaUpdateWrapper<DomainEvent>()
                .eq(DomainEvent::getAggregateType, ProjectionEvents.ROOM_MEMBER)
                .likeRight(DomainEvent::getAggregateId, roomId + ":")
                .eq(DomainEvent::getEventType, ProjectionEvents.ROOM_MEMBER_CHANGED)
                .isNull(DomainEvent::getProcessedAt)
                .set(DomainEvent::getNextAttemptAt, OffsetDateTime.now().minusSeconds(1)));
    }
}
