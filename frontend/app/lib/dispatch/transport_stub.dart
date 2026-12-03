import 'dart:typed_data';

import 'transport.dart';

/// 没有 WebSocket 的平台（当前只有 Web 与 Windows）不应走到这里。
class UnsupportedDispatchTransport implements DispatchTransport {
  @override
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  }) async =>
      throw UnsupportedError('这个平台没有 Dispatch WebSocket 传输');

  @override
  void send(Uint8List data) => throw UnsupportedError('这个平台没有 Dispatch WebSocket 传输');

  @override
  Future<void> close() async {}
}

DispatchTransport createDispatchTransport() => UnsupportedDispatchTransport();
