/// 接口失败只有两类：契约里的 `code`，与根本没拿到响应（网络）。
/// 界面一律按 `code` 分流，`message` 只给人看（`docs/truth/backend/README.md`）。
class ApiException implements Exception {
  ApiException({
    required this.code,
    this.message = '',
    this.field,
    this.statusCode,
  });

  factory ApiException.network(Object error) =>
      ApiException(code: 'network', message: error.toString());

  final String code;
  final String message;
  final String? field;
  final int? statusCode;

  bool get isUnauthenticated => code == 'unauthenticated';
  bool get isNotFound => code == 'not_found';

  /// 界面文案。不在界面上出现错误码原文（`docs/truth/frontend/design.md`）。
  String get displayText {
    switch (code) {
      case 'validation_failed':
        // `field` 是契约里的字段名，不直接给用户看。
        return '有一项输入不合法，请检查后重试';
      case 'unauthenticated':
        return '邮箱或密码不对';
      case 'invalid_password':
        return '密码不正确';
      case 'owner_cannot_delete_account':
        return '群主暂不能注销账号（当前暂不支持群主转让或解散群）';
      case 'forbidden':
        return '这个动作当前账号没有权限';
      case 'method_not_allowed':
        return '当前版本不支持该操作，请更新客户端';
      case 'account_frozen':
        return '当前账号或对方账号已冻结，暂时无法登录或发送消息';
      case 'not_friend':
        return '只有好友之间才能私聊';
      case 'blocked':
        return '您已拉黑对方/被对方拉黑，暂时无法发送信息或申请';
      case 'blocklist_full':
        return '黑名单最多 100 人';
      case 'agent_limit_reached':
        return '已达到 4 个 agent 上限，删除一个后才能继续创建。';
      case 'agent_cannot_be_admin':
        return 'agent 不能当管理员';
      case 'join_request_pending':
        return '已经有人邀请了 TA，正在等待审批';
      case 'room_full':
        return '群已满';
      case 'not_room_member':
        return '你已不在这个群里';
      case 'invalid_reply':
        return '被引用的消息不可见，请重新选择';
      case 'not_found':
        // 好友关系、群成员也有 `not_found`，别把用户指向错误的对象。
        return '目标不存在或状态已经变了，刷新后再试';
      case 'conflict':
        return '状态已经变了，刷新后再试';
      case 'owner_cannot_leave':
        return '当前暂不支持群主转让或解散群';
      case 'rate_limited':
        return '发得太快了，稍后再试';
      case 'file_too_large':
        return '图片太大了，请换一张';
      case 'unsupported_image_type':
        return '不支持这种图片格式';
      case 'upload_not_ready':
        return '图片还没上传完成，请重试';
      case 'upload_failed':
        return '上传失败，请重试';
      case 'limit_exceeded':
        return '表情包最多 20 个，每个包最多 100 个表情';
      case 'content_mismatch':
        return '文件内容与声明不一致，请重新选择';
      case 'upstream_unavailable':
        return '服务暂时不可用，请重试';
      case 'captcha_unavailable':
        return '人机验证服务暂不可用，请稍后再试';
      case 'captcha_cancelled':
        return '已取消人机验证';
      case 'captcha_timeout':
        return '人机验证超时，请重新获取验证码';
      case 'captcha_failed':
        return '人机验证未通过，请重试';
      case 'mail_send_failed':
        return '验证码邮件发送失败，请稍后重试';
      case 'invalid_email_code':
        return '邮箱验证码无效或已过期';
      case 'email_code_too_many_attempts':
        return '验证码错误次数过多，已失效，请重新获取';
      case 'network':
        return '连不上服务器';
      default:
        return '操作失败，请重试';
    }
  }

  @override
  String toString() => 'ApiException($code/$statusCode): $message';
}
