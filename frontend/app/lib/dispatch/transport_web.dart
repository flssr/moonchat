import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'transport.dart';

/// 浏览器原生 WebSocket；只收二进制 ArrayBuffer，与 Dispatch 帧格式一一对应。
@JS('WebSocket')
extension type _WebSocket._(JSObject _) implements JSObject {
  external factory _WebSocket(String url);
  external set binaryType(String value);
  external set onopen(JSFunction? listener);
  external set onmessage(JSFunction? listener);
  external set onclose(JSFunction? listener);
  external set onerror(JSFunction? listener);
  external void send(JSAny? data);
  external void close();
}

class WebDispatchTransport implements DispatchTransport {
  _WebSocket? _socket;
  bool _closing = false;
  bool _settled = false;

  @override
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  }) {
    final Completer<void> opened = Completer<void>();
    final _WebSocket socket = _WebSocket(url.toString());
    _socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onopen = ((JSAny? _) {
      if (!opened.isCompleted) {
        opened.complete();
      }
    }).toJS;
    socket.onmessage = ((JSAny? event) {
      if (event == null) {
        return;
      }
      final JSAny? data = (event as JSObject).getProperty<JSAny?>('data'.toJS);
      if (data == null || !data.isA<JSArrayBuffer>()) {
        onError(FormatException('Dispatch 只接受二进制帧'));
        return;
      }
      onData(Uint8List.view((data as JSArrayBuffer).toDart));
    }).toJS;
    socket.onerror = ((JSAny? _) {
      final Object error = StateError('Dispatch WebSocket 连接失败');
      if (!opened.isCompleted) {
        opened.completeError(error);
        return;
      }
      if (!_closing) {
        onError(error);
      }
    }).toJS;
    socket.onclose = ((JSAny? _) {
      if (_settled) {
        return;
      }
      _settled = true;
      if (!opened.isCompleted) {
        opened.completeError(StateError('Dispatch WebSocket 在认证前关闭'));
        return;
      }
      if (!_closing) {
        onClosed();
      }
    }).toJS;
    return opened.future;
  }

  @override
  void send(Uint8List data) => _socket?.send(data.toJS);

  @override
  Future<void> close() async {
    _closing = true;
    _socket?.close();
  }
}

DispatchTransport createDispatchTransport() => WebDispatchTransport();
