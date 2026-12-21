import 'dart:typed_data';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../avatars.dart';
import '../image_cache.dart';
import '../image_processor.dart';
import '../settings/settings.dart';
import 'stickers_cubit.dart';

typedef AvatarImagePutter = Future<void> Function(
  int accountId,
  String objectKey,
  Uint8List bytes,
);

typedef AvatarPreparer = Future<PreparedImage> Function(
  Uint8List bytes, {
  required String contentType,
});

class ProfileState extends Equatable {
  const ProfileState({
    this.avatars = const <int, String>{},
    this.profiles = const <int, Profile>{},
    this.myProfile,
    this.uploadStage,
    this.loading = false,
    this.error,
  });

  static const Object _unset = Object();

  final Map<int, String> avatars;
  final Map<int, Profile> profiles;
  final MyProfile? myProfile;
  final String? uploadStage;
  final bool loading;
  final String? error;

  ProfileState copyWith({
    Map<int, String>? avatars,
    Map<int, Profile>? profiles,
    Object? myProfile = _unset,
    Object? uploadStage = _unset,
    bool? loading,
    Object? error = _unset,
  }) => ProfileState(
    avatars: avatars ?? this.avatars,
    profiles: profiles ?? this.profiles,
    myProfile: identical(myProfile, _unset)
        ? this.myProfile
        : myProfile as MyProfile?,
    uploadStage: identical(uploadStage, _unset)
        ? this.uploadStage
        : uploadStage as String?,
    loading: loading ?? this.loading,
    error: identical(error, _unset) ? this.error : error as String?,
  );

  @override
  List<Object?> get props => <Object?>[
    avatars,
    profiles,
    myProfile,
    uploadStage,
    loading,
    error,
  ];
}

Future<T> _noRetry<T>(Future<T> Function() action) => action();

/// Manages profile reads/updates, avatar cache synchronization, and three-step
/// avatar uploads without holding a `BuildContext`.
class ProfileCubit extends Cubit<ProfileState> {
  ProfileCubit({
    required this._api,
    required this._store,
    required this._currentToken,
    required this._currentAccount,
    UploadRetryRunner? withUploadRetry,
    AvatarImagePutter? putAvatarImage,
    AvatarPreparer? prepareAvatar,
    this._onSilentState,
    this._onLoudState,
  }) : _withUploadRetry = withUploadRetry ?? _noRetry,
       _putAvatarImage = putAvatarImage ?? MediaImageStore.putAvatar,
       _prepareAvatar = prepareAvatar ?? prepareAvatarAsync,
       super(
         ProfileState(
           avatars: Map<int, String>.unmodifiable(_store.loadAvatars()),
         ),
       );

  final ApiClient _api;
  final SettingsStore _store;
  final String? Function() _currentToken;
  final Account? Function() _currentAccount;
  final UploadRetryRunner _withUploadRetry;
  final AvatarImagePutter _putAvatarImage;
  final AvatarPreparer _prepareAvatar;
  final void Function(ProfileState state)? _onSilentState;
  final void Function()? _onLoudState;

  void _emitSilent(ProfileState next) {
    if (isClosed || next == state) {
      return;
    }
    _onSilentState?.call(next);
    emit(next);
  }

  void _emitLoud(ProfileState next) {
    if (isClosed || next == state) {
      return;
    }
    emit(next);
    _onLoudState?.call();
  }

  bool _isStale(String token, int? accountId) =>
      isClosed ||
      _currentToken() != token ||
      _currentAccount()?.accountId != accountId;

  String _requireToken() {
    final String? token = _currentToken();
    if (token == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    return token;
  }

  (String, Account) _requireSession() {
    final String? token = _currentToken();
    final Account? me = _currentAccount();
    if (token == null || me == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    return (token, me);
  }

  String? avatarOf(int accountId) => state.avatars[accountId];

  Profile? profileOf(int accountId) => state.profiles[accountId];

  void replaceAvatars(Map<int, String> avatars, {bool silent = true}) {
    final ProfileState next = state.copyWith(
      avatars: Map<int, String>.unmodifiable(avatars),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  bool syncAvatars(Iterable<(int, String?)> entries, {bool notify = false}) {
    if (isClosed) {
      return false;
    }
    final Map<int, String> next = Map<int, String>.of(state.avatars);
    bool changed = false;
    for (final (int accountId, String? key) in entries) {
      final String? known = normalizeAvatarKey(key);
      if (next[accountId] == known) {
        continue;
      }
      if (known == null) {
        next.remove(accountId);
      } else {
        next[accountId] = known;
      }
      changed = true;
    }
    if (!changed) {
      return false;
    }
    _store.saveAvatars(next);
    final ProfileState updated = state.copyWith(
      avatars: Map<int, String>.unmodifiable(next),
    );
    if (notify) {
      _emitLoud(updated);
    } else {
      _emitSilent(updated);
    }
    return true;
  }

  void removeProfile(int accountId) {
    if (!state.profiles.containsKey(accountId)) {
      return;
    }
    final Map<int, Profile> next = Map<int, Profile>.of(state.profiles)
      ..remove(accountId);
    _emitSilent(state.copyWith(profiles: Map<int, Profile>.unmodifiable(next)));
  }

  void clearProfiles() {
    _emitSilent(
      state.copyWith(
        profiles: const <int, Profile>{},
        myProfile: null,
        uploadStage: null,
        loading: false,
        error: null,
      ),
    );
  }

  Future<Profile> loadProfile(int accountId) async {
    final String token = _requireToken();
    final int? meId = _currentAccount()?.accountId;
    _emitSilent(state.copyWith(loading: true, error: null));
    final Profile profile;
    try {
      profile = await _api.profile(token: token, accountId: accountId);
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
      return profile;
    }
    final Map<int, Profile> nextProfiles = Map<int, Profile>.of(state.profiles)
      ..[accountId] = profile;
    final Map<int, String> nextAvatars = _mergeAvatar(
      accountId,
      profile.avatar,
    );
    _emitLoud(
      state.copyWith(
        profiles: Map<int, Profile>.unmodifiable(nextProfiles),
        avatars: nextAvatars,
        loading: false,
        error: null,
      ),
    );
    return profile;
  }

  Future<MyProfile> fetchMyProfile() async {
    final String token = _requireToken();
    final int? meId = _currentAccount()?.accountId;
    final MyProfile profile = await _api.myProfile(token);
    if (_isStale(token, meId)) {
      return profile;
    }
    final Map<int, String> nextAvatars = _mergeAvatar(
      profile.accountId,
      profile.avatar,
    );
    _emitSilent(state.copyWith(myProfile: profile, avatars: nextAvatars));
    return profile;
  }

  /// Returns `null` when the session changed while the update was in flight.
  Future<MyProfile?> updateProfile({
    required String displayName,
    required String gender,
    DateTime? birthday,
  }) async {
    final (String token, Account current) = _requireSession();
    final MyProfile updated = await _api.updateProfile(
      token: token,
      displayName: displayName,
      gender: gender,
      birthday: birthday,
    );
    if (_isStale(token, current.accountId)) {
      return null;
    }
    // Reject incomplete payloads so a mismatched backend never looks saved.
    if (updated.displayName.isEmpty || updated.gender == null) {
      throw ApiException(
        code: 'upstream_unavailable',
        message: 'profile fields missing',
      );
    }
    final Map<int, String> nextAvatars = _mergeAvatar(
      current.accountId,
      updated.avatar,
    );
    _emitSilent(state.copyWith(myProfile: updated, avatars: nextAvatars));
    return updated;
  }

  Future<void> updateAvatar(String? key) async {
    final (String token, Account current) = _requireSession();
    final String? saved = await _api.updateAvatar(token: token, avatar: key);
    if (_isStale(token, current.accountId)) {
      return;
    }
    final Map<int, String> nextAvatars = _mergeAvatar(current.accountId, saved);
    _emitLoud(state.copyWith(avatars: nextAvatars));
  }

  /// Runs the three-step avatar upload (prepare, ticket/PUT, confirm) and
  /// writes the new bytes through disk cache before notifying listeners.
  Future<String> uploadAvatar({
    required Uint8List bytes,
    required String contentType,
    bool alreadyPrepared = false,
    void Function(String stage)? onStage,
  }) async {
    final (String token, Account current) = _requireSession();
    void reportStage(String stage) {
      onStage?.call(stage);
      if (!_isStale(token, current.accountId)) {
        _emitSilent(state.copyWith(uploadStage: stage));
      }
    }

    try {
      final PreparedImage prepared;
      if (alreadyPrepared) {
        prepared = PreparedImage(
          bytes: bytes,
          contentType: contentType,
          sha256: sha256Hex(bytes),
        );
      } else {
        reportStage('正在压缩图片');
        prepared = await _prepareAvatar(bytes, contentType: contentType);
        if (_isStale(token, current.accountId)) {
          throw ApiException(code: 'upload_failed', message: 'session changed');
        }
      }
      reportStage('申请上传凭证');
      final UploadTicket ticket = await _withUploadRetry(
        () => _api.createAvatarUploadTicket(
          token: token,
          contentType: prepared.contentType,
          sizeBytes: prepared.bytes.length,
          contentSha256: prepared.sha256,
        ),
      );
      if (_isStale(token, current.accountId)) {
        throw ApiException(code: 'upload_failed', message: 'session changed');
      }
      if (!ticket.alreadyExists) {
        final String? uploadUrl = ticket.uploadUrl;
        if (uploadUrl == null || uploadUrl.isEmpty) {
          throw ApiException(
            code: 'upload_failed',
            message: 'missing upload_url',
          );
        }
        reportStage('上传图片');
        await _withUploadRetry(
          () => _api.uploadToUrl(
            url: uploadUrl,
            contentType: prepared.contentType,
            bytes: prepared.bytes,
          ),
        );
        if (_isStale(token, current.accountId)) {
          throw ApiException(code: 'upload_failed', message: 'session changed');
        }
      }
      reportStage('保存头像');
      final String? saved = await _withUploadRetry(
        () => _api.updateAvatar(
          token: token,
          avatar: ticket.objectKey,
          contentSha256: prepared.sha256,
          contentType: prepared.contentType,
          sizeBytes: prepared.bytes.length,
        ),
      );
      if (_isStale(token, current.accountId)) {
        throw ApiException(code: 'upload_failed', message: 'session changed');
      }
      if (saved == null) {
        throw ApiException(code: 'upload_failed', message: 'avatar not saved');
      }
      // Write through disk cache first so the first render hits local bytes.
      await _putAvatarImage(current.accountId, saved, prepared.bytes);
      if (_isStale(token, current.accountId)) {
        throw ApiException(code: 'upload_failed', message: 'session changed');
      }
      final Map<int, String> nextAvatars = _mergeAvatar(
        current.accountId,
        saved,
      );
      _emitLoud(state.copyWith(avatars: nextAvatars, uploadStage: null));
      return saved;
    } on Object {
      if (!_isStale(token, current.accountId)) {
        _emitSilent(state.copyWith(uploadStage: null));
      }
      rethrow;
    }
  }

  Map<int, String> _mergeAvatar(int accountId, String? key) {
    final String? known = normalizeAvatarKey(key);
    if (state.avatars[accountId] == known) {
      return state.avatars;
    }
    final Map<int, String> next = Map<int, String>.of(state.avatars);
    if (known == null) {
      next.remove(accountId);
    } else {
      next[accountId] = known;
    }
    _store.saveAvatars(next);
    return Map<int, String>.unmodifiable(next);
  }
}
