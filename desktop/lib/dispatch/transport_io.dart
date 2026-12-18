import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'transport.dart';

/// Windows 桌面壳与其它 VM 平台：`dart:io` WebSocket，二进制帧同样是 ArrayBuffer。
class IoDispatchTransport implements DispatchTransport {
  WebSocket? _socket;
  bool _closing = false;
  bool _settled = false;
  int _epoch = 0;

  @override
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  }) async {
    final int epoch = ++_epoch;
    _closing = false;
    _settled = false;
    final WebSocket? previous = _socket;
    _socket = null;
    if (previous != null) {
      await previous.close();
      if (_closing || epoch != _epoch) {
        return;
      }
    }

    final WebSocket socket;
    try {
      socket = await WebSocket.connect(url.toString());
    } catch (_) {
      // Ignore failures from an open attempt already closed or superseded.
      if (_closing || epoch != _epoch) {
        return;
      }
      rethrow;
    }
    if (_closing || epoch != _epoch) {
      // Release sockets that finish connecting after close or a newer open.
      await socket.close();
      return;
    }

    _socket = socket;
    socket.listen(
      (Object? data) {
        if (_closing || epoch != _epoch) {
          return;
        }
        if (data is List<int>) {
          onData(Uint8List.fromList(data));
        } else {
          onError(FormatException('Dispatch 只接受二进制帧'));
        }
      },
      onDone: () {
        if (identical(_socket, socket)) {
          _socket = null;
        }
        if (epoch != _epoch || _settled) {
          return;
        }
        _settled = true;
        if (!_closing) {
          onClosed();
        }
      },
      onError: (Object error) {
        if (_closing || epoch != _epoch) {
          return;
        }
        onError(error);
      },
      cancelOnError: false,
    );
  }

  @override
  void send(Uint8List data) => _socket?.add(data);

  @override
  Future<void> close() async {
    ++_epoch;
    _closing = true;
    final WebSocket? socket = _socket;
    _socket = null;
    await socket?.close();
  }
}

DispatchTransport createDispatchTransport() => IoDispatchTransport();
