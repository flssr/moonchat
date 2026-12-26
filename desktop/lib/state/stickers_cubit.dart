import 'dart:typed_data';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../image_cache.dart';
import '../image_processor.dart';
import '../sticker_cache.dart';

typedef UploadRetryRunner = Future<T> Function<T>(Future<T> Function() action);

typedef StickerImagePutter = Future<void> Function(
  String stickerId,
  Uint8List bytes,
);

typedef StickerPreparer = Future<PreparedImage> Function(
  Uint8List bytes, {
  required String contentType,
});

sealed class StickersState extends Equatable {
  const StickersState();

  List<StickerPack> get packs => const <StickerPack>[];
  String? get etag => null;
  List<String> get recentIds => const <String>[];
  bool get hasCache => false;
  bool get loading => false;
  String? get error => null;

  @override
  List<Object?> get props => const <Object?>[];
}

final class StickersInitial extends StickersState {
  const StickersInitial();
}

final class StickersLoaded extends StickersState {
  const StickersLoaded({
    required this.packs,
    this.etag,
    this.recentIds = const <String>[],
    this.hasCache = true,
    this.loading = false,
    this.error,
  });

  @override
  final List<StickerPack> packs;
  @override
  final String? etag;
  @override
  final List<String> recentIds;
  @override
  final bool hasCache;
  @override
  final bool loading;
  @override
  final String? error;

  @override
  List<Object?> get props => <Object?>[
    packs,
    etag,
    recentIds,
    hasCache,
    loading,
    error,
  ];
}

Future<T> _noRetry<T>(Future<T> Function() action) => action();

/// Manages personal sticker packs, ETag-validated disk cache, recent usage,
/// and three-step sticker uploads without holding a `BuildContext`.
class StickersCubit extends Cubit<StickersState> {
  StickersCubit({
    required this._api,
    required this._cache,
    required this._currentToken,
    required this._currentAccountId,
    UploadRetryRunner? withUploadRetry,
    StickerImagePutter? putStickerImage,
    StickerPreparer? prepareSticker,
    this._onSilentState,
    this._onLoudState,
  }) : _withUploadRetry = withUploadRetry ?? _noRetry,
       _putStickerImage = putStickerImage ?? MediaImageStore.putSticker,
       _prepareSticker = prepareSticker ?? prepareStickerAsync,
       super(const StickersInitial());

  static const int kRecentStickerLimit = 24;

  final ApiClient _api;
  final StickerCacheStore _cache;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final UploadRetryRunner _withUploadRetry;
  final StickerImagePutter _putStickerImage;
  final StickerPreparer _prepareSticker;
  final void Function(StickersState state)? _onSilentState;
  final void Function()? _onLoudState;

  void _emitSilent(StickersState next) {
    if (isClosed || next == state) {
      return;
    }
    _onSilentState?.call(next);
    emit(next);
  }

  void _emitLoud(StickersState next) {
    if (isClosed || next == state) {
      return;
    }
    emit(next);
    _onLoudState?.call();
  }

  bool _isStale(String token, int accountId) =>
      isClosed || _currentToken() != token || _currentAccountId() != accountId;

  (String, int) _requireSession() {
    final String? token = _currentToken();
    final int? meId = _currentAccountId();
    if (token == null || meId == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    return (token, meId);
  }

  void _saveCache(
    int accountId, {
    required List<StickerPack> packs,
    required String? etag,
    required List<String> recentIds,
  }) {
    _cache.save(
      accountId,
      StickerCacheSnapshot(packs: packs, etag: etag, recentIds: recentIds),
    );
  }

  StickersLoaded _asLoaded({
    required List<StickerPack> packs,
    required String? etag,
    required List<String> recentIds,
    bool hasCache = true,
    bool loading = false,
    String? error,
  }) => StickersLoaded(
    packs: List<StickerPack>.unmodifiable(packs),
    etag: etag,
    recentIds: List<String>.unmodifiable(recentIds),
    hasCache: hasCache,
    loading: loading,
    error: error,
  );

  void restoreCache(int accountId) {
    final StickerCacheSnapshot? cached = _cache.load(accountId);
    if (cached == null) {
      _emitSilent(const StickersInitial());
      return;
    }
    _emitSilent(
      _asLoaded(
        packs: cached.packs,
        etag: cached.etag,
        recentIds: cached.recentIds,
      ),
    );
  }

  /// Hydrates the current account's disk cache once before opening the panel.
  bool primeCache([int? accountId]) {
    if (state.hasCache) {
      return true;
    }
    final int? meId = accountId ?? _currentAccountId();
    if (meId == null) {
      return false;
    }
    final StickerCacheSnapshot? cached = _cache.load(meId);
    if (cached == null) {
      return false;
    }
    _emitSilent(
      _asLoaded(
        packs: cached.packs,
        etag: cached.etag,
        recentIds: cached.recentIds,
      ),
    );
    return true;
  }

  void reset({bool clearStore = false}) {
    _emitSilent(const StickersInitial());
    if (clearStore) {
      _cache.clearAll();
    }
  }

  void replacePacks(List<StickerPack> packs) {
    _emitLoud(
      _asLoaded(
        packs: packs,
        etag: state.etag,
        recentIds: state.recentIds,
        hasCache: state.hasCache,
        loading: state.loading,
        error: state.error,
      ),
    );
  }

  void noteStickerUsed(String stickerId) {
    final int? meId = _currentAccountId();
    if (meId == null || isClosed) {
      return;
    }
    final List<String> nextRecent = List<String>.unmodifiable(
      <String>[
        stickerId,
        ...state.recentIds.where((String id) => id != stickerId),
      ].take(kRecentStickerLimit),
    );
    _saveCache(
      meId,
      packs: state.packs,
      etag: state.etag,
      recentIds: nextRecent,
    );
    // Preserve `state.packs` identity so panels watching reference changes skip rebuilds.
    _emitLoud(
      StickersLoaded(
        packs: state.packs,
        etag: state.etag,
        recentIds: nextRecent,
        hasCache: state.hasCache,
        loading: state.loading,
        error: state.error,
      ),
    );
  }

  Future<bool> loadStickerPacks({bool force = false}) async {
    final String? token = _currentToken();
    final int? meId = _currentAccountId();
    if (token == null || meId == null) {
      return false;
    }
    // Emit loading silently so 304 checks do not trigger facade rebuilds.
    _emitSilent(
      StickersLoaded(
        packs: state.packs,
        etag: state.etag,
        recentIds: state.recentIds,
        hasCache: state.hasCache,
        loading: true,
      ),
    );
    final StickerPacksResult result;
    try {
      result = await _api.stickerPacks(
        token,
        ifNoneMatch: force ? null : state.etag,
      );
    } on Object catch (e) {
      if (!_isStale(token, meId)) {
        _emitSilent(
          StickersLoaded(
            packs: state.packs,
            etag: state.etag,
            recentIds: state.recentIds,
            hasCache: state.hasCache,
            loading: false,
            error: e is ApiException ? e.message : e.toString(),
          ),
        );
      }
      rethrow;
    }
    if (_isStale(token, meId)) {
      return false;
    }
    if (result.notModified) {
      final String? nextEtag = result.etag ?? state.etag;
      if (result.etag != null && result.etag != state.etag) {
        _saveCache(
          meId,
          packs: state.packs,
          etag: nextEtag,
          recentIds: state.recentIds,
        );
      }
      _emitSilent(
        StickersLoaded(
          packs: state.packs,
          etag: nextEtag,
          recentIds: state.recentIds,
          hasCache: state.hasCache,
          loading: false,
        ),
      );
      return false;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(
      result.packs ?? const <StickerPack>[],
    );
    final bool changed =
        !state.hasCache || !_sameStickerPacks(state.packs, next);
    _saveCache(
      meId,
      packs: next,
      etag: result.etag,
      recentIds: state.recentIds,
    );
    final StickersLoaded updated = StickersLoaded(
      packs: next,
      etag: result.etag,
      recentIds: state.recentIds,
      hasCache: true,
      loading: false,
    );
    if (changed) {
      _emitLoud(updated);
    } else {
      _emitSilent(updated);
    }
    return changed;
  }

  Future<StickerPack> createStickerPack(String name) async {
    final (String token, int meId) = _requireSession();
    final VersionedResult<StickerPack> created = await _api.createStickerPack(
      token: token,
      name: name,
    );
    if (_isStale(token, meId)) {
      return created.value;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(<StickerPack>[
      // Match the server order: own packs first, the built-in one last.
      ...state.packs.where((StickerPack p) => !p.isBuiltin),
      created.value,
      ...state.packs.where((StickerPack p) => p.isBuiltin),
    ]);
    _saveCache(
      meId,
      packs: next,
      etag: created.etag,
      recentIds: state.recentIds,
    );
    _emitLoud(
      StickersLoaded(
        packs: next,
        etag: created.etag,
        recentIds: state.recentIds,
        hasCache: true,
      ),
    );
    return created.value;
  }

  Future<void> renameStickerPack(int packId, String name) async {
    final (String token, int meId) = _requireSession();
    final String? etag = await _api.renameStickerPack(
      token: token,
      packId: packId,
      name: name,
    );
    if (_isStale(token, meId)) {
      return;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(
      state.packs.map(
        (StickerPack p) => p.packId == packId
            ? StickerPack(
                packId: p.packId,
                name: name,
                createdAt: p.createdAt,
                stickers: p.stickers,
              )
            : p,
      ),
    );
    _saveCache(meId, packs: next, etag: etag, recentIds: state.recentIds);
    _emitLoud(
      StickersLoaded(
        packs: next,
        etag: etag,
        recentIds: state.recentIds,
        hasCache: true,
      ),
    );
  }

  Future<void> deleteStickerPack(int packId) async {
    final (String token, int meId) = _requireSession();
    final String? etag = await _api.deleteStickerPack(
      token: token,
      packId: packId,
    );
    if (_isStale(token, meId)) {
      return;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(
      state.packs.where((StickerPack p) => p.packId != packId),
    );
    _saveCache(meId, packs: next, etag: etag, recentIds: state.recentIds);
    _emitLoud(
      StickersLoaded(
        packs: next,
        etag: etag,
        recentIds: state.recentIds,
        hasCache: true,
      ),
    );
  }

  /// Uploads a sticker using a ticket-issued UUID so retries reconcile 409
  /// responses without inserting duplicate rows.
  Future<Sticker> uploadSticker({
    required int packId,
    required Uint8List bytes,
    required String contentType,
    bool alreadyPrepared = false,
    String? reuseStickerId,
    void Function(String stage)? onStage,
    void Function(String stickerId)? onTicketIssued,
  }) async {
    final (String token, int meId) = _requireSession();
    final PreparedImage prepared;
    if (alreadyPrepared) {
      prepared = PreparedImage(
        bytes: bytes,
        contentType: contentType,
        sha256: sha256Hex(bytes),
      );
    } else {
      onStage?.call('正在压缩表情');
      prepared = await _prepareSticker(bytes, contentType: contentType);
      if (_isStale(token, meId)) {
        throw ApiException(code: 'upload_failed', message: 'session changed');
      }
    }
    onStage?.call('申请上传凭证');
    final UploadTicket ticket = await _withUploadRetry(
      () => _api.createStickerUploadTicket(
        token: token,
        packId: packId,
        contentType: prepared.contentType,
        sizeBytes: prepared.bytes.length,
        contentSha256: prepared.sha256,
      ),
    );
    if (_isStale(token, meId)) {
      throw ApiException(code: 'upload_failed', message: 'session changed');
    }
    final String? issuedId = ticket.stickerId;
    if (issuedId != null && issuedId.isNotEmpty && reuseStickerId == null) {
      onTicketIssued?.call(issuedId);
    }
    final String stickerId = reuseStickerId ?? issuedId ?? '';
    if (stickerId.isEmpty) {
      throw ApiException(code: 'upload_failed', message: 'missing sticker_id');
    }
    if (!ticket.alreadyExists) {
      final String? uploadUrl = ticket.uploadUrl;
      if (uploadUrl == null || uploadUrl.isEmpty) {
        throw ApiException(
          code: 'upload_failed',
          message: 'missing upload_url',
        );
      }
      onStage?.call('上传表情');
      await _withUploadRetry(
        () => _api.uploadToUrl(
          url: uploadUrl,
          contentType: prepared.contentType,
          bytes: prepared.bytes,
        ),
      );
      if (_isStale(token, meId)) {
        throw ApiException(code: 'upload_failed', message: 'session changed');
      }
    }
    onStage?.call('保存表情');
    final VersionedResult<Sticker> added;
    try {
      added = await _withUploadRetry(
        () => _api.addSticker(
          token: token,
          packId: packId,
          stickerId: stickerId,
          objectKey: ticket.objectKey,
          contentSha256: prepared.sha256,
          contentType: prepared.contentType,
          sizeBytes: prepared.bytes.length,
        ),
      );
    } on ApiException catch (e) {
      // A conflict on a fresh ticket UUID means an earlier commit succeeded and its response was lost.
      if (e.code != 'conflict' || _isStale(token, meId)) {
        rethrow;
      }
      await loadStickerPacks(force: true);
      if (_isStale(token, meId)) {
        rethrow;
      }
      final Sticker? committed = _stickerById(stickerId);
      if (committed == null) {
        rethrow;
      }
      await _putStickerImage(stickerId, prepared.bytes);
      return committed;
    }
    if (_isStale(token, meId)) {
      return added.value;
    }
    await _putStickerImage(added.value.stickerId, prepared.bytes);
    if (_isStale(token, meId)) {
      return added.value;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(
      state.packs.map(
        (StickerPack p) => p.packId == packId
            ? StickerPack(
                packId: p.packId,
                name: p.name,
                createdAt: p.createdAt,
                stickers: List<Sticker>.unmodifiable(<Sticker>[
                  ...p.stickers,
                  added.value,
                ]),
              )
            : p,
      ),
    );
    _saveCache(meId, packs: next, etag: added.etag, recentIds: state.recentIds);
    _emitLoud(
      StickersLoaded(
        packs: next,
        etag: added.etag,
        recentIds: state.recentIds,
        hasCache: true,
      ),
    );
    return added.value;
  }

  Future<void> deleteSticker({
    required int packId,
    required String stickerId,
  }) async {
    final (String token, int meId) = _requireSession();
    final String? etag = await _api.deleteSticker(
      token: token,
      packId: packId,
      stickerId: stickerId,
    );
    if (_isStale(token, meId)) {
      return;
    }
    final List<StickerPack> next = List<StickerPack>.unmodifiable(
      state.packs.map(
        (StickerPack p) => p.packId == packId
            ? StickerPack(
                packId: p.packId,
                name: p.name,
                createdAt: p.createdAt,
                stickers: List<Sticker>.unmodifiable(
                  p.stickers.where((Sticker s) => s.stickerId != stickerId),
                ),
              )
            : p,
      ),
    );
    _saveCache(meId, packs: next, etag: etag, recentIds: state.recentIds);
    _emitLoud(
      StickersLoaded(
        packs: next,
        etag: etag,
        recentIds: state.recentIds,
        hasCache: true,
      ),
    );
  }

  Sticker? _stickerById(String stickerId) {
    for (final StickerPack pack in state.packs) {
      for (final Sticker sticker in pack.stickers) {
        if (sticker.stickerId == stickerId) {
          return sticker;
        }
      }
    }
    return null;
  }

  static bool _sameStickerPacks(List<StickerPack> a, List<StickerPack> b) {
    if (a.length != b.length) {
      return false;
    }
    for (int i = 0; i < a.length; i++) {
      if (a[i].packId != b[i].packId ||
          a[i].name != b[i].name ||
          a[i].stickers.length != b[i].stickers.length) {
        return false;
      }
      for (int j = 0; j < a[i].stickers.length; j++) {
        if (a[i].stickers[j].stickerId != b[i].stickers[j].stickerId ||
            a[i].stickers[j].contentType != b[i].stickers[j].contentType ||
            a[i].stickers[j].sizeBytes != b[i].stickers[j].sizeBytes) {
          return false;
        }
      }
    }
    return true;
  }
}
