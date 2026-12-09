/// 表情消息的线格式：正文只有 `[sticker:<uuid>]` 时按表情渲染，其它文本保持原样。
/// 这样不新增消息类型、不改 WS 协议；不认识该标记的客户端仍能把它当普通文本显示。
library;

import 'package:flutter/widgets.dart';

import 'i18n/context_tr.dart';

final RegExp stickerMarker = RegExp(
  r'^\[sticker:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]$',
);

String stickerMessage(String stickerId) => '[sticker:$stickerId]';

String? stickerIdOf(String text) =>
    stickerMarker.firstMatch(text.trim())?.group(1);

/// 会话预览、引用块、桌面通知这类只放得下文字的地方，把表情显示成 `[表情]`。
String displayMessageText(String text) =>
    stickerIdOf(text) == null ? text : '[表情]';

/// 有 `BuildContext` 时按当前语言显示 `[表情]`；通知正文由调用方按 `languageCode` 查表。
String displayMessageTextIn(BuildContext context, String text) =>
    stickerIdOf(text) == null ? text : context.tr('[表情]');
