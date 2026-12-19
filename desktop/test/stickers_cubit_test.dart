import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:bloc_test/bloc_test.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/state/stickers_cubit.dart';
import 'package:mondchat/sticker_cache.dart';

class _MemoryStickerCache implements StickerCacheStore {
  final Map<int, StickerCacheSnapshot> snapshots =
      <int, StickerCacheSnapshot>{};
  int clearedAll = 0;

  @override
  StickerCacheSnapshot? load(int accountId) => snapshots[accountId];

  @override
  void save(int accountId, StickerCacheSnapshot snapshot) {
    snapshots[accountId] = snapshot;
  }

  @override
  void clear(int accountId) {
    snapshots.remove(accountId);
  }

  @override
  void clearAll() {
    clearedAll++;
    snapshots.clear();
  }
}

http.Response _json(Object? body, {int status = 200, String? etag}) =>
    http.Response(
      jsonEncode(body),
      status,
      headers: <String, String>{
        'content-type': 'application/json; charset=utf-8',
        'etag': ?etag,
      },
    );

Map<String, Object?> _stickerJson(String id) => <String, Object?>{
  'sticker_id': id,
  'content_type': 'image/webp',
  'size_bytes': 4,
  'created_at': '2026-12-09T00:00:00Z',
};

Map<String, Object?> _packJson(
  int packId,
  String name, [
  List<String> stickerIds = const <String>[],
]) => <String, Object?>{
  'pack_id': packId,
  'name': name,
  'created_at': '2026-12-09T00:00:00Z',
  'stickers': stickerIds.map(_stickerJson).toList(growable: false),
};

const StickerPack _cachedPack = StickerPack(
  packId: 1,
  name: 'Cached',
  createdAt: null,
  stickers: <Sticker>[],
);

void main() {
  late _MemoryStickerCache cache;
  late List<StickersState> silentStates;
  late List<String> storedImages;

  StickersCubit buildCubit(
    Future<http.Response> Function(http.Request req) handler, {
    String? token = 'jwt-1',
    int? accountId = 7,
  }) => StickersCubit(
    api: ApiClient(baseUrl: 'http://mock.local', client: MockClient(handler)),
    cache: cache,
    currentToken: () => token,
    currentAccountId: () => accountId,
    putStickerImage: (String id, Uint8List _) async => storedImages.add(id),
    onSilentState: silentStates.add,
  );

  setUp(() {
    cache = _MemoryStickerCache();
    silentStates = <StickersState>[];
    storedImages = <String>[];
  });

  test('starts in StickersInitial', () async {
    final StickersCubit cubit = buildCubit((_) async => _json(<Object>[]));
    addTearDown(cubit.close);
    expect(cubit.state, const StickersInitial());
    expect(cubit.state.hasCache, isFalse);
  });

  blocTest<StickersCubit, StickersState>(
    'loadStickerPacks populates state and cache on 200',
    build: () => buildCubit(
      (_) async => _json(<String, Object?>{
        'items': <Object?>[
          _packJson(7, 'Daily', <String>['s-1']),
        ],
      }, etag: '"v1"'),
    ),
    act: (StickersCubit cubit) => cubit.loadStickerPacks(),
    expect: () => <Object>[
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.loading, 'loading', isTrue)
          .having((StickersLoaded s) => s.hasCache, 'hasCache', isFalse),
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.loading, 'loading', isFalse)
          .having((StickersLoaded s) => s.hasCache, 'hasCache', isTrue)
          .having((StickersLoaded s) => s.etag, 'etag', '"v1"')
          .having(
            (StickersLoaded s) => s.packs.single.name,
            'pack name',
            'Daily',
          )
          .having(
            (StickersLoaded s) => s.packs.single.stickers.single.stickerId,
            'stickerId',
            's-1',
          ),
    ],
    verify: (_) {
      expect(cache.load(7)?.etag, '"v1"');
      expect(cache.load(7)?.packs.single.packId, 7);
      expect(silentStates, hasLength(1));
    },
  );

  test(
    'loadStickerPacks keeps silent states on 304 and updates etag',
    () async {
      cache.save(
        7,
        const StickerCacheSnapshot(
          packs: <StickerPack>[_cachedPack],
          etag: '"v1"',
        ),
      );
      String? sentHeader;
      final StickersCubit cubit = buildCubit((http.Request req) async {
        sentHeader = req.headers['if-none-match'];
        return http.Response(
          '',
          304,
          headers: <String, String>{'etag': '"v2"'},
        );
      });
      addTearDown(cubit.close);

      expect(cubit.primeCache(), isTrue);
      expect(cubit.primeCache(), isTrue);
      silentStates.clear();

      final bool changed = await cubit.loadStickerPacks();
      expect(changed, isFalse);
      expect(sentHeader, '"v1"');
      expect(cubit.state.etag, '"v2"');
      expect(cache.load(7)?.etag, '"v2"');
      expect(silentStates, hasLength(2));
    },
  );

  blocTest<StickersCubit, StickersState>(
    'create, rename, upload, delete sticker, and delete pack mutate state',
    build: () => buildCubit((http.Request req) async {
      final String path = req.url.path;
      if (req.method == 'POST' && path == '/api/sticker-packs') {
        return _json(_packJson(9, 'New'), status: 201, etag: '"e1"');
      }
      if (req.method == 'PATCH' && path == '/api/sticker-packs/9') {
        return _json(_packJson(9, 'Renamed'), etag: '"e2"');
      }
      if (req.method == 'POST' &&
          path == '/api/sticker-packs/9/stickers/upload-ticket') {
        return _json(<String, Object?>{
          'sticker_id': 'u-1',
          'object_key': 'stickers/9/obj.webp',
          'already_exists': true,
        });
      }
      if (req.method == 'POST' && path == '/api/sticker-packs/9/stickers') {
        return _json(_stickerJson('u-1'), status: 201, etag: '"e3"');
      }
      if (req.method == 'DELETE' &&
          path == '/api/sticker-packs/9/stickers/u-1') {
        return http.Response(
          '',
          204,
          headers: <String, String>{'etag': '"e4"'},
        );
      }
      if (req.method == 'DELETE' && path == '/api/sticker-packs/9') {
        return http.Response(
          '',
          204,
          headers: <String, String>{'etag': '"e5"'},
        );
      }
      return http.Response('{}', 404);
    }),
    act: (StickersCubit cubit) async {
      await cubit.createStickerPack('New');
      await cubit.renameStickerPack(9, 'Renamed');
      await cubit.uploadSticker(
        packId: 9,
        bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/webp',
        alreadyPrepared: true,
      );
      await cubit.deleteSticker(packId: 9, stickerId: 'u-1');
      await cubit.deleteStickerPack(9);
    },
    expect: () => <Object>[
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.packs.single.name, 'name', 'New')
          .having((StickersLoaded s) => s.etag, 'etag', '"e1"'),
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.packs.single.name, 'name', 'Renamed')
          .having((StickersLoaded s) => s.etag, 'etag', '"e2"'),
      isA<StickersLoaded>()
          .having(
            (StickersLoaded s) => s.packs.single.stickers.single.stickerId,
            'stickerId',
            'u-1',
          )
          .having((StickersLoaded s) => s.etag, 'etag', '"e3"'),
      isA<StickersLoaded>()
          .having(
            (StickersLoaded s) => s.packs.single.stickers,
            'empty',
            isEmpty,
          )
          .having((StickersLoaded s) => s.etag, 'etag', '"e4"'),
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.packs, 'empty', isEmpty)
          .having((StickersLoaded s) => s.etag, 'etag', '"e5"'),
    ],
    verify: (_) {
      expect(storedImages, <String>['u-1']);
      expect(cache.load(7)?.etag, '"e5"');
    },
  );

  test('noteStickerUsed deduplicates, moves latest first, and caps limit', () {
    final StickersCubit cubit = buildCubit((_) async => _json(<Object>[]));
    addTearDown(cubit.close);

    cubit.replacePacks(const <StickerPack>[_cachedPack]);
    final List<StickerPack> packsBefore = cubit.state.packs;

    for (int i = 0; i < StickersCubit.kRecentStickerLimit + 3; i++) {
      cubit.noteStickerUsed('id-$i');
    }
    cubit.noteStickerUsed('id-10');

    expect(cubit.state.recentIds, hasLength(StickersCubit.kRecentStickerLimit));
    expect(cubit.state.recentIds.first, 'id-10');
    expect(
      cubit.state.recentIds.where((String id) => id == 'id-10'),
      hasLength(1),
    );
    expect(identical(cubit.state.packs, packsBefore), isTrue);
    expect(cache.load(7)?.recentIds.first, 'id-10');
  });

  blocTest<StickersCubit, StickersState>(
    'loadStickerPacks records error silently and rethrows on failure',
    build: () => buildCubit(
      (_) async => _json(<String, Object?>{
        'code': 'server_error',
        'message': 'boom',
      }, status: 500),
    ),
    act: (StickersCubit cubit) async {
      await expectLater(cubit.loadStickerPacks(), throwsA(isA<ApiException>()));
    },
    expect: () => <Object>[
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.loading, 'loading', isTrue)
          .having((StickersLoaded s) => s.error, 'error', isNull),
      isA<StickersLoaded>()
          .having((StickersLoaded s) => s.loading, 'loading', isFalse)
          .having((StickersLoaded s) => s.hasCache, 'hasCache', isFalse)
          .having((StickersLoaded s) => s.error, 'error', 'boom'),
    ],
    verify: (_) {
      expect(silentStates, hasLength(2));
    },
  );

  test(
    'async load completing after close does not emit or save cache',
    () async {
      final Completer<http.Response> completer = Completer<http.Response>();
      final StickersCubit cubit = buildCubit((_) => completer.future);

      final Future<bool> pending = cubit.loadStickerPacks();
      await cubit.close();
      completer.complete(
        _json(<String, Object?>{
          'items': <Object?>[_packJson(1, 'Late')],
        }, etag: '"late"'),
      );

      expect(await pending, isFalse);
      expect(cache.load(7), isNull);
    },
  );

  test('reset clears store when requested', () async {
    cache.save(
      7,
      const StickerCacheSnapshot(
        packs: <StickerPack>[_cachedPack],
        etag: '"v1"',
      ),
    );
    final StickersCubit cubit = buildCubit((_) async => _json(<Object>[]));
    addTearDown(cubit.close);

    cubit.restoreCache(7);
    expect(cubit.state.hasCache, isTrue);

    cubit.reset(clearStore: true);
    expect(cubit.state, const StickersInitial());
    expect(cache.clearedAll, 1);
    expect(cache.load(7), isNull);
  });

  test('uploadSticker 409 after account switch skips loadStickerPacks and preserves new account', () async {
    String token = 'jwt-a';
    int accountId = 7;
    int packListCalls = 0;
    final Completer<void> addStickerStarted = Completer<void>();
    final Completer<http.Response> addStickerCompleter =
        Completer<http.Response>();
    final StickersCubit cubit = StickersCubit(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
            packListCalls++;
            return _json(<String, Object?>{
              'items': <Object?>[_packJson(99, 'AccountB')],
            }, etag: '"b1"');
          }
          if (req.method == 'POST' &&
              req.url.path == '/api/sticker-packs/1/stickers/upload-ticket') {
            return _json(<String, Object?>{
              'sticker_id': 's-conflict',
              'object_key': 'stickers/1/obj.webp',
              'already_exists': true,
            });
          }
          if (req.method == 'POST' &&
              req.url.path == '/api/sticker-packs/1/stickers') {
            addStickerStarted.complete();
            return addStickerCompleter.future;
          }
          return http.Response('{}', 404);
        }),
      ),
      cache: cache,
      currentToken: () => token,
      currentAccountId: () => accountId,
      putStickerImage: (String id, Uint8List _) async => storedImages.add(id),
      onSilentState: silentStates.add,
    );
    addTearDown(cubit.close);

    final Future<Sticker> pending = cubit.uploadSticker(
      packId: 1,
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
    );
    await addStickerStarted.future;

    // Switch to account B before account A's commit returns 409.
    token = 'jwt-b';
    accountId = 8;
    const StickerPack accountBPack = StickerPack(
      packId: 2,
      name: 'B',
      createdAt: null,
      stickers: <Sticker>[],
    );
    cache.save(
      8,
      const StickerCacheSnapshot(
        packs: <StickerPack>[accountBPack],
        etag: '"b0"',
      ),
    );
    cubit.restoreCache(8);

    addStickerCompleter.complete(
      _json(<String, Object?>{
        'code': 'conflict',
        'message': 'already exists',
      }, status: 409),
    );

    await expectLater(
      pending,
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'conflict',
        ),
      ),
    );
    expect(packListCalls, 0);
    expect(storedImages, isEmpty);
    expect(cubit.state.packs, <StickerPack>[accountBPack]);
    expect(cache.load(8)?.etag, '"b0"');
  });

  test('uploadSticker stops after ticket step when account switches', () async {
    String token = 'jwt-a';
    int accountId = 7;
    bool uploadCalled = false;
    bool addCalled = false;
    bool ticketCallbackCalled = false;
    final Completer<http.Response> ticketCompleter = Completer<http.Response>();
    final StickersCubit cubit = StickersCubit(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.method == 'POST' &&
              req.url.path == '/api/sticker-packs/1/stickers/upload-ticket') {
            return ticketCompleter.future;
          }
          if (req.method == 'PUT') {
            uploadCalled = true;
            return http.Response('', 200);
          }
          if (req.method == 'POST' &&
              req.url.path == '/api/sticker-packs/1/stickers') {
            addCalled = true;
            return _json(_stickerJson('s-1'), status: 201);
          }
          return http.Response('{}', 404);
        }),
      ),
      cache: cache,
      currentToken: () => token,
      currentAccountId: () => accountId,
      putStickerImage: (String id, Uint8List _) async => storedImages.add(id),
    );
    addTearDown(cubit.close);

    final Future<Sticker> pending = cubit.uploadSticker(
      packId: 1,
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
      onTicketIssued: (_) => ticketCallbackCalled = true,
    );

    token = 'jwt-b';
    accountId = 8;
    ticketCompleter.complete(
      _json(<String, Object?>{
        'sticker_id': 's-1',
        'object_key': 'stickers/1/obj.webp',
        'upload_url': 'http://mock.local/oss/obj',
        'already_exists': false,
      }),
    );

    await expectLater(
      pending,
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'upload_failed',
        ),
      ),
    );
    expect(ticketCallbackCalled, isFalse);
    expect(uploadCalled, isFalse);
    expect(addCalled, isFalse);
    expect(storedImages, isEmpty);
  });

  test(
    'AppState facade ignores repeated silent StickersInitial resets',
    () async {
      final AppState state = AppState(
        api: ApiClient(
          baseUrl: 'http://mock.local',
          client: MockClient((_) async => http.Response('{}', 404)),
        ),
      );
      addTearDown(state.dispose);

      state.stickerPacks = const <StickerPack>[_cachedPack];
      await Future<void>.delayed(Duration.zero);

      int notifications = 0;
      state.addListener(() => notifications++);

      state.logout();
      state.stickerPacks = const <StickerPack>[_cachedPack];
      state.logout();
      await Future<void>.delayed(Duration.zero);

      // Two synchronous logout notifications plus one loud replacePacks update.
      expect(notifications, 3);
      expect(state.stickerPacks, isEmpty);
      expect(state.hasLocalStickerPacks, isFalse);
    },
  );
}
