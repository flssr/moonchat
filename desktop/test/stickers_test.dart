import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/stickers.dart';

void main() {
  const String id = '11111111-2222-3333-4444-555555555555';

  test('只有整条正文是标记时才按表情渲染', () {
    expect(stickerIdOf('[sticker:$id]'), id);
    expect(stickerIdOf('  [sticker:$id]  '), id);
    expect(stickerIdOf('你好 [sticker:$id]'), isNull);
    expect(stickerIdOf('[sticker:not-a-uuid]'), isNull);
    expect(stickerIdOf('普通消息'), isNull);
  });

  test('发送标记与纯文字降级', () {
    expect(stickerMessage(id), '[sticker:$id]');
    expect(displayMessageText('[sticker:$id]'), '[表情]');
    expect(displayMessageText('普通消息'), '普通消息');
  });
}
