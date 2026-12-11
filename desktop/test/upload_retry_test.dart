import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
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
}
