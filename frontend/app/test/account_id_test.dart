import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/account_id.dart';

void main() {
  test('账号 id 折成从 1 起的短号', () {
    expect(shortAccountId(100000000), '1');
    expect(shortAccountId(100000001), '2');
    expect(shortAccountId(100000002), '3');
    // 短号区间外的 id（测试夹具）原样显示。
    expect(shortAccountId(1), '1');
  });

  test('短号与完整 id 都能解析，非法输入回 null', () {
    expect(accountIdFromInput('1'), 100000000);
    expect(accountIdFromInput('2'), 100000001);
    expect(accountIdFromInput(' 3 '), 100000002);
    expect(accountIdFromInput('100000001'), 100000001);
    expect(accountIdFromInput('0'), isNull);
    expect(accountIdFromInput('-1'), isNull);
    expect(accountIdFromInput('abc'), isNull);
  });

  test('群号显示带 G 前缀，输入接受 G 前缀与裸数字', () {
    expect(groupNumberLabel(1), 'G1');
    expect(groupNumberLabel(42), 'G42');
    expect(groupNumberFromInput('G1'), 1);
    expect(groupNumberFromInput('g42'), 42);
    expect(groupNumberFromInput(' 7 '), 7);
    expect(groupNumberFromInput('G0'), isNull);
    expect(groupNumberFromInput('群1'), isNull);
    expect(groupNumberFromInput(''), isNull);
  });
}
