import 'dart:typed_data';

import 'transport_stub.dart'
    if (dart.library.io) 'transport_io.dart'
    if (dart.library.js_interop) 'transport_web.dart' as impl;

/// Dispatch `/im` 只收发二进制帧；平台差异（浏览器 WebSocket / `dart:io`）只在这一层出现。
abstract class DispatchTransport {
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  });

  void send(Uint8List data);

  Future<void> close();
}

DispatchTransport createDispatchTransport() => impl.createDispatchTransport();
