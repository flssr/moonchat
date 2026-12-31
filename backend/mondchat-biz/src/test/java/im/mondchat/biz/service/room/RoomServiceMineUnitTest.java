package im.mondchat.biz.service.room;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.dto.room.RoomResponses;
import im.mondchat.biz.entity.AccountRoom;
import im.mondchat.biz.entity.RoomInfo;
import im.mondchat.biz.entity.RoomJoinRequest;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.account.AccountMapper;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.mapper.room.AccountRoomMapper;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomJoinRequestMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.account.AccountLockService;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.blocklist.BlocklistService;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import im.mondchat.biz.service.room.impl.RoomServiceImpl;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Unit tests for GET /api/rooms role and pending join-request count projection. */
class RoomServiceMineUnitTest {

    private static final OffsetDateTime NOW = OffsetDateTime.parse("2026-12-31T00:00:00Z");

    private RoomInfoMapper roomInfoMapper;
    private RoomMemberMapper roomMemberMapper;
    private RoomJoinRequestMapper roomJoinRequestMapper;
    private AccountRoomMapper accountRoomMapper;
    private RoomServiceImpl service;

    @BeforeEach
    void setUp() {
        roomInfoMapper = mock(RoomInfoMapper.class);
        roomMemberMapper = mock(RoomMemberMapper.class);
        roomJoinRequestMapper = mock(RoomJoinRequestMapper.class);
        accountRoomMapper = mock(AccountRoomMapper.class);
        service = new RoomServiceImpl(
                roomInfoMapper,
                roomMemberMapper,
                roomJoinRequestMapper,
                accountRoomMapper,
                mock(AccountInfoMapper.class),
                mock(AccountMapper.class),
                mock(AccountLockService.class),
                mock(FriendshipService.class),
                mock(BlocklistService.class),
                mock(ConversationMapper.class),
                mock(AuthzCache.class),
                mock(AccountRateLimiter.class));
    }

    @Test
    void ownerAndAdminSeeOnlyReviewablePendingCounts() {
        RoomInfo room1 = RoomInfo.builder()
                .id(1L)
                .name("Alpha")
                .ownerAccountId(10L)
                .createdAt(NOW)
                .build();
        RoomInfo room2 = RoomInfo.builder()
                .id(2L)
                .name("Beta")
                .ownerAccountId(99L)
                .createdAt(NOW)
                .build();
        when(accountRoomMapper.selectList(any()))
                .thenReturn(List.of(
                        AccountRoom.builder()
                                .accountId(10L)
                                .roomId(1L)
                                .joinedAt(NOW)
                                .build(),
                        AccountRoom.builder()
                                .accountId(10L)
                                .roomId(2L)
                                .joinedAt(NOW)
                                .build()));
        when(roomInfoMapper.selectList(any())).thenReturn(List.of(room1, room2));
        when(roomMemberMapper.selectList(any()))
                .thenReturn(List.of(
                        RoomMember.builder()
                                .roomId(1L)
                                .accountId(10L)
                                .role("member")
                                .joinedAt(NOW)
                                .build(),
                        RoomMember.builder()
                                .roomId(2L)
                                .accountId(10L)
                                .role("admin")
                                .joinedAt(NOW)
                                .build()))
                .thenReturn(List.of(
                        RoomMember.builder()
                                .roomId(1L)
                                .accountId(20L)
                                .role("admin")
                                .joinedAt(NOW)
                                .build(),
                        RoomMember.builder()
                                .roomId(1L)
                                .accountId(30L)
                                .role("member")
                                .joinedAt(NOW)
                                .build(),
                        RoomMember.builder()
                                .roomId(2L)
                                .accountId(40L)
                                .role("admin")
                                .joinedAt(NOW)
                                .build(),
                        RoomMember.builder()
                                .roomId(2L)
                                .accountId(50L)
                                .role("member")
                                .joinedAt(NOW)
                                .build()));
        when(roomJoinRequestMapper.selectList(any()))
                .thenReturn(List.of(
                        RoomJoinRequest.builder()
                                .id(101L)
                                .roomId(1L)
                                .accountId(200L)
                                .inviterAccountId(20L)
                                .status("pending")
                                .build(),
                        RoomJoinRequest.builder()
                                .id(102L)
                                .roomId(1L)
                                .accountId(201L)
                                .inviterAccountId(30L)
                                .status("pending")
                                .build(),
                        // Admin in room 2 cannot review another admin's invite, only member 50's invite.
                        RoomJoinRequest.builder()
                                .id(103L)
                                .roomId(2L)
                                .accountId(202L)
                                .inviterAccountId(40L)
                                .status("pending")
                                .build(),
                        RoomJoinRequest.builder()
                                .id(104L)
                                .roomId(2L)
                                .accountId(203L)
                                .inviterAccountId(50L)
                                .status("pending")
                                .build()));

        RoomResponses.ListResponse response = service.mine(new CurrentAccount(10L, CurrentAccount.Source.OWNER));

        assertThat(response.items()).hasSize(2);
        assertThat(response.items().get(0).roomId()).isEqualTo(1L);
        assertThat(response.items().get(0).myRole()).isEqualTo("owner");
        assertThat(response.items().get(0).pendingJoinRequestCount()).isEqualTo(2L);
        assertThat(response.items().get(1).roomId()).isEqualTo(2L);
        assertThat(response.items().get(1).myRole()).isEqualTo("admin");
        assertThat(response.items().get(1).pendingJoinRequestCount()).isEqualTo(1L);
    }

    @Test
    void regularMemberAndAgentAlwaysGetZeroPendingAndSkipRequestQuery() {
        RoomInfo room = RoomInfo.builder()
                .id(1L)
                .name("Alpha")
                .ownerAccountId(99L)
                .createdAt(NOW)
                .build();
        when(accountRoomMapper.selectList(any()))
                .thenReturn(List.of(AccountRoom.builder()
                        .accountId(30L)
                        .roomId(1L)
                        .joinedAt(NOW)
                        .build()));
        when(roomInfoMapper.selectList(any())).thenReturn(List.of(room));
        when(roomMemberMapper.selectList(any()))
                .thenReturn(List.of(RoomMember.builder()
                        .roomId(1L)
                        .accountId(30L)
                        .role("member")
                        .joinedAt(NOW)
                        .build()));

        RoomResponses.ListResponse memberRes = service.mine(new CurrentAccount(30L, CurrentAccount.Source.OWNER));
        RoomResponses.ListResponse agentRes = service.mine(new CurrentAccount(30L, CurrentAccount.Source.AGENT));

        assertThat(memberRes.items().get(0).myRole()).isEqualTo("member");
        assertThat(memberRes.items().get(0).pendingJoinRequestCount()).isZero();
        assertThat(agentRes.items().get(0).myRole()).isEqualTo("member");
        assertThat(agentRes.items().get(0).pendingJoinRequestCount()).isZero();
        verify(roomJoinRequestMapper, never()).selectList(any());
    }
}
