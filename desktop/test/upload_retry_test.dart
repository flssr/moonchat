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

  test('upstream_unavailable 与 5xx 也自动重试', () async {
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          if (ticketCalls == 1) {
            return _json(<String, Object?>{
              'code': 'upstream_unavailable',
              'message': 'oss down',
            }, 503);
          }
          if (ticketCalls == 2) {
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

  test('未预压缩的字节先压缩一次，重试后凭证声明与 PUT 内容同一份', () async {
    final img.Image canvas = img.Image(width: 64, height: 64);
    img.fill(canvas, color: img.ColorRgb8(10, 200, 90));
    final Uint8List rawPng = img.encodePng(canvas);
    final PreparedImage expected = prepareAvatar(
      rawPng,
      contentType: 'image/png',
    );
    final String preparedKey = 'avatars/1/${expected.sha256}.webp';
    final List<String> declaredSha = <String>[];
    final List<int> putBody = <int>[];
    int ticketCalls = 0;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' &&
            req.url.path == '/api/accounts/me/avatar/upload-ticket') {
          ticketCalls++;
          final Map<String, dynamic> body =
              jsonDecode(req.body) as Map<String, dynamic>;
          declaredSha.add(body['content_sha256'] as String);
          expect(body['size_bytes'], expected.bytes.length);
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
    // 网络重试没有重新压缩：两次凭证声明同一份摘要，直传的字节就是那一份压缩结果。
    expect(declaredSha, <String>[expected.sha256, expected.sha256]);
    expect(putBody, orderedEquals(expected.bytes));
  });
}
