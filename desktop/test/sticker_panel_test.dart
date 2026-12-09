import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/image_processor.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/sticker_cache.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/sticker_panel.dart';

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

class _MemoryStickerImages implements StickerImageCache {
  final Map<String, Uint8List> files = <String, Uint8List>{};

  @override
  Uint8List? readSync(String stickerId) => files[stickerId];

  @override
  void writeSync(String stickerId, Uint8List bytes) => files[stickerId] = bytes;

  @override
  void clearAll() => files.clear();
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
  StickerImageCache? stickerImages,
}) {
  final Account account = Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: client),
      stickerCache: stickerCache,
      stickerImages: stickerImages,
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
          return http.Response('', 304, headers: <String, String>{'etag': etag});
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

    expect(find.text('日常'), findsOneWidget);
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

  testWidgets('离线先渲染本地副本；版本未变（304）不重绘；点刷新按钮强制拉取', (WidgetTester tester) async {
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final _MemoryStickerImages images = _MemoryStickerImages();
    final Uint8List png = _samplePng();
    images.writeSync(_stickerId, png);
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
      stickerImages: images,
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
    expect(find.byKey(const ValueKey<String>('sticker-$_stickerId')), findsOneWidget);
    expect(getCalls, 1);
    expect(lastIfNoneMatch, '"sp-v1"');
    expect(notifyCount, 0);

    // 2) 恢复网络后静默校验返回 304：版本未变，不通知、不重绘。
    offline = false;
    final bool changed = await state.loadStickerPacks(force: false);
    expect(changed, isFalse);
    expect(notifyCount, 0);
    expect(lastIfNoneMatch, '"sp-v1"');

    // 3) 点击主动刷新按钮：强制拉取（不带 If-None-Match），更新界面与本地副本。
    await tester.tap(find.byKey(const ValueKey<String>('sticker-refresh')));
    await tester.pumpAndSettle();
    expect(lastIfNoneMatch, isNull);
    expect(find.text('服务端刷新包'), findsOneWidget);
    expect(cache.load(1)?.etag, '"sp-v2"');
    expect(cache.load(1)?.packs.first.name, '服务端刷新包');
  });

  testWidgets('管理面板新建表情包本地即时增量更新，不再整表重拉', (WidgetTester tester) async {
    int getCalls = 0;
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'pack_id': 9,
            'name': '新包',
            'created_at': '2026-12-09T00:00:00Z',
            'stickers': <Object?>[],
          }, etag: '"sp-new"', status: 201);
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

  test('增删表情与退登：增量更新不重拉、上传去重跳过 PUT、退出登录清空本地副本', () async {
    final _MemoryStickerCache cache = _MemoryStickerCache();
    final _MemoryStickerImages images = _MemoryStickerImages();
    final Uint8List rawPng = _samplePng();
    final PreparedImage prepared = prepareSticker(rawPng, contentType: 'image/png');
    final String key = 'stickers/7/${prepared.sha256}.webp';
    final List<String> calls = <String>[];
    bool alreadyUploaded = false;

    final AppState state = _state(
      MockClient((http.Request req) async {
        calls.add('${req.method} ${req.url.path}');
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'pack_id': 7,
            'name': '增量包',
            'created_at': '2026-12-09T00:00:00Z',
            'stickers': <Object?>[],
          }, etag: '"sp-1"', status: 201);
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
          return _json(<String, Object?>{
            'sticker_id': body['sticker_id'],
            'content_type': 'image/webp',
            'size_bytes': prepared.bytes.length,
            'created_at': '2026-12-09T00:00:00Z',
          }, etag: '"sp-2"', status: 201);
        }
        if (req.method == 'DELETE' &&
            req.url.path == '/api/sticker-packs/7/stickers/$_stickerId') {
          return http.Response('', 204, headers: <String, String>{'etag': '"sp-3"'});
        }
        if (req.method == 'DELETE' && req.url.path == '/api/sticker-packs/7') {
          return http.Response('', 204, headers: <String, String>{'etag': '"sp-4"'});
        }
        return http.Response('{}', 404);
      }),
      stickerCache: cache,
      stickerImages: images,
    );
    addTearDown(state.dispose);

    await state.createStickerPack('增量包');
    await state.uploadSticker(packId: 7, bytes: rawPng, contentType: 'image/png');
    expect(images.readSync(_stickerId), orderedEquals(prepared.bytes));
    expect(state.stickerPacks.single.stickers.length, 1);

    // 同图再传一次：命中去重跳过 PUT，本地立即多一条表情。
    await state.uploadSticker(packId: 7, bytes: rawPng, contentType: 'image/png');
    expect(calls.where((String c) => c == 'PUT /oss/$key').length, 1);
    expect(state.stickerPacks.single.stickers.length, 2);

    await state.deleteSticker(packId: 7, stickerId: _stickerId);
    expect(state.stickerPacks.single.stickers.length, 1);
    expect(cache.load(1)?.etag, '"sp-3"');

    // 整个增删流程里没有任何一次整表重拉 GET /api/sticker-packs。
    expect(calls.where((String c) => c == 'GET /api/sticker-packs'), isEmpty);

    // 退出登录清空本地元数据副本与图片磁盘缓存。
    state.logout();
    expect(state.stickerPacks, isEmpty);
    expect(state.hasLocalStickerPacks, isFalse);
    expect(cache.load(1), isNull);
    expect(images.files, isEmpty);
  });
}
