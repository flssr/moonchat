import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/image_processor.dart';
import 'package:mondchat/state/app_state.dart';

http.Response _json(Object? body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

AppState _state(MockClient client) {
  const Account account = Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: client),
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = <Account>[account];
}

void main() {
  // 退避置零：重试分支照常走，单测不真等 0.5/1/2 秒。
  setUp(() {
    AppState.uploadRetryDelays = const <Duration>[
      Duration.zero,
      Duration.zero,
      Duration.zero,
    ];
  });
  tearDown(AppState.debugResetUploadRetryDelays);

  final String key = 'avatars/1/${List<String>.filled(64, 'a').join()}.webp';

  test('上传遇到网络错误自动重试，复用已压缩字节', () async {
    int ticketCalls = 0;
    int confirmCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          if (ticketCalls == 1) {
            throw http.ClientException('network down');
          }
          return _json(<String, Object?>{
            'object_key': key,
            'upload_url': null,
            'expires_at': null,
            'already_exists': true,
          });
        }
        if (req.method == 'PUT' && req.url.path == '/api/accounts/me/avatar') {
          confirmCalls++;
          return _json(<String, Object?>{'avatar': key});
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    final String saved = await state.uploadAvatar(
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
    );

    expect(saved, key);
    expect(ticketCalls, 2);
    expect(confirmCalls, 1);
  });

  test('4xx 不重试：凭证被拒只请求一次', () async {
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          return _json(<String, Object?>{
            'code': 'validation_failed',
            'message': 'bad',
          }, 400);
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    await expectLater(
      state.uploadAvatar(
        bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/webp',
        alreadyPrepared: true,
      ),
      throwsA(isA<ApiException>()),
    );
    expect(ticketCalls, 1);
  });

  test('upstream_unavailable（非 5xx 状态）与 5xx 各自命中一条重试分支', () async {
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          if (ticketCalls == 1) {
            // 非 5xx：只有 code == upstream_unavailable 才会重试，走不到状态码分支。
            return _json(<String, Object?>{
              'code': 'upstream_unavailable',
              'message': 'oss down',
            }, 429);
          }
          if (ticketCalls == 2) {
            // code 不在白名单：只有 statusCode >= 500 才会重试。
            return _json(<String, Object?>{
              'code': 'internal_error',
              'message': 'boom',
            }, 500);
          }
          return _json(<String, Object?>{
            'object_key': key,
            'upload_url': null,
            'expires_at': null,
            'already_exists': true,
          });
        }
        if (req.method == 'PUT' && req.url.path == '/api/accounts/me/avatar') {
          return _json(<String, Object?>{'avatar': key});
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    final String saved = await state.uploadAvatar(
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
    );

    expect(saved, key);
    expect(ticketCalls, 3);
  });

  test('持续 5xx 重试 3 次耗尽后原样抛出，共请求 4 次', () async {
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          return _json(<String, Object?>{
            'code': 'internal_error',
            'message': 'always down',
          }, 500);
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    await expectLater(
      state.uploadAvatar(
        bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/webp',
        alreadyPrepared: true,
      ),
      throwsA(
        isA<ApiException>()
            .having((ApiException e) => e.code, 'code', 'internal_error')
            .having((ApiException e) => e.statusCode, 'statusCode', 500),
      ),
    );
    expect(ticketCalls, 4);
  });

  test('未预压缩输入：重试后两次凭证声明同一摘要，直传字节等于压缩结果', () async {
    final img.Image canvas = img.Image(width: 64, height: 64);
    img.fill(canvas, color: img.ColorRgb8(10, 200, 90));
    final Uint8List rawPng = img.encodePng(canvas);
    final PreparedImage expected = prepareAvatar(
      rawPng,
      contentType: 'image/png',
    );
    final String preparedKey = 'avatars/1/${expected.sha256}.webp';
    // 断言只在测试主体里做：MockClient 回调里的 expect 失败会被包成
    // ApiException.network 并被重试吞掉，报表与真实原因无关。
    final List<Map<String, Object?>> ticketBodies = <Map<String, Object?>>[];
    final List<int> putBody = <int>[];
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          ticketBodies.add(jsonDecode(req.body) as Map<String, dynamic>);
          if (ticketCalls == 1) {
            throw http.ClientException('network down');
          }
          return _json(<String, Object?>{
            'object_key': preparedKey,
            'upload_url': 'http://mock.local/oss/$preparedKey',
            'expires_at': '2026-12-09T00:00:00Z',
            'already_exists': false,
          });
        }
        if (req.method == 'PUT' && req.url.path == '/oss/$preparedKey') {
          putBody.addAll(req.bodyBytes);
          return http.Response('', 200);
        }
        if (req.method == 'PUT' && req.url.path == '/api/accounts/me/avatar') {
          return _json(<String, Object?>{'avatar': preparedKey});
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    final String saved = await state.uploadAvatar(
      bytes: rawPng,
      contentType: 'image/png',
    );

    expect(saved, preparedKey);
    expect(ticketCalls, 2);
    expect(ticketBodies, hasLength(2));
    for (final Map<String, Object?> body in ticketBodies) {
      expect(body['content_sha256'], expected.sha256);
      expect(body['size_bytes'], expected.bytes.length);
      expect(body['content_type'], 'image/webp');
    }
    expect(putBody, orderedEquals(expected.bytes));
  });

  test('表情确认已落库但响应丢失：自动重试撞 409 按已落库收敛，不再插第二行', () async {
    // 假服务端：ticket 每次签发新 UUID；addSticker 幂等判重同 StickerServiceImpl。
    final Map<String, Map<String, Object?>> rows =
        <String, Map<String, Object?>>{};
    final List<String> addStickerIds = <String>[];
    int ticketSeq = 0;
    int getCalls = 0;
    bool dropFirstCommit = true;
    final AppState state = _state(
      MockClient((http.Request req) async {
        final String path = req.url.path;
        if (req.method == 'GET' && path == '/api/sticker-packs') {
          getCalls++;
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'pack_id': 7,
                'name': '日常',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': rows.values.toList(),
              },
            ],
          }, 200);
        }
        if (req.method == 'POST' &&
            path == '/api/sticker-packs/7/stickers/upload-ticket') {
          return _json(<String, Object?>{
            'sticker_id': 'uuid-${++ticketSeq}',
            'object_key': 'stickers/7/${'a' * 64}.webp',
            'upload_url': 'http://mock.local/oss/sticker',
            'expires_at': '2026-12-09T00:00:00Z',
            'already_exists': false,
          });
        }
        if (req.method == 'PUT' && path == '/oss/sticker') {
          return http.Response('', 200);
        }
        if (req.method == 'POST' && path == '/api/sticker-packs/7/stickers') {
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          final String id = body['sticker_id'] as String;
          addStickerIds.add(id);
          if (rows.containsKey(id)) {
            return _json(<String, Object?>{
              'code': 'conflict',
              'message': '这个表情已经存在',
            }, 409);
          }
          rows[id] = <String, Object?>{
            'sticker_id': id,
            'content_type': body['content_type'],
            'size_bytes': body['size_bytes'],
            'created_at': '2026-12-09T00:00:00Z',
          };
          if (dropFirstCommit) {
            // 已提交、响应在回途丢失。
            dropFirstCommit = false;
            throw http.ClientException('timeout');
          }
          return _json(rows[id], 201);
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    final Sticker result = await state.uploadSticker(
      packId: 7,
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
    );

    expect(result.stickerId, 'uuid-1');
    expect(rows, hasLength(1));
    // 首次请求已提交；自动重试带同一个 stickerId 撞上 409，按成功收敛。
    expect(addStickerIds, <String>['uuid-1', 'uuid-1']);
    expect(getCalls, 1);
    expect(state.stickerPacks.single.stickers.single.stickerId, 'uuid-1');
  });

  test('确认全程网络中断后手动重试：沿用首次 stickerId，新 ticket 的 id 不会再入库', () async {
    final Map<String, Map<String, Object?>> rows =
        <String, Map<String, Object?>>{};
    final List<String> addStickerIds = <String>[];
    int ticketSeq = 0;
    int dropsLeft = 4;
    final AppState state = _state(
      MockClient((http.Request req) async {
        final String path = req.url.path;
        if (req.method == 'GET' && path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'pack_id': 7,
                'name': '日常',
                'created_at': '2026-12-09T00:00:00Z',
                'stickers': rows.values.toList(),
              },
            ],
          }, 200);
        }
        if (req.method == 'POST' &&
            path == '/api/sticker-packs/7/stickers/upload-ticket') {
          return _json(<String, Object?>{
            'sticker_id': 'uuid-${++ticketSeq}',
            'object_key': 'stickers/7/${'a' * 64}.webp',
            'upload_url': 'http://mock.local/oss/sticker',
            'expires_at': '2026-12-09T00:00:00Z',
            'already_exists': false,
          });
        }
        if (req.method == 'PUT' && path == '/oss/sticker') {
          return http.Response('', 200);
        }
        if (req.method == 'POST' && path == '/api/sticker-packs/7/stickers') {
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          final String id = body['sticker_id'] as String;
          addStickerIds.add(id);
          final bool committed = rows.containsKey(id);
          rows[id] ??= <String, Object?>{
            'sticker_id': id,
            'content_type': body['content_type'],
            'size_bytes': body['size_bytes'],
            'created_at': '2026-12-09T00:00:00Z',
          };
          if (dropsLeft > 0) {
            dropsLeft--;
            throw http.ClientException('timeout');
          }
          if (committed) {
            return _json(<String, Object?>{
              'code': 'conflict',
              'message': '这个表情已经存在',
            }, 409);
          }
          return _json(rows[id], 201);
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    String? issuedId;
    await expectLater(
      state.uploadSticker(
        packId: 7,
        bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/webp',
        alreadyPrepared: true,
        onTicketIssued: (String id) => issuedId = id,
      ),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'network',
        ),
      ),
    );
    // 首次签发即记进 pending；四次确认全部「已提交但响应丢失」。
    expect(issuedId, 'uuid-1');
    expect(addStickerIds, <String>['uuid-1', 'uuid-1', 'uuid-1', 'uuid-1']);

    // 界面「重试上传」：ticket 会再签一个新 uuid-2，但确认沿用 pending 的 uuid-1。
    final Sticker result = await state.uploadSticker(
      packId: 7,
      bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
      contentType: 'image/webp',
      alreadyPrepared: true,
      reuseStickerId: issuedId,
    );
    expect(ticketSeq, 2);
    expect(result.stickerId, 'uuid-1');
    expect(addStickerIds.last, 'uuid-1');
    // 关键断言：同一个对象只有一行，重复上传被 409 吸收。
    expect(rows, hasLength(1));
    expect(addStickerIds, isNot(contains('uuid-2')));
  });
}
