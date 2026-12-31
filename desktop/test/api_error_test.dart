import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/i18n/moon_strings.dart';

void main() {
  test('后端每条错误码都有专门文案，且四语言齐全', () {
    // 与 `ApiException` 里的 code 全集对齐（`docs/openapi.json`）。
    // 后端加了码而前端不映射时，这里会红——避免界面把它显示成笼统的「操作失败」。
    const List<String> codes = <String>[
      'validation_failed',
      'unauthenticated',
      'forbidden',
      'method_not_allowed',
      'account_frozen',
      'not_friend',
      'blocked',
      'blocklist_full',
      'agent_limit_reached',
      'not_room_member',
      'room_full',
      'invalid_reply',
      'not_found',
      'conflict',
      'owner_cannot_leave',
      'invalid_password',
      'owner_cannot_delete_account',
      'rate_limited',
      'file_too_large',
      'unsupported_image_type',
      'upload_not_ready',
      'upload_failed',
      'content_mismatch',
      'limit_exceeded',
      'upstream_unavailable',
      'captcha_unavailable',
      'captcha_cancelled',
      'captcha_timeout',
      'captcha_failed',
      'mail_send_failed',
      'invalid_email_code',
      'email_code_too_many_attempts',
      'network',
    ];
    for (final String code in codes) {
      final String text = ApiException(code: code).displayText;
      expect(text, isNot('操作失败，请重试'), reason: '$code 没有专门文案');
      for (final String language in <String>['en', 'ja', 'de']) {
        expect(
          moonHasText(language, text),
          isTrue,
          reason: '$text 在 $language 缺翻译',
        );
      }
    }
    expect(
      ApiException(code: 'account_frozen').displayText,
      '当前账号或对方账号已冻结，暂时无法登录或发送消息',
    );
    expect(
      ApiException(code: 'blocked').displayText,
      '您已拉黑对方/被对方拉黑，暂时无法发送信息或申请',
    );
    expect(
      ApiException(code: 'method_not_allowed').displayText,
      '当前版本不支持该操作，请更新客户端',
    );
    expect(ApiException(code: 'account_frozen').isUnauthenticated, isFalse);
  });
}
