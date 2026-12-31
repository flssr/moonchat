import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/account_id.dart';

void main() {
  test('账号 id 折成与数据库末尾数字一致的短号', () {
    expect(shortAccountId(100000000), '0');
    expect(shortAccountId(100000001), '1');
    expect(shortAccountId(100000002), '2');
    // 短号区间外的 id（测试夹具）原样显示。
    expect(shortAccountId(1), '1');
  });

  test('短号与完整 id 都能解析，非法输入回 null', () {
    expect(accountIdFromInput('0'), 100000000);
    expect(accountIdFromInput('1'), 100000001);
    expect(accountIdFromInput(' 2 '), 100000002);
    expect(accountIdFromInput('#10001'), 100010001);
    expect(accountIdFromInput(' #0 '), 100000000);
    expect(accountIdFromInput('100000001'), 100000001);
    expect(accountIdFromInput('-1'), isNull);
    expect(accountIdFromInput('abc'), isNull);
  });

  test('群号显示带 G 前缀', () {
    expect(groupNumberLabel(1), 'G1');
    expect(groupNumberLabel(42), 'G42');
  });
}
