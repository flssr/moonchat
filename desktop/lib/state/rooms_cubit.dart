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
    this.loading = false,
    this.error,
  });

  static const Object _unset = Object();

  final List<Room> rooms;
  final Map<int, RoomDetail> details;
  final Map<int, Paged<RoomMember>> members;
  final Map<int, int> memberCounts;
  final bool loading;
  final String? error;

  RoomsState copyWith({
    List<Room>? rooms,
    Map<int, RoomDetail>? details,
    Map<int, Paged<RoomMember>>? members,
    Map<int, int>? memberCounts,
    bool? loading,
    Object? error = _unset,
  }) => RoomsState(
    rooms: rooms ?? this.rooms,
    details: details ?? this.details,
    members: members ?? this.members,
    memberCounts: memberCounts ?? this.memberCounts,
    loading: loading ?? this.loading,
    error: identical(error, _unset) ? this.error : error as String?,
  );

  @override
  List<Object?> get props => <Object?>[
    rooms,
    details,
    members,
    memberCounts,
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

  int? memberCountOf(int roomId) =>
      state.memberCounts[roomId] ?? state.members[roomId]?.total;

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
    final RoomsState next = state.copyWith(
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

  Future<Room> createRoom(String name, {String? description}) async {
    final (String token, int? _) = _requireSession();
    return _api.createRoom(token: token, name: name, description: description);
  }

  Future<RoomSearchResult> searchRoom(int groupNo) {
    final (String token, int? _) = _requireSession();
    return _api.searchRoom(token: token, groupNo: groupNo);
  }

  Future<bool> joinRoom(int roomId) async {
    final (String token, int? meId) = _requireSession();
    await _api.joinRoom(token: token, roomId: roomId);
    return !_isStale(token, meId);
  }

  Future<bool> addMember(int roomId, int accountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.addMember(token: token, roomId: roomId, accountId: accountId);
    if (_isStale(token, meId)) {
      return false;
    }
    await loadMembers(roomId, force: true);
    return !_isStale(token, meId);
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
          a[i].ownerAccountId != b[i].ownerAccountId) {
        return false;
      }
    }
    return true;
  }
}
