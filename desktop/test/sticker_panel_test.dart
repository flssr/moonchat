import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/image_cache.dart';
import 'package:mondchat/image_processor.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/sticker_cache.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/sticker_pack_cover.dart';
import 'package:mondchat/ui/sticker_panel.dart';
import 'package:mondchat/ui/widgets.dart';

class _MemoryStickerCache implements StickerCacheStore {
  final Map<int, StickerCacheSnapshot> data = <int, StickerCacheSnapshot>{};

  @override
  StickerCacheSnapshot? load(int accountId) => data[accountId];

  @override
  void save(int accountId, StickerCacheSnapshot snapshot) =>
      data[accountId] = snapshot;

  @override
  void clear(int accountId) => data.remove(accountId);

  @override
  void clearAll() => data.clear();
}

/// 纯内存同步文件映射测试桩：避免 `testWidgets` 的 FakeAsync 与真实 `dart:io` 线程互等。
class _FakeFileImageCache implements LocalImageCache {
  _FakeFileImageCache(this._dir);

  final Directory _dir;
  final Map<String, File> _files = <String, File>{};

  @override
  Future<void> initialize() async {}

  @override
  Future<File?> getFile(ImageCacheKey key) async => _files[key.storageId];

  @override
  Future<File?> put(
    ImageCacheKey key,
    Uint8List bytes, {
    int? maxEntryBytes,
  }) async {
    final File f = File('${_dir.path}${Platform.pathSeparator}${key.fileName}');
    f.writeAsBytesSync(bytes, flush: true);
    _files[key.storageId] = f;
    return f;
  }

  @override
  Future<void> evict(ImageCacheKey key) async {
    final File? file = _files.remove(key.storageId);
    if (file != null && file.existsSync()) {
      file.deleteSync();
    }
  }

  @override
  Future<void> clearAll() async {
    for (final File file in _files.values) {
      if (file.existsSync()) {
        file.deleteSync();
      }
    }
    _files.clear();
  }

  @override
  Future<int> totalBytes() async => 0;

  @override
  Future<void> flush() async {}
}

http.Response _json(Object? body, {String? etag, int status = 200}) =>
    http.Response(
      jsonEncode(body),
      status,
      headers: <String, String>{
        'content-type': 'application/json; charset=utf-8',
        'etag': ?etag,
      },
    );

const String _stickerId = '11111111-2222-3333-4444-555555555555';

Uint8List _samplePng() {
  final img.Image canvas = img.Image(width: 64, height: 64);
  img.fill(canvas, color: img.ColorRgb8(240, 120, 40));
  return img.encodePng(canvas);
}

AppState _state(
  MockClient client, {
  StickerCacheStore? stickerCache,
  LocalImageCache? imageCache,
}) {
  final Account account = Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: client),
      stickerCache: stickerCache,
      imageCache: imageCache,
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = <Account>[account];
}

MockClient _packs({bool withSticker = true, String etag = '"sp-v1"'}) =>
    MockClient((http.Request req) async {
      if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
        if (req.headers['If-None-Match'] == etag) {
          return http.Response(
            '',
            304,
            headers: <String, String>{'etag': etag},
          );
        }
        return _json(<String, Object?>{
          'items': <Object?>[
            <String, Object?>{
              'pack_id': 7,
              'name': '日常',
              'created_at': '2026-12-09T00:00:00Z',
              'stickers': withSticker
                  ? <Object?>[
                      <String, Object?>{
                        'sticker_id': _stickerId,
                        'content_type': 'image/gif',
                        'size_bytes': 3,
                        'created_at': '2026-12-09T00:00:00Z',
                      },
                    ]
                  : <Object?>[],
            },
          ],
        }, etag: etag);
      }
      return http.Response('{}', 404);
    });

Widget _app(Widget child) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: child),
);

void main() {
  testWidgets('表情面板列出表情包，点表情把 sticker_id 交给发送方', (WidgetTester tester) async {
    final AppState state = _state(_packs());
    addTearDown(state.dispose);
    String? sent;

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showStickerPanel(
              context,
              state,
              onSend: (String id) async => sent = id,
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey<String>('sticker-$_stickerId')),
      findsOneWidget,
    );
    expect(find.text('日常'), findsOneWidget);
    // The panel opens next to its trigger and stays inside the window.
    final Rect panel = tester.getRect(find.byType(StickerPanel));
    expect(
      panel.top,
      greaterThanOrEqualTo(tester.getRect(find.text('open')).bottom),
    );
    expect(
      const Rect.fromLTWH(0, 0, 800, 600).contains(panel.bottomRight),
      isTrue,
    );
    await tester.tap(find.byKey(const ValueKey<String>('sticker-$_stickerId')));
    await tester.pumpAndSettle();

    expect(sent, _stickerId);
  });

  testWidgets('没有表情包时给出去管理的空态', (WidgetTester tester) async {
    final AppState state = _state(
      MockClient(
        (http.Request req) async =>
            _json(<String, Object?>{'items': <Object?>[]}),
      ),
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () =>
                showStickerPanel(context, state, onSend: (String _) async {}),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('还没有表情包'), findsOneWidget);
    expect(find.text('去管理'), findsOneWidget);
  });

  testWidgets('离线先渲染本地副本；版本未变（304）不重绘；管理弹窗刷新强制拉取', (WidgetTester tester) async {
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final Directory tempDir = Directory.systemTemp.createTempSync(
      'mondchat-sticker-panel-test-',
    );
    addTearDown(() {
      if (tempDir.existsSync()) {
        try {
          tempDir.deleteSync(recursive: true);
        } catch (_) {}
      }
    });
    final _FakeFileImageCache images = _FakeFileImageCache(tempDir);
    final Uint8List png = _samplePng();
    await images.put(ImageCacheKey.sticker(_stickerId), png);
    cache.save(
      1,
      StickerCacheSnapshot(
        etag: '"sp-v1"',
        packs: <StickerPack>[
          StickerPack(
            packId: 7,
            name: '离线本地包',
            createdAt: DateTime.utc(2026, 12, 9),
            stickers: <Sticker>[
              Sticker(
                stickerId: _stickerId,
                contentType: 'image/png',
                sizeBytes: png.length,
                createdAt: DateTime.utc(2026, 12, 9),
              ),
            ],
          ),
        ],
      ),
    );

    bool offline = true;
    int getCalls = 0;
    String? lastIfNoneMatch;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
          getCalls++;
          lastIfNoneMatch = req.headers['If-None-Match'];
          if (offline) {
            throw Exception('network down');
          }
          if (req.headers['If-None-Match'] == '"sp-v1"') {
            return http.Response(
              '',
              304,
              headers: <String, String>{'etag': '"sp-v1"'},
            );
          }
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'pack_id': 7,
                'name': '服务端刷新包',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': <Object?>[],
              },
            ],
          }, etag: '"sp-v2"');
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
      imageCache: images,
    );
    addTearDown(state.dispose);

    int notifyCount = 0;
    state.addListener(() => notifyCount++);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () =>
                showStickerPanel(context, state, onSend: (String _) async {}),
            child: const Text('open'),
          ),
        ),
      ),
    );

    // 1) 离线打开：直接渲染本地副本（不显示错误态）。
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('离线本地包'), findsOneWidget);
    expect(
      find.byKey(const ValueKey<String>('sticker-$_stickerId')),
      findsOneWidget,
    );
    expect(getCalls, 1);
    expect(lastIfNoneMatch, '"sp-v1"');
    expect(notifyCount, 0);

    // 2) 恢复网络后静默校验返回 304：版本未变，不通知、不重绘。
    offline = false;
    final bool changed = await state.loadStickerPacks(force: false);
    expect(changed, isFalse);
    expect(notifyCount, 0);
    expect(lastIfNoneMatch, '"sp-v1"');

    // 3) 在管理弹窗点主动刷新：强制拉取（不带 If-None-Match），更新界面与本地副本。
    await tester.tap(find.byKey(const ValueKey<String>('sticker-manage')));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey<String>('sticker-manager-refresh')),
    );
    await tester.pumpAndSettle();
    expect(lastIfNoneMatch, isNull);
    expect(find.text('服务端刷新包'), findsOneWidget);
    expect(cache.load(1)?.etag, '"sp-v2"');
    expect(cache.load(1)?.packs.first.name, '服务端刷新包');
  });

  testWidgets('发送过的表情进入最近使用，搜索无结果给空提示', (WidgetTester tester) async {
    final AppState state = _state(_packs());
    addTearDown(state.dispose);
    String? sent;

    Future<void> open() async {
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
    }

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showStickerPanel(
              context,
              state,
              onSend: (String id) async => sent = id,
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await open();
    await tester.tap(find.byKey(const ValueKey<String>('sticker-$_stickerId')));
    await tester.pumpAndSettle();
    expect(sent, _stickerId);

    await open();
    expect(find.text('最近使用'), findsOneWidget);
    expect(
      find.byKey(const ValueKey<String>('sticker-$_stickerId')),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey<String>('sticker-tab-7')));
    await tester.pumpAndSettle();
    expect(find.text('最近使用'), findsNothing);
    expect(find.text('日常'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey<String>('sticker-tab-search')));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey<String>('sticker-search')),
      '不存在',
    );
    await tester.pumpAndSettle();
    expect(find.text('没有匹配的表情'), findsOneWidget);
  });

  testWidgets('管理面板可以重命名表情包并推进本地副本', (WidgetTester tester) async {
    final _MemoryStickerCache cache = _MemoryStickerCache();
    String? patchedName;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'pack_id': 7,
                'name': '日常',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': <Object?>[],
              },
            ],
          }, etag: '"sp-v1"');
        }
        if (req.method == 'PATCH' && req.url.path == '/api/sticker-packs/7') {
          patchedName =
              (jsonDecode(req.body) as Map<String, dynamic>)['name'] as String?;
          return http.Response(
            '',
            204,
            headers: <String, String>{'etag': '"sp-v2"'},
          );
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => StickerManagerDialog(state: state),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('重命名'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '新名字');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(patchedName, '新名字');
    expect(find.text('新名字'), findsOneWidget);
    expect(cache.load(1)?.packs.single.name, '新名字');
    expect(cache.load(1)?.etag, '"sp-v2"');
  });

  testWidgets('自带表情包在管理面板只读、不占额度，新建的包排在它前面', (WidgetTester tester) async {
    Map<String, Object?> pack(int id, String name, List<Object?> stickers) =>
        <String, Object?>{
          'pack_id': id,
          'name': name,
          'created_at': '2026-12-26T00:00:00Z',
          'stickers': stickers,
        };
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'items': <Object?>[
              pack(kBuiltinStickerPackId, 'Jadekaninchen', <Object?>[
                <String, Object?>{
                  'sticker_id': _stickerId,
                  'content_type': 'image/webp',
                  'size_bytes': 3,
                  'created_at': '2026-12-26T00:00:00Z',
                },
              ]),
            ],
          }, etag: '"sp-v1"');
        }
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          return _json(
            pack(7, '日常', <Object?>[]),
            etag: '"sp-v2"',
            status: 201,
          );
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);
    await tester.pumpWidget(_app(StickerManagerDialog(state: state)));
    await tester.pumpAndSettle();

    // The pack is identified by its first sticker, never by name.
    expect(
      find.descendant(
        of: find.byType(StickerPackCover),
        matching: find.byType(StickerImage),
      ),
      findsOneWidget,
    );
    expect(find.text('表情包 0/20'), findsOneWidget);
    expect(find.textContaining('本包'), findsNothing);
    // Only the dialog's own close button remains; tiles have no delete badge.
    expect(find.byIcon(Icons.close), findsOneWidget);
    expect(find.text('添加表情'), findsNothing);
    expect(find.text('重命名'), findsNothing);
    expect(find.text('删除表情包'), findsNothing);

    await state.createStickerPack('日常');
    await tester.pumpAndSettle();
    expect(state.stickerPacks.map((StickerPack p) => p.packId), <int>[7, 0]);
    expect(find.text('表情包 1/20'), findsOneWidget);
  });

  testWidgets('管理面板新建表情包本地即时增量更新，不再整表重拉', (WidgetTester tester) async {
    int getCalls = 0;
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          return _json(
            <String, Object?>{
              'pack_id': 9,
              'name': '新包',
              'created_at': '2026-12-09T00:00:00Z',
              'stickers': <Object?>[],
            },
            etag: '"sp-new"',
            status: 201,
          );
        }
        if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
          getCalls++;
          return _json(<String, Object?>{'items': <Object?>[]}, etag: '"sp-0"');
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => StickerManagerDialog(state: state),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(getCalls, 1);

    await tester.tap(find.text('新建表情包'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '新包');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(find.text('新包'), findsOneWidget);
    // 建包后本地增量更新，没有再次 GET /api/sticker-packs。
    expect(getCalls, 1);
    expect(cache.load(1)?.etag, '"sp-new"');
    expect(cache.load(1)?.packs.single.name, '新包');
  });

  test('增删表情与退登：增量更新不重拉、上传去重跳过 PUT、退出登录清元数据保留图片缓存', () async {
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final Directory tempDir = Directory.systemTemp.createTempSync(
      'mondchat-sticker-crud-test-',
    );
    final DiskImageCache images = DiskImageCache(
      rootDir: tempDir,
      indexPersistDelay: Duration.zero,
    );
    addTearDown(() async {
      await images.close();
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    });
    final Uint8List rawPng = _samplePng();
    final PreparedImage prepared = prepareSticker(
      rawPng,
      contentType: 'image/png',
    );
    final String key = 'stickers/7/${prepared.sha256}.webp';
    final List<String> calls = <String>[];
    bool alreadyUploaded = false;

    final AppState state = _state(
      MockClient((http.Request req) async {
        calls.add('${req.method} ${req.url.path}');
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          return _json(
            <String, Object?>{
              'pack_id': 7,
              'name': '增量包',
              'created_at': '2026-12-09T00:00:00Z',
              'stickers': <Object?>[],
            },
            etag: '"sp-1"',
            status: 201,
          );
        }
        if (req.method == 'POST' &&
            req.url.path == '/api/sticker-packs/7/stickers/upload-ticket') {
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          expect(body['content_sha256'], prepared.sha256);
          expect(body['content_type'], 'image/webp');
          return _json(<String, Object?>{
            'sticker_id': alreadyUploaded
                ? '22222222-2222-3333-4444-555555555555'
                : _stickerId,
            'object_key': key,
            'upload_url': alreadyUploaded ? null : 'http://mock.local/oss/$key',
            'expires_at': alreadyUploaded ? null : '2026-12-09T00:00:00Z',
            'already_exists': alreadyUploaded,
          });
        }
        if (req.method == 'PUT' && req.url.path == '/oss/$key') {
          alreadyUploaded = true;
          return http.Response('', 200);
        }
        if (req.method == 'POST' &&
            req.url.path == '/api/sticker-packs/7/stickers') {
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          return _json(
            <String, Object?>{
              'sticker_id': body['sticker_id'],
              'content_type': 'image/webp',
              'size_bytes': prepared.bytes.length,
              'created_at': '2026-12-09T00:00:00Z',
            },
            etag: '"sp-2"',
            status: 201,
          );
        }
        if (req.method == 'DELETE' &&
            req.url.path == '/api/sticker-packs/7/stickers/$_stickerId') {
          return http.Response(
            '',
            204,
            headers: <String, String>{'etag': '"sp-3"'},
          );
        }
        if (req.method == 'DELETE' && req.url.path == '/api/sticker-packs/7') {
          return http.Response(
            '',
            204,
            headers: <String, String>{'etag': '"sp-4"'},
          );
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
      imageCache: images,
    );
    addTearDown(state.dispose);

    await state.createStickerPack('增量包');
    await state.uploadSticker(
      packId: 7,
      bytes: rawPng,
      contentType: 'image/png',
    );
    final File? cachedFile = await images.getFile(
      ImageCacheKey.sticker(_stickerId),
    );
    expect(cachedFile, isNotNull);
    expect(await cachedFile!.readAsBytes(), orderedEquals(prepared.bytes));
    expect(state.stickerPacks.single.stickers.length, 1);

    // 同图再传一次：命中去重跳过 PUT，本地立即多一条表情。
    await state.uploadSticker(
      packId: 7,
      bytes: rawPng,
      contentType: 'image/png',
    );
    expect(calls.where((String c) => c == 'PUT /oss/$key').length, 1);
    expect(state.stickerPacks.single.stickers.length, 2);

    await state.deleteSticker(packId: 7, stickerId: _stickerId);
    expect(state.stickerPacks.single.stickers.length, 1);
    expect(cache.load(1)?.etag, '"sp-3"');

    // 整个增删流程里没有任何一次整表重拉 GET /api/sticker-packs。
    expect(calls.where((String c) => c == 'GET /api/sticker-packs'), isEmpty);

    // 退出登录清空表情包元数据副本，保留持久化图片磁盘缓存（可在设置页手动清理）。
    state.logout();
    expect(state.stickerPacks, isEmpty);
    expect(state.hasLocalStickerPacks, isFalse);
    expect(cache.load(1), isNull);
    expect(await images.getFile(ImageCacheKey.sticker(_stickerId)), isNotNull);
  });

  void stubFileSelector(String path) {
    const MethodChannel channel = MethodChannel(
      'plugins.flutter.io/file_selector',
    );
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (MethodCall call) async {
          if (call.method == 'openFile') {
            return <String>[path];
          }
          return null;
        });
    // 不复位会污染同文件后续测试。
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );
  }

  AppState managerState({
    required StickerCacheStore cache,
    required LocalImageCache images,
    required List<List<int>> putBodies,
    required List<String> ticketShas,
    required List<int> putSizes,
    required List<String> ticketIds,
    required List<String> addStickerIds,
    required bool Function() confirmShouldFail,
    required String objectKey,
  }) {
    return _state(
      MockClient((http.Request req) async {
        final String path = req.url.path;
        if (req.method == 'GET' && path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'pack_id': 7,
                'name': '日常',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': <Object?>[],
              },
              <String, Object?>{
                'pack_id': 8,
                'name': '收藏',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': <Object?>[],
              },
            ],
          }, etag: '"sp-p"');
        }
        if (req.method == 'POST' &&
            path == '/api/sticker-packs/7/stickers/upload-ticket') {
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          ticketShas.add(body['content_sha256'] as String);
          putSizes.add(body['size_bytes'] as int);
          // 服务端每次 ticket 签一个新 UUID；确认步带哪个 id 由客户端 pending 决定。
          final String issued = 'ticket-uuid-${ticketIds.length + 1}';
          ticketIds.add(issued);
          return _json(<String, Object?>{
            'sticker_id': issued,
            'object_key': objectKey,
            'upload_url': 'http://mock.local/oss/$objectKey',
            'expires_at': '2026-12-09T00:00:00Z',
            'already_exists': false,
          });
        }
        if (req.method == 'PUT' && path == '/oss/$objectKey') {
          putBodies.add(req.bodyBytes);
          return http.Response('', 200);
        }
        if (req.method == 'POST' && path == '/api/sticker-packs/7/stickers') {
          final Map<String, dynamic> addBody =
              jsonDecode(req.body) as Map<String, dynamic>;
          addStickerIds.add(addBody['sticker_id'] as String);
          if (confirmShouldFail()) {
            return _json(<String, Object?>{
              'code': 'validation_failed',
              'message': 'bad',
            }, status: 400);
          }
          return _json(
            <String, Object?>{
              'sticker_id': addBody['sticker_id'],
              'content_type': 'image/webp',
              'size_bytes': addBody['size_bytes'],
              'created_at': '2026-12-09T00:00:00Z',
            },
            etag: '"sp-q"',
            status: 201,
          );
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
      imageCache: images,
    );
  }

  Future<void> openManager(WidgetTester tester, AppState state) async {
    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => StickerManagerDialog(state: state),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
  }

  testWidgets('表情确认失败后保留待重试，按钮只在目标包出现且重试不再选图', (WidgetTester tester) async {
    final Directory tempDir = Directory.systemTemp.createTempSync(
      'mondchat-sticker-pending-',
    );
    final _FakeFileImageCache images = _FakeFileImageCache(tempDir);
    addTearDown(() {
      if (tempDir.existsSync()) {
        try {
          tempDir.deleteSync(recursive: true);
        } catch (_) {}
      }
    });
    final img.Image canvas = img.Image(width: 48, height: 48);
    img.fill(canvas, color: img.ColorRgb8(200, 60, 160));
    final File pngFile = File(
      '${tempDir.path}${Platform.pathSeparator}pick.png',
    )..writeAsBytesSync(img.encodePng(canvas));
    stubFileSelector(pngFile.path);

    final PreparedImage prepared = prepareSticker(
      pngFile.readAsBytesSync(),
      contentType: 'image/png',
    );
    final String objectKey = 'stickers/7/${prepared.sha256}.webp';
    bool confirmFails = true;
    final List<List<int>> putBodies = <List<int>>[];
    final List<String> ticketShas = <String>[];
    final List<int> putSizes = <int>[];
    final List<String> ticketIds = <String>[];
    final List<String> addStickerIds = <String>[];
    final AppState state = managerState(
      cache: _MemoryStickerCache(),
      images: images,
      putBodies: putBodies,
      ticketShas: ticketShas,
      putSizes: putSizes,
      ticketIds: ticketIds,
      addStickerIds: addStickerIds,
      confirmShouldFail: () => confirmFails,
      objectKey: objectKey,
    );
    addTearDown(state.dispose);

    await openManager(tester, state);

    // 选图 → 真实文件读 + isolate 压缩，只能在 runAsync 里跑。
    await tester.runAsync(() async {
      await tester.tap(find.text('添加表情'));
      await Future<void>.delayed(const Duration(seconds: 2));
    });
    await tester.pumpAndSettle();

    // 确认被 4xx 拒绝：保留已压缩字节的待重试，按钮在目标包（默认选中的日常）显示。
    expect(find.text('有一项输入不合法，请检查后重试'), findsOneWidget);
    expect(find.text('重试上传'), findsOneWidget);

    // 切到别的包不该看到会传进上一个包的按钮；切回来又出现。
    await tester.tap(find.text('收藏').first);
    await tester.pumpAndSettle();
    expect(find.text('重试上传'), findsNothing);
    await tester.tap(find.text('日常').first);
    await tester.pumpAndSettle();
    expect(find.text('重试上传'), findsOneWidget);

    // 重试：不再走选图器，直接复用同一份压缩字节再传一遍并落库。
    confirmFails = false;
    await tester.tap(find.text('重试上传'));
    await tester.pump();
    await tester.pump();
    expect(find.text('重试上传'), findsNothing);
    expect(ticketIds, hasLength(2));
    // 关键：第二次 ticket 签了新 uuid，但确认步仍带首次的 id——不会插第二行。
    expect(addStickerIds, <String>[ticketIds.first, ticketIds.first]);
    expect(state.stickerPacks.first.stickers.single.stickerId, ticketIds.first);
    // 两轮流程用的是同一份已压缩字节：没有重新选图。
    expect(ticketShas, <String>[prepared.sha256, prepared.sha256]);
    expect(putSizes, <int>[prepared.bytes.length, prepared.bytes.length]);
    expect(putBodies, hasLength(2));
    expect(putBodies.first, orderedEquals(prepared.bytes));
    expect(putBodies.last, orderedEquals(prepared.bytes));
  });

  testWidgets('本地压缩失败的表情不留待重试占位', (WidgetTester tester) async {
    final Directory tempDir = Directory.systemTemp.createTempSync(
      'mondchat-sticker-badimg-',
    );
    addTearDown(() {
      if (tempDir.existsSync()) {
        try {
          tempDir.deleteSync(recursive: true);
        } catch (_) {}
      }
    });
    final File broken = File(
      '${tempDir.path}${Platform.pathSeparator}broken.png',
    )..writeAsBytesSync(Uint8List.fromList(<int>[1, 2, 3, 4]));
    stubFileSelector(broken.path);

    final AppState state = managerState(
      cache: _MemoryStickerCache(),
      images: _FakeFileImageCache(tempDir),
      putBodies: <List<int>>[],
      ticketShas: <String>[],
      putSizes: <int>[],
      ticketIds: <String>[],
      addStickerIds: <String>[],
      confirmShouldFail: () => false,
      objectKey: 'stickers/7/${'a' * 64}.webp',
    );
    addTearDown(state.dispose);

    await openManager(tester, state);
    await tester.runAsync(() async {
      await tester.tap(find.text('添加表情'));
      await Future<void>.delayed(const Duration(seconds: 1));
    });
    await tester.pumpAndSettle();

    expect(find.text('不支持这种图片格式'), findsOneWidget);
    expect(find.text('重试上传'), findsNothing);
  });
}
