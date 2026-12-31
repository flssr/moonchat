import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/captcha/captcha_challenge.dart';

void main() {
  test('BrowserCaptchaChallenge 本地回环页渲染阿里云配置并安全回收回调 token', () async {
    const CaptchaConfig config = CaptchaConfig(
      prefix: 'pfx123',
      sceneId: 'scene789',
      region: 'cn',
    );
    late Uri launched;

    final BrowserCaptchaChallenge challenge = BrowserCaptchaChallenge(
      launchUrl: (Uri uri) async {
        launched = uri;
        // 1. 错误 nonce 访问页面被拒
        final http.Response forbiddenPage = await http.get(
          uri.replace(queryParameters: <String, String>{'nonce': 'wrong'}),
        );
        expect(forbiddenPage.statusCode, 403);

        // 2. 正确 nonce 拉取页面，校验阿里云验证码 2.0 初始化脚本与参数
        final http.Response page = await http.get(uri);
        expect(page.statusCode, 200);
        expect(page.body, contains('AliyunCaptchaConfig'));
        expect(page.body, contains('AliyunCaptcha.js'));
        expect(page.body, contains('"pfx123"'));
        expect(page.body, contains('"scene789"'));
        expect(page.body, contains('initAliyunCaptcha'));

        // 3. 错误 nonce 回调被拒
        final Uri callbackUri = uri.replace(
          path: '/callback',
          queryParameters: const <String, String>{},
        );
        final http.Response badCallback = await http.post(
          callbackUri,
          headers: <String, String>{'Content-Type': 'application/json'},
          body: jsonEncode(<String, Object?>{
            'nonce': 'wrong',
            'captcha_verify_param': 'should-reject',
          }),
        );
        expect(badCallback.statusCode, 403);

        // 4. 合法回调回传 captchaVerifyParam
        final String nonce = uri.queryParameters['nonce']!;
        final http.Response okCallback = await http.post(
          callbackUri,
          headers: <String, String>{'Content-Type': 'application/json'},
          body: jsonEncode(<String, Object?>{
            'nonce': nonce,
            'captcha_verify_param': 'aliyun-verify-param-xyz',
          }),
        );
        expect(okCallback.statusCode, 200);
      },
    );

    final String param = await challenge.verify(
      config: config,
      languageCode: 'zh',
    );
    expect(launched.host, '127.0.0.1');
    expect(param, 'aliyun-verify-param-xyz');
  });

  test(
    'BrowserCaptchaChallenge 取消返回 captcha_cancelled，支持重开，超时返回 captcha_timeout',
    () async {
      final Completer<void> launched = Completer<void>();
      final List<Uri> launches = <Uri>[];
      final BrowserCaptchaChallenge challenge = BrowserCaptchaChallenge(
        launchUrl: (Uri uri) async {
          launches.add(uri);
          if (!launched.isCompleted) {
            launched.complete();
          }
        },
      );

      final Future<String> pending = challenge.verify(
        config: const CaptchaConfig(prefix: 'p', sceneId: 's', region: 'cn'),
        languageCode: 'en',
      );
      await launched.future;
      await challenge.reopen();
      expect(launches, hasLength(2));
      expect(launches[1], launches[0]);
      challenge.cancel();

      await expectLater(
        pending,
        throwsA(
          isA<ApiException>().having(
            (ApiException e) => e.code,
            'code',
            'captcha_cancelled',
          ),
        ),
      );

      final BrowserCaptchaChallenge timedOut = BrowserCaptchaChallenge(
        launchUrl: (_) async {},
        timeout: const Duration(milliseconds: 20),
      );
      await expectLater(
        timedOut.verify(
          config: const CaptchaConfig(prefix: 'p', sceneId: 's', region: 'cn'),
          languageCode: 'ja',
        ),
        throwsA(
          isA<ApiException>().having(
            (ApiException e) => e.code,
            'code',
            'captcha_timeout',
          ),
        ),
      );
    },
  );
}
