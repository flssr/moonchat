import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/dispatch/transport_io.dart';

const Duration _timeout = Duration(seconds: 5);

Uri _wsUri(HttpServer server, String path) =>
    Uri.parse('ws://${server.address.address}:${server.port}$path');

void main() {
  test('重连复用实例后仍触发 onClosed 与 onError', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final Completer<void> closeSecond = Completer<void>();
    final Completer<void> firstServerDone = Completer<void>();
    int connectionCount = 0;

    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      final int index = ++connectionCount;
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      if (index == 1) {
        await socket.drain<void>();
        await socket.close();
        firstServerDone.complete();
        return;
      }
      socket.add('unexpected-text-frame');
      socket.add(const <int>[7, 8, 9]);
      await closeSecond.future;
      await socket.close();
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    int firstClosed = 0;
    await transport
        .open(
          _wsUri(server, '/im'),
          onData: (_) {},
          onClosed: () => ++firstClosed,
          onError: (_) {},
        )
        .timeout(_timeout);
    await transport.close().timeout(_timeout);
    await firstServerDone.future.timeout(_timeout);
    expect(firstClosed, 0);

    final Completer<Object> secondError = Completer<Object>();
    final Completer<Uint8List> secondData = Completer<Uint8List>();
    final Completer<void> secondClosed = Completer<void>();
    int secondClosedCount = 0;
    await transport
        .open(
          _wsUri(server, '/im'),
          onData: (Uint8List data) {
            if (!secondData.isCompleted) {
              secondData.complete(data);
            }
          },
          onClosed: () {
            ++secondClosedCount;
            if (!secondClosed.isCompleted) {
              secondClosed.complete();
            }
          },
          onError: (Object error) {
            if (!secondError.isCompleted) {
              secondError.complete(error);
            }
          },
        )
        .timeout(_timeout);

    expect(await secondError.future.timeout(_timeout), isA<FormatException>());
    expect(await secondData.future.timeout(_timeout), <int>[7, 8, 9]);
    closeSecond.complete();
    await secondClosed.future.timeout(_timeout);
    expect(secondClosedCount, 1);
  });

  test('服务端主动关闭后直接再次 open 仍触发 onClosed', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      await socket.close();
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    for (int round = 0; round < 2; ++round) {
      final Completer<void> closed = Completer<void>();
      await transport
          .open(
            _wsUri(server, '/im'),
            onData: (_) {},
            onClosed: () {
              if (!closed.isCompleted) {
                closed.complete();
              }
            },
            onError: (_) {},
          )
          .timeout(_timeout);
      await closed.future.timeout(_timeout);
    }
  });

  test('已连接状态下直接再次 open 会关闭旧连接且不触发旧回调', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final Completer<void> firstClosedOnServer = Completer<void>();
    final Completer<void> closeSecond = Completer<void>();
    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      if (request.uri.path == '/first') {
        await socket.drain<void>();
        await socket.close();
        firstClosedOnServer.complete();
        return;
      }
      await closeSecond.future;
      await socket.close();
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    int firstClosedCount = 0;
    await transport
        .open(
          _wsUri(server, '/first'),
          onData: (_) {},
          onClosed: () => ++firstClosedCount,
          onError: (_) {},
        )
        .timeout(_timeout);

    final Completer<void> secondClosed = Completer<void>();
    await transport
        .open(
          _wsUri(server, '/second'),
          onData: (_) {},
          onClosed: () {
            if (!secondClosed.isCompleted) {
              secondClosed.complete();
            }
          },
          onError: (_) {},
        )
        .timeout(_timeout);

    await firstClosedOnServer.future.timeout(_timeout);
    expect(firstClosedCount, 0);

    closeSecond.complete();
    await secondClosed.future.timeout(_timeout);
    expect(firstClosedCount, 0);
  });

  test('当前活跃 open 建连失败时向外抛错且不重复调用 onError', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      request.response.statusCode = HttpStatus.serviceUnavailable;
      await request.response.close();
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    final List<Object> errors = <Object>[];
    int closedCount = 0;
    await expectLater(
      transport.open(
        _wsUri(server, '/im'),
        onData: (_) {},
        onClosed: () => ++closedCount,
        onError: errors.add,
      ),
      throwsA(isA<WebSocketException>()),
    );
    expect(errors, isEmpty);
    expect(closedCount, 0);
  });

  test('建连挂起期间调用 close 不泄漏 socket 且不触发误回调', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final Completer<void> upgradeReached = Completer<void>();
    final Completer<void> releaseUpgrade = Completer<void>();
    final Completer<void> serverSocketClosed = Completer<void>();

    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      upgradeReached.complete();
      await releaseUpgrade.future;
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      // Draining ensures dart:io processes the peer close frame.
      await socket.drain<void>();
      await socket.close();
      serverSocketClosed.complete();
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    final List<Uint8List> messages = <Uint8List>[];
    final List<Object> errors = <Object>[];
    int closedCount = 0;
    final Future<void> pendingOpen = transport.open(
      _wsUri(server, '/im'),
      onData: messages.add,
      onClosed: () => ++closedCount,
      onError: errors.add,
    );

    await upgradeReached.future.timeout(_timeout);
    await transport.close().timeout(_timeout);
    releaseUpgrade.complete();

    await pendingOpen.timeout(_timeout);
    await serverSocketClosed.future.timeout(_timeout);
    expect(messages, isEmpty);
    expect(errors, isEmpty);
    expect(closedCount, 0);
  });

  test('并发二次 open 自动关闭旧代际且不干扰新连接', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final Completer<void> firstReached = Completer<void>();
    final Completer<void> releaseFirst = Completer<void>();
    final Completer<void> firstServerClosed = Completer<void>();
    final Completer<WebSocket> secondServerSocket = Completer<WebSocket>();
    final Completer<List<int>> secondInbound = Completer<List<int>>();

    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      if (request.uri.path == '/first') {
        firstReached.complete();
        await releaseFirst.future;
        final WebSocket socket = await WebSocketTransformer.upgrade(request);
        await socket.drain<void>();
        await socket.close();
        firstServerClosed.complete();
        return;
      }
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      secondServerSocket.complete(socket);
      socket.listen((Object? data) {
        if (data is List<int> && !secondInbound.isCompleted) {
          secondInbound.complete(data);
        }
      });
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      if (secondServerSocket.isCompleted) {
        await (await secondServerSocket.future).close();
      }
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    final List<Uint8List> firstMessages = <Uint8List>[];
    final List<Object> firstErrors = <Object>[];
    int firstClosedCount = 0;
    final Future<void> firstOpen = transport.open(
      _wsUri(server, '/first'),
      onData: firstMessages.add,
      onClosed: () => ++firstClosedCount,
      onError: firstErrors.add,
    );
    await firstReached.future.timeout(_timeout);

    final Completer<Uint8List> secondMessage = Completer<Uint8List>();
    final List<Object> secondErrors = <Object>[];
    final Completer<void> secondClosed = Completer<void>();
    int secondClosedCount = 0;
    await transport
        .open(
          _wsUri(server, '/second'),
          onData: (Uint8List data) {
            if (!secondMessage.isCompleted) {
              secondMessage.complete(data);
            }
          },
          onClosed: () {
            ++secondClosedCount;
            if (!secondClosed.isCompleted) {
              secondClosed.complete();
            }
          },
          onError: secondErrors.add,
        )
        .timeout(_timeout);

    final WebSocket secondSocket = await secondServerSocket.future.timeout(
      _timeout,
    );
    releaseFirst.complete();
    await firstOpen.timeout(_timeout);
    await firstServerClosed.future.timeout(_timeout);

    expect(firstMessages, isEmpty);
    expect(firstErrors, isEmpty);
    expect(firstClosedCount, 0);
    expect(secondErrors, isEmpty);
    expect(secondClosedCount, 0);

    secondSocket.add(const <int>[1, 2, 3]);
    expect(await secondMessage.future.timeout(_timeout), <int>[1, 2, 3]);

    transport.send(Uint8List.fromList(const <int>[4, 5]));
    expect(await secondInbound.future.timeout(_timeout), <int>[4, 5]);

    await secondSocket.close().timeout(_timeout);
    await secondClosed.future.timeout(_timeout);
    expect(secondClosedCount, 1);
    expect(firstClosedCount, 0);
  });

  test('已被取代的旧 open 建连失败时不抛错也不干扰新连接', () async {
    final HttpServer server = await HttpServer.bind(
      InternetAddress.loopbackIPv4,
      0,
    );
    final Completer<void> firstReached = Completer<void>();
    final Completer<void> releaseFirst = Completer<void>();
    final Completer<WebSocket> secondServerSocket = Completer<WebSocket>();

    final StreamSubscription<HttpRequest> serverSub = server.listen((
      HttpRequest request,
    ) async {
      if (request.uri.path == '/first') {
        firstReached.complete();
        await releaseFirst.future;
        request.response.statusCode = HttpStatus.internalServerError;
        await request.response.close();
        return;
      }
      final WebSocket socket = await WebSocketTransformer.upgrade(request);
      secondServerSocket.complete(socket);
    });

    final IoDispatchTransport transport = IoDispatchTransport();
    addTearDown(() async {
      if (secondServerSocket.isCompleted) {
        await (await secondServerSocket.future).close();
      }
      await transport.close();
      await serverSub.cancel();
      await server.close(force: true);
    });

    final List<Object> firstErrors = <Object>[];
    int firstClosedCount = 0;
    final Future<void> firstOpen = transport.open(
      _wsUri(server, '/first'),
      onData: (_) {},
      onClosed: () => ++firstClosedCount,
      onError: firstErrors.add,
    );
    await firstReached.future.timeout(_timeout);

    final Completer<Uint8List> secondMessage = Completer<Uint8List>();
    final List<Object> secondErrors = <Object>[];
    int secondClosedCount = 0;
    await transport
        .open(
          _wsUri(server, '/second'),
          onData: (Uint8List data) {
            if (!secondMessage.isCompleted) {
              secondMessage.complete(data);
            }
          },
          onClosed: () => ++secondClosedCount,
          onError: secondErrors.add,
        )
        .timeout(_timeout);

    releaseFirst.complete();
    await firstOpen.timeout(_timeout);

    final WebSocket secondSocket = await secondServerSocket.future.timeout(
      _timeout,
    );
    secondSocket.add(const <int>[42]);
    expect(await secondMessage.future.timeout(_timeout), <int>[42]);
    expect(firstErrors, isEmpty);
    expect(firstClosedCount, 0);
    expect(secondErrors, isEmpty);
    expect(secondClosedCount, 0);
    await secondSocket.close().timeout(_timeout);
  });
}
