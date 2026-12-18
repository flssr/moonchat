import 'dart:convert';
import 'dart:io';

import 'package:mondchat/api/json.dart';
import 'package:mondchat/update_channel.dart';

/// 桌面端的更新入口。
///
/// 版本戳读自 `{app}\updater\version.txt` 与 `build.txt`；检查只读线上清单，
/// 真正下载与覆盖仍交给同一份 `update-mondchat.ps1`——和「更新 MondChat」
/// 快捷方式走的是同一条路径。
class DesktopUpdate implements AppUpdate {
  DesktopUpdate() {
    final String base = File(Platform.resolvedExecutable).parent.path;
    _updaterDir = Directory('$base\\updater');
    _script = File('${_updaterDir.path}\\update-mondchat.ps1');
  }

  /// 和脚本里的默认 `-Feed` 保持一致：Release `preview` 的清单，资产名固定。
  static const String _feed =
      'https://github.com/flssr/moonchat/releases/download/preview/latest.json';

  late final Directory _updaterDir;
  late final File _script;

  static String? _read(File file) {
    try {
      return file.existsSync() ? file.readAsStringSync().trim() : null;
    } catch (_) {
      return null;
    }
  }

  int get _build =>
      int.tryParse(_read(File('${_updaterDir.path}\\build.txt')) ?? '') ?? 0;

  @override
  String? get currentVersion {
    final String? version = _read(File('${_updaterDir.path}\\version.txt'));
    return version == null || version.isEmpty
        ? null
        : '$version (build $_build)';
  }

  @override
  Future<(UpdateKind, String?)> check() async {
    if (!_script.existsSync()) {
      return (UpdateKind.unavailable, null);
    }
    final HttpClient client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 15);
    try {
      // 清单是 Release 资产，会走 302；HttpClient 默认跟随重定向。
      final HttpClientRequest request = await client.getUrl(
        Uri.parse('$_feed?t=${DateTime.now().millisecondsSinceEpoch}'),
      );
      final HttpClientResponse response = await request.close();
      final String body = await response.transform(utf8.decoder).join();
      if (response.statusCode != HttpStatus.ok) {
        return (UpdateKind.unavailable, null);
      }
      final JsonMap feed = jsonDecode(body) as JsonMap;
      final int latest = (feed['build'] as num?)?.toInt() ?? 0;
      final String? version = feed['version']?.toString();
      return latest > _build
          ? (UpdateKind.available, version)
          : (UpdateKind.upToDate, version);
    } catch (_) {
      return (UpdateKind.unavailable, null);
    } finally {
      client.close(force: true);
    }
  }

  @override
  Future<void> apply() async {
    if (!_script.existsSync()) {
      throw StateError('找不到更新器：${_script.path}');
    }
    _log('apply：script=${_script.path}');
    // 普通模式拉起（不是 detached）：这样能接住更新器的输出和退出码。
    // 更新器会先关掉本进程再覆盖文件，所以本进程不需要自己先退出——
    // 它挂了的话我们还活着，错误也能落到 update.log 里。
    final Process updater = await Process.start('powershell.exe', <String>[
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      _script.path,
    ], workingDirectory: _updaterDir.parent.path);
    _log('apply：spawned pid=${updater.pid}');
    updater.stdout.transform(utf8.decoder).listen((String chunk) {
      final String text = chunk.trim();
      if (text.isNotEmpty) {
        _log('out：$text');
      }
    });
    updater.stderr.transform(utf8.decoder).listen((String chunk) {
      final String text = chunk.trim();
      if (text.isNotEmpty) {
        _log('err：$text');
      }
    });
    final int code = await updater.exitCode.timeout(
      const Duration(seconds: 20),
      onTimeout: () => -1,
    );
    _log('apply：updater exit=$code');
    if (code != 0) {
      throw StateError('更新器退出（code=$code），详见 updater\\update.log');
    }
  }

  /// 更新过程写到 `{app}\updater\update.log`，和脚本共用同一个文件，出问题能回看。
  void _log(String line) {
    try {
      File('${_updaterDir.path}\\update.log').writeAsStringSync(
        '${DateTime.now().toIso8601String()} [app] $line\n',
        mode: FileMode.append,
      );
    } catch (_) {
      // 日志写不进去不影响更新本身。
    }
  }
}
