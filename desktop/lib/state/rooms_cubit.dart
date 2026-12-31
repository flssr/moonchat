import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';

class RoomsState extends Equatable {
  const RoomsState({
    this.rooms = const <Room>[],
    this.details = const <int, RoomDetail>{},
    this.members = const <int, Paged<RoomMember>>{},
    this.memberCounts = const <int, int>{},
    this.joinRequests = const <int, List<RoomJoinRequest>>{},
    this.loading = false,
    this.error,
  });

  static const Object _unset = Object();

  final List<Room> rooms;
  final Map<int, RoomDetail> details;
  final Map<int, Paged<RoomMember>> members;
  final Map<int, int> memberCounts;
  final Map<int, List<RoomJoinRequest>> joinRequests;
  final bool loading;
  final String? error;

  RoomsState copyWith({
    List<Room>? rooms,
    Map<int, RoomDetail>? details,
    Map<int, Paged<RoomMember>>? members,
    Map<int, int>? memberCounts,
    Map<int, List<RoomJoinRequest>>? joinRequests,
    bool? loading,
    Object? error = _unset,
  }) => RoomsState(
    rooms: rooms ?? this.rooms,
    details: details ?? this.details,
    members: members ?? this.members,
    memberCounts: memberCounts ?? this.memberCounts,
    joinRequests: joinRequests ?? this.joinRequests,
    loading: loading ?? this.loading,
    error: identical(error, _unset) ? this.error : error as String?,
  );

  @override
  List<Object?> get props => <Object?>[
    rooms,
    details,
    members,
    memberCounts,
    joinRequests,
    loading,
    error,
  ];
}

/// Manages joined rooms, room detail metadata, paginated member lists, and
/// lightweight member count refreshes.
class RoomsCubit extends Cubit<RoomsState> {
  RoomsCubit({
    required this._api,
    required this._currentToken,
    required this._currentAccountId,
    this._onAvatars,
    this._onSilentState,
    this._onLoudState,
  }) : super(const RoomsState());

  final ApiClient _api;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final void Function(Iterable<(int, String?)> entries)? _onAvatars;
  final void Function(RoomsState state)? _onSilentState;
  final void Function()? _onLoudState;

  void _emitSilent(RoomsState next) {
    if (isClosed || next == state) {
      return;
    }
    _onSilentState?.call(next);
    emit(next);
  }

  void _emitLoud(RoomsState next) {
    if (isClosed || next == state) {
      return;
    }
    emit(next);
    _onLoudState?.call();
  }

  bool _isStale(String token, int? accountId) =>
      isClosed || _currentToken() != token || _currentAccountId() != accountId;

  (String, int?) _requireSession() {
    final String? token = _currentToken();
    if (token == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    return (token, _currentAccountId());
  }

  RoomDetail? roomOf(int roomId) => state.details[roomId];

  Paged<RoomMember>? membersOf(int roomId) => state.members[roomId];

  List<RoomJoinRequest> joinRequestsOf(int roomId) =>
      state.joinRequests[roomId] ?? const <RoomJoinRequest>[];

  int? memberCountOf(int roomId) =>
      state.memberCounts[roomId] ?? state.members[roomId]?.total;

  int pendingJoinRequestsOf(int roomId) {
    // The rooms list is refreshed by polling and kept in sync by local actions,
    // so it is the authoritative count; caches only cover rooms not listed.
    for (final Room r in state.rooms) {
      if (r.roomId == roomId) {
        return r.pendingJoinRequests;
      }
    }
    final List<RoomJoinRequest>? loaded = state.joinRequests[roomId];
    if (loaded != null) {
      return loaded.length;
    }
    final RoomDetail? detail = state.details[roomId];
    if (detail != null && detail.myRole != null) {
      return detail.pendingJoinRequests;
    }
    return 0;
  }

  int get totalPendingJoinRequests => state.rooms.fold<int>(
    0,
    (int sum, Room r) => sum + pendingJoinRequestsOf(r.roomId),
  );

  List<Room> _syncRoomPending(int roomId, int pendingCount, {RoomRole? role}) =>
      List<Room>.unmodifiable(<Room>[
        for (final Room r in state.rooms)
          if (r.roomId == roomId)
            r.copyWith(myRole: role, pendingJoinRequests: pendingCount)
          else
            r,
      ]);

  void replaceRooms(List<Room> rooms, {bool silent = true}) {
    final RoomsState next = state.copyWith(
      rooms: List<Room>.unmodifiable(rooms),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void removeRoomCaches(int roomId, {bool silent = true}) {
    final Map<int, RoomDetail> nextDetails = Map<int, RoomDetail>.of(
      state.details,
    )..remove(roomId);
    final Map<int, Paged<RoomMember>> nextMembers =
        Map<int, Paged<RoomMember>>.of(state.members)..remove(roomId);
    final Map<int, int> nextCounts = Map<int, int>.of(state.memberCounts)
      ..remove(roomId);
    final Map<int, List<RoomJoinRequest>> nextRequests =
        Map<int, List<RoomJoinRequest>>.of(state.joinRequests)..remove(roomId);
    final RoomsState next = state.copyWith(
      joinRequests: Map<int, List<RoomJoinRequest>>.unmodifiable(nextRequests),
      details: Map<int, RoomDetail>.unmodifiable(nextDetails),
      members: Map<int, Paged<RoomMember>>.unmodifiable(nextMembers),
      memberCounts: Map<int, int>.unmodifiable(nextCounts),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void clearDetailsAndMembers() {
    _emitSilent(
      state.copyWith(
        details: const <int, RoomDetail>{},
        members: const <int, Paged<RoomMember>>{},
        memberCounts: const <int, int>{},
        joinRequests: const <int, List<RoomJoinRequest>>{},
        loading: false,
        error: null,
      ),
    );
  }

  void reset() => _emitSilent(const RoomsState());

  Future<RoomDetail> loadRoom(int roomId) async {
    final (String token, int? meId) = _requireSession();
    _emitSilent(state.copyWith(loading: true, error: null));
    final RoomDetail detail;
    try {
      detail = await _api.room(token: token, roomId: roomId);
    } on Object catch (e) {
      if (!_isStale(token, meId)) {
        _emitSilent(
          state.copyWith(
            loading: false,
            error: e is ApiException ? e.message : e.toString(),
          ),
        );
      }
      rethrow;
    }
    if (_isStale(token, meId)) {
      return detail;
    }
    final Map<int, RoomDetail> nextDetails = Map<int, RoomDetail>.of(
      state.details,
    )..[roomId] = detail;
    final Map<int, int> nextCounts = Map<int, int>.of(state.memberCounts)
      ..[roomId] = detail.memberCount;
    _emitLoud(
      state.copyWith(
        rooms: _syncRoomPending(
          roomId,
          detail.pendingJoinRequests,
          role: detail.myRole,
        ),
        details: Map<int, RoomDetail>.unmodifiable(nextDetails),
        memberCounts: Map<int, int>.unmodifiable(nextCounts),
        loading: false,
        error: null,
      ),
    );
    return detail;
  }

  Future<void> loadRoomMemberCount(int roomId) async {
    final String? token = _currentToken();
    final int? meId = _currentAccountId();
    if (token == null || meId == null) {
      return;
    }
    // An opened room on a role-aware server also needs role and approval changes.
    if (state.details[roomId]?.myRole != null) {
      return _refreshRoles(token, meId, roomId);
    }
    try {
      final int count = await _api.roomMemberCount(
        token: token,
        roomId: roomId,
      );
      if (_isStale(token, meId)) {
        return;
      }
      final Map<int, int> nextCounts = Map<int, int>.of(state.memberCounts)
        ..[roomId] = count;
      _emitLoud(
        state.copyWith(memberCounts: Map<int, int>.unmodifiable(nextCounts)),
      );
    } on ApiException {
      // Member count is best-effort metadata; keep the previous value.
    }
  }

  Future<void> _refreshRoles(String token, int meId, int roomId) async {
    try {
      final RoomDetail next = await _api.room(token: token, roomId: roomId);
      if (_isStale(token, meId)) {
        return;
      }
      final RoomDetail? old = state.details[roomId];
      final bool roleChanged = old?.myRole != next.myRole;
      if (roleChanged ||
          old?.memberCount != next.memberCount ||
          old?.pendingJoinRequests != next.pendingJoinRequests) {
        _emitLoud(
          state.copyWith(
            rooms: _syncRoomPending(
              roomId,
              next.pendingJoinRequests,
              role: next.myRole,
            ),
            details: Map<int, RoomDetail>.unmodifiable(<int, RoomDetail>{
              ...state.details,
              roomId: next,
            }),
            memberCounts: Map<int, int>.unmodifiable(<int, int>{
              ...state.memberCounts,
              roomId: next.memberCount,
            }),
          ),
        );
      }
      if (roleChanged || old?.memberCount != next.memberCount) {
        await loadMembers(roomId, force: true);
      }
      await loadJoinRequests(roomId);
    } on ApiException {
      // Best-effort like the member count: keep the previous values.
    }
  }

  /// Clears the list for accounts that cannot review, so a demoted admin sees nothing stale.
  Future<void> loadJoinRequests(int roomId) async {
    final (String token, int? meId) = _requireSession();
    final List<RoomJoinRequest> next =
        state.details[roomId]?.myRole?.canReview ?? false
        ? await _api.joinRequests(token: token, roomId: roomId)
        : const <RoomJoinRequest>[];
    if (_isStale(token, meId)) {
      return;
    }
    String ids(List<RoomJoinRequest> items) =>
        items.map((RoomJoinRequest r) => r.requestId).join(',');
    if (ids(next) == ids(joinRequestsOf(roomId)) &&
        state.joinRequests.containsKey(roomId)) {
      return;
    }
    _onAvatars?.call(next.map((RoomJoinRequest r) => (r.accountId, r.avatar)));
    _emitLoud(
      state.copyWith(
        rooms: _syncRoomPending(roomId, next.length),
        joinRequests: Map<int, List<RoomJoinRequest>>.unmodifiable(
          <int, List<RoomJoinRequest>>{...state.joinRequests, roomId: next},
        ),
      ),
    );
  }

  Future<void> setAdmin(
    int roomId,
    int accountId, {
    required bool admin,
  }) async {
    final (String token, int? meId) = _requireSession();
    await _api.setRoomAdmin(
      token: token,
      roomId: roomId,
      accountId: accountId,
      admin: admin,
    );
    if (!_isStale(token, meId)) {
      await loadMembers(roomId, force: true);
    }
  }

  Future<void> reviewJoinRequest(
    int roomId,
    int requestId, {
    required bool approve,
  }) async {
    final (String token, int? meId) = _requireSession();
    try {
      await _api.reviewJoinRequest(
        token: token,
        roomId: roomId,
        requestId: requestId,
        approve: approve,
      );
      if (approve && !_isStale(token, meId)) {
        await loadMembers(roomId, force: true);
      }
    } finally {
      // Also after a failure: another reviewer may have settled it already.
      if (!_isStale(token, meId)) {
        await _reloadRequestsQuietly(roomId);
      }
    }
  }

  Future<void> _reloadRequestsQuietly(int roomId) async {
    try {
      await loadJoinRequests(roomId);
    } on ApiException {
      // The review result matters more than a failed list refresh.
    }
  }

  Future<Paged<RoomMember>> loadMembers(
    int roomId, {
    bool force = false,
  }) async {
    if (!force && state.members.containsKey(roomId)) {
      return state.members[roomId]!;
    }
    final (String token, int? meId) = _requireSession();
    final Paged<RoomMember> page = await _api.members(
      token: token,
      roomId: roomId,
    );
    if (_isStale(token, meId)) {
      return page;
    }
    final Map<int, Paged<RoomMember>> nextMembers =
        Map<int, Paged<RoomMember>>.of(state.members)..[roomId] = page;
    final Map<int, int> nextCounts = Map<int, int>.of(state.memberCounts)
      ..[roomId] = page.total;
    _onAvatars?.call(page.items.map((RoomMember m) => (m.accountId, m.avatar)));
    _emitLoud(
      state.copyWith(
        members: Map<int, Paged<RoomMember>>.unmodifiable(nextMembers),
        memberCounts: Map<int, int>.unmodifiable(nextCounts),
      ),
    );
    return page;
  }

  /// Appends the next page of room members for rooms larger than the initial page size.
  Future<Paged<RoomMember>> loadMoreMembers(int roomId) async {
    final Paged<RoomMember>? current = state.members[roomId];
    if (current == null || current.items.length >= current.total) {
      return loadMembers(roomId, force: current == null);
    }
    final (String token, int? meId) = _requireSession();
    final Paged<RoomMember> next = await _api.members(
      token: token,
      roomId: roomId,
      page: current.page + 1,
      size: current.size,
    );
    if (_isStale(token, meId)) {
      return next;
    }
    final Set<int> seen = current.items
        .map((RoomMember m) => m.accountId)
        .toSet();
    final List<RoomMember> merged = <RoomMember>[
      ...current.items,
      for (final RoomMember m in next.items)
        if (seen.add(m.accountId)) m,
    ];
    final Paged<RoomMember> combined = Paged<RoomMember>(
      items: List<RoomMember>.unmodifiable(merged),
      page: next.page,
      size: next.size,
      total: next.total,
    );
    _onAvatars?.call(next.items.map((RoomMember m) => (m.accountId, m.avatar)));
    _emitLoud(
      state.copyWith(
        members: Map<int, Paged<RoomMember>>.unmodifiable(
          <int, Paged<RoomMember>>{...state.members, roomId: combined},
        ),
        memberCounts: Map<int, int>.unmodifiable(<int, int>{
          ...state.memberCounts,
          roomId: next.total,
        }),
      ),
    );
    return combined;
  }

  Future<Room> createRoom(String name, {String? description}) async {
    final (String token, int? _) = _requireSession();
    return _api.createRoom(token: token, name: name, description: description);
  }

  /// True when the invite waits for approval instead of taking effect.
  Future<bool> addMember(int roomId, int accountId) async {
    final (String token, int? meId) = _requireSession();
    final bool pending = await _api.addMember(
      token: token,
      roomId: roomId,
      accountId: accountId,
    );
    if (!pending && !_isStale(token, meId)) {
      await loadMembers(roomId, force: true);
    }
    return pending;
  }

  Future<bool> leaveRoom(int roomId) async {
    final (String token, int? meId) = _requireSession();
    await _api.leaveRoom(token: token, roomId: roomId);
    if (_isStale(token, meId)) {
      return false;
    }
    removeRoomCaches(roomId);
    return true;
  }

  Future<bool> removeMember(int roomId, int accountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.removeMember(token: token, roomId: roomId, accountId: accountId);
    if (_isStale(token, meId)) {
      return false;
    }
    await loadMembers(roomId, force: true);
    return !_isStale(token, meId);
  }

  static bool sameRooms(List<Room> a, List<Room> b) {
    if (a.length != b.length) {
      return false;
    }
    for (int i = 0; i < a.length; i++) {
      if (a[i].roomId != b[i].roomId ||
          a[i].name != b[i].name ||
          a[i].ownerAccountId != b[i].ownerAccountId ||
          a[i].myRole != b[i].myRole ||
          a[i].pendingJoinRequests != b[i].pendingJoinRequests) {
        return false;
      }
    }
    return true;
  }
}
