import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import '../api/api_client.dart';
import '../api/json.dart';
import '../api/models.dart';

/// 桌面端人机验证抽象：生产唤起本地回环页加载阿里云验证码 2.0 H5 SDK，测试可替换为桩。
abstract interface class CaptchaChallenge {
  /// 返回阿里云 H5 SDK 产出的 `captchaVerifyParam`；超时、取消或页面加载失败抛 `ApiException`。
  Future<String> verify({
    required CaptchaConfig config,
    required String languageCode,
  });

  /// Cancels the active local verification session.
  void cancel();

  /// Reopens the active browser verification page if a challenge is still in flight.
  Future<void> reopen();
}

/// Opens an external http/https URI in the system browser.
Future<void> openExternalUrl(Uri url) =>
    BrowserCaptchaChallenge._defaultLaunchUrl(url);

/// 唤起外部浏览器的回调，便于单测接管而不真的拉起系统浏览器。
typedef BrowserLauncher = Future<void> Function(Uri url);

/// 基于本地回环 HTTP 服务（RFC 8252 风格）+ 系统默认浏览器的阿里云验证码 2.0 接入。
///
/// 相比引入 `webview_windows` 等原生插件：
/// - 零原生插件依赖，不破坏 `ubuntu-latest` 的 `flutter test` CI，也不给绿色版增加 WebView2/NuGet 构建负担；
/// - 运行在用户真实浏览器环境，避免嵌入式 WebView 指纹异常触发风控拦截；
/// - 仅绑定 `127.0.0.1` 随机端口 + 一次性随机 `nonce`，验证完成或超时即关闭监听。
class BrowserCaptchaChallenge implements CaptchaChallenge {
  BrowserCaptchaChallenge({
    BrowserLauncher? launchUrl,
    this.timeout = const Duration(minutes: 2),
  }) : _launchUrl = launchUrl ?? _defaultLaunchUrl;

  final BrowserLauncher _launchUrl;
  final Duration timeout;

  HttpServer? _activeServer;
  Completer<String>? _activeCompleter;
  Uri? _activePageUri;

  @override
  void cancel() {
    _activePageUri = null;
    final Completer<String>? pending = _activeCompleter;
    _activeCompleter = null;
    if (pending != null && !pending.isCompleted) {
      pending.completeError(
        ApiException(code: 'captcha_cancelled', message: '人机验证已取消'),
      );
    }
    final HttpServer? server = _activeServer;
    _activeServer = null;
    if (server != null) {
      unawaited(server.close(force: true));
    }
  }

  @override
  Future<void> reopen() async {
    final Uri? uri = _activePageUri;
    if (uri != null) {
      await _launchUrl(uri);
    }
  }

  @override
  Future<String> verify({
    required CaptchaConfig config,
    required String languageCode,
  }) async {
    cancel();
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final String nonce = _randomHex(16);
    final Completer<String> completer = Completer<String>();
    _activeServer = server;
    _activeCompleter = completer;

    server.listen((HttpRequest req) async {
      try {
        await _handleRequest(req, config, languageCode, nonce, completer);
      } catch (_) {
        try {
          req.response.statusCode = HttpStatus.internalServerError;
          await req.response.close();
        } catch (_) {}
      }
    });

    final Uri pageUri = Uri(
      scheme: 'http',
      host: '127.0.0.1',
      port: server.port,
      path: '/',
      queryParameters: <String, String>{'nonce': nonce},
    );

    _activePageUri = pageUri;
    try {
      await _launchUrl(pageUri);
      return await completer.future.timeout(
        timeout,
        onTimeout: () =>
            throw ApiException(code: 'captcha_timeout', message: '人机验证已超时，请重试'),
      );
    } finally {
      if (identical(_activeServer, server)) {
        _activeServer = null;
      }
      if (identical(_activeCompleter, completer)) {
        _activeCompleter = null;
      }
      if (identical(_activePageUri, pageUri)) {
        _activePageUri = null;
      }
      await server.close(force: true);
    }
  }

  Future<void> _handleRequest(
    HttpRequest req,
    CaptchaConfig config,
    String languageCode,
    String nonce,
    Completer<String> completer,
  ) async {
    if (req.method == 'GET' && req.uri.path == '/') {
      if (req.uri.queryParameters['nonce'] != nonce) {
        req.response.statusCode = HttpStatus.forbidden;
        await req.response.close();
        return;
      }
      req.response.statusCode = HttpStatus.ok;
      req.response.headers.contentType = ContentType.html;
      req.response.headers.set('Cache-Control', 'no-store');
      req.response.write(
        renderCaptchaHtml(
          config: config,
          nonce: nonce,
          languageCode: languageCode,
        ),
      );
      await req.response.close();
      return;
    }

    if (req.method == 'POST' && req.uri.path == '/callback') {
      final String rawBody = await utf8.decoder.bind(req).join();
      final JsonMap? decoded = asJsonMap(jsonDecode(rawBody));
      if (decoded == null || decoded['nonce'] != nonce) {
        req.response.statusCode = HttpStatus.forbidden;
        await req.response.close();
        return;
      }
      final String param = (decoded['captcha_verify_param'] as String? ?? '')
          .trim();
      if (param.isEmpty) {
        req.response.statusCode = HttpStatus.badRequest;
        await req.response.close();
        return;
      }
      req.response.statusCode = HttpStatus.ok;
      req.response.headers.contentType = ContentType.json;
      req.response.write('{"ok":true}');
      await req.response.close();
      if (!completer.isCompleted) {
        completer.complete(param);
      }
      return;
    }

    req.response.statusCode = HttpStatus.notFound;
    await req.response.close();
  }

  /// 生成加载阿里云验证码 2.0 H5 SDK 的本地验证页；所有动态参数统一做 JSON 字面量编码。
  static String renderCaptchaHtml({
    required CaptchaConfig config,
    required String nonce,
    required String languageCode,
  }) {
    final String sdkLang = switch (languageCode) {
      'zh' => 'cn',
      'ja' => 'ja',
      _ => 'en',
    };
    final (
      String htmlLang,
      String title,
      String subtitle,
      String doneText,
      String loadErrorText,
    ) = switch (languageCode) {
      'zh' => (
        'zh-CN',
        'MondChat 安全验证',
        '点击下方完成人机验证后，页面将自动把结果回传给 MondChat 客户端。',
        '验证已完成，请返回 MondChat 客户端查收邮箱验证码。',
        '验证码脚本加载失败，请检查网络后重新在客户端点击「获取验证码」。',
      ),
      'ja' => (
        'ja',
        'MondChat セキュリティ確認',
        '下の認証を完了すると、結果が自動的に MondChat クライアントへ送信されます。',
        '認証が完了しました。このタブを閉じて MondChat に戻ってください。',
        '認証スクリプトを読み込めませんでした。クライアントから再試行してください。',
      ),
      'de' => (
        'de',
        'MondChat Sicherheitsprüfung',
        'Schließe die Prüfung unten ab, um automatisch zu MondChat zurückzukehren.',
        'Bestätigt. Du kannst diesen Tab schließen und zu MondChat zurückkehren.',
        'Prüfskript konnte nicht geladen werden. Bitte im Client erneut versuchen.',
      ),
      _ => (
        'en',
        'MondChat Verification',
        'Complete the verification below to return to MondChat.',
        'Verified. You may close this tab and return to MondChat.',
        'Failed to load verification script. Please retry from MondChat.',
      ),
    };

    final String jsRegion = jsonEncode(config.region);
    final String jsPrefix = jsonEncode(config.prefix);
    final String jsSceneId = jsonEncode(config.sceneId);
    final String jsLang = jsonEncode(sdkLang);
    final String jsNonce = jsonEncode(nonce);
    final String jsDone = jsonEncode(doneText);
    final String jsLoadError = jsonEncode(loadErrorText);

    return '''<!DOCTYPE html>
<html lang="$htmlLang">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>$title</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
           background: #f7f6f2; color: #1f1f1d; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .card { width: 380px; max-width: calc(100vw - 32px); background: #fff; border: 1px solid #e6e4dc;
            border-radius: 12px; padding: 28px 24px; box-sizing: border-box; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 500; }
    p { margin: 0 0 20px; font-size: 13px; line-height: 1.6; color: #61605a; }
    #captcha-element { display: flex; justify-content: center; min-height: 44px; }
    #status { margin-top: 16px; font-size: 13px; color: #2b6cb0; min-height: 20px; }
  </style>
  <script>
    window.AliyunCaptchaConfig = {
      region: $jsRegion,
      prefix: $jsPrefix
    };
  </script>
  <script src="https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js"
          onerror="document.getElementById('status').textContent=$jsLoadError"></script>
</head>
<body>
  <div class="card">
    <h1>$title</h1>
    <p>$subtitle</p>
    <div id="captcha-element"></div>
    <button id="captcha-button" type="button" style="display:none"></button>
    <div id="status"></div>
  </div>
  <script>
    (function () {
      var statusEl = document.getElementById('status');
      if (typeof window.initAliyunCaptcha !== 'function') {
        statusEl.textContent = $jsLoadError;
        return;
      }
      window.initAliyunCaptcha({
        SceneId: $jsSceneId,
        prefix: $jsPrefix,
        mode: 'embed',
        element: '#captcha-element',
        button: '#captcha-button',
        immediate: true,
        slideStyle: { width: 320, height: 40 },
        language: $jsLang,
        captchaVerifyCallback: async function (captchaVerifyParam) {
          var res = await fetch('/callback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              nonce: $jsNonce,
              captcha_verify_param: captchaVerifyParam
            })
          });
          if (res.ok) {
            statusEl.textContent = $jsDone;
            return { captchaResult: true, bizResult: true };
          }
          return { captchaResult: false, bizResult: false };
        },
        onBizResultCallback: function () {}
      });
    })();
  </script>
</body>
</html>''';
  }

  static String _randomHex(int byteLength) {
    final Random rng = Random.secure();
    final StringBuffer out = StringBuffer();
    for (int i = 0; i < byteLength; i++) {
      out.write(rng.nextInt(256).toRadixString(16).padLeft(2, '0'));
    }
    return out.toString();
  }

  static Future<void> _defaultLaunchUrl(Uri url) async {
    if (Platform.isWindows) {
      await Process.start('rundll32', <String>[
        'url.dll,FileProtocolHandler',
        url.toString(),
      ]);
      return;
    }
    if (Platform.isMacOS) {
      await Process.start('open', <String>[url.toString()]);
      return;
    }
    await Process.start('xdg-open', <String>[url.toString()]);
  }
}
