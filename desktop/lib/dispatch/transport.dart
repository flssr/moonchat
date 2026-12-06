import 'dart:typed_data';

import 'transport_io.dart' as impl;

/// Dispatch `/im` 只收发二进制帧；桌面端统一走 `dart:io` WebSocket。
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
