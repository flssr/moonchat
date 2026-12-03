import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'transport.dart';

/// Windows 桌面壳与其它 VM 平台：`dart:io` WebSocket，二进制帧同样是 ArrayBuffer。
class IoDispatchTransport implements DispatchTransport {
  WebSocket? _socket;
  bool _closing = false;
  bool _settled = false;

  @override
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  }) async {
    final WebSocket socket = await WebSocket.connect(url.toString());
    _socket = socket;
    socket.listen(
      (Object? data) {
        if (data is List<int>) {
          onData(Uint8List.fromList(data));
        } else {
          onError(FormatException('Dispatch 只接受二进制帧'));
        }
      },
      onDone: () {
        if (_settled) {
          return;
        }
        _settled = true;
        if (!_closing) {
          onClosed();
        }
      },
      onError: (Object error) {
        if (!_closing) {
          onError(error);
        }
      },
      cancelOnError: false,
    );
  }

  @override
  void send(Uint8List data) => _socket?.add(data);

  @override
  Future<void> close() async {
    _closing = true;
    await _socket?.close();
  }
}

DispatchTransport createDispatchTransport() => IoDispatchTransport();
