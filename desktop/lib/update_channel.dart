/// 桌面端的更新入口。
///
/// Web 不实现，设置里就不出现「版本」这一块；Windows 壳用 `{app}\updater\`
/// 里的同一份脚本完成下载、覆盖与重启，界面只负责显示与触发。
enum UpdateKind {
  /// 已经是最新版本。
  upToDate,

  /// 线上有更新的构建。
  available,

  /// 没有更新器、没有网络或服务端不可用。
  unavailable,
}

abstract class AppUpdate {
  /// 当前安装的版本，例如 `1.1.1 (build 0)`；读不到返回 null。
  String? get currentVersion;

  /// 检查线上版本；只有 `available` 会带上新版本号。
  Future<(UpdateKind, String?)> check();

  /// 交给 `{app}\updater\` 的更新脚本；调用后客户端会退出，由脚本重启。
  Future<void> apply();
}
