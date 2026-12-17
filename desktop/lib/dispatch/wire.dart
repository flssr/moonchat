import 'dart:typed_data';

import 'proto/ws.pb.dart';

/// 帧格式：`varint32` 长度前缀 + 一个 `ClientFrame`/`ServerFrame` 的 Protobuf 字节。
/// 传输层每次回调就是一个完整 WS 消息，所以这里只解一层长度前缀。
Uint8List encodeClientFrame(ClientFrame frame) =>
    _withLength(frame.writeToBuffer());

/// 只给测试与本地 mock 服务用；线上客户端不会发 `ServerFrame`。
Uint8List encodeServerFrame(ServerFrame frame) =>
    _withLength(frame.writeToBuffer());

ServerFrame decodeServerFrame(List<int> data) {
  final (int length, int offset) = _readVarint(data);
  if (length <= 0 || length > 1 << 20 || offset + length > data.length) {
    throw const FormatException('Dispatch 帧长度不合法');
  }
  try {
    return ServerFrame.fromBuffer(data.sublist(offset, offset + length));
  } catch (_) {
    throw const FormatException('Dispatch Protobuf 帧不合法');
  }
}

Uint8List _withLength(List<int> body) {
  final Uint8List out = Uint8List(body.length + 5);
  int offset = 0;
  int value = body.length;
  while (value >= 0x80) {
    out[offset++] = (value & 0x7f) | 0x80;
    value >>= 7;
  }
  out[offset++] = value;
  out.setRange(offset, offset + body.length, body);
  return Uint8List.sublistView(out, 0, offset + body.length);
}

(int, int) _readVarint(List<int> data) {
  int value = 0;
  int shift = 0;
  int offset = 0;
  while (offset < data.length && shift <= 28) {
    final int byte = data[offset++];
    value |= (byte & 0x7f) << shift;
    if (byte < 0x80) {
      return (value, offset);
    }
    shift += 7;
  }
  throw const FormatException('Dispatch 长度前缀不合法');
}
