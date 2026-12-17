import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/dispatch/proto/ws.pb.dart' as pb;
import 'package:mondchat/dispatch/transport.dart';
import 'package:mondchat/dispatch/wire.dart';

class _FakeTransport implements DispatchTransport {
  void Function(Uint8List data)? _onData;
  void Function()? _onClosed;
  final List<Uint8List> sent = <Uint8List>[];
  bool closed = false;

  @override
  Future<void> open(
    Uri url, {
    required void Function(Uint8List data) onData,
    required void Function() onClosed,
    required void Function(Object error) onError,
  }) async {
    _onData = onData;
    _onClosed = onClosed;
  }

  @override
  void send(Uint8List data) => sent.add(data);

  @override
  Future<void> close() async => closed = true;

  void deliver(pb.ServerFrame frame) => _onData?.call(encodeServerFrame(frame));

  void drop() => _onClosed?.call();
}

void main() {
  test('帧是 varint32 长度前缀 + Protobuf，认证与心跳都能往返', () {
    final Uint8List bytes = encodeClientFrame(
      pb.ClientFrame(authenticate: pb.Authenticate(jwt: 'jwt-1')),
    );
    final pb.ClientFrame decoded = pb.ClientFrame.fromBuffer(bytes.sublist(1));
    expect(bytes.first, bytes.length - 1);
    expect(decoded.hasAuthenticate(), isTrue);
    expect(decoded.authenticate.jwt, 'jwt-1');

    final Uint8List heartbeat = encodeClientFrame(
      pb.ClientFrame(heartbeat: pb.Heartbeat()),
    );
    expect(
      pb.ClientFrame.fromBuffer(heartbeat.sublist(1)).hasHeartbeat(),
      isTrue,
    );
  });

  test('坏帧与超长声明直接拒绝', () {
    expect(
      () => decodeServerFrame(<int>[0x01, 0x08]),
      throwsA(isA<FormatException>()),
    );
    expect(
      () => decodeServerFrame(<int>[0xff, 0xff, 0xff, 0xff, 0x7f]),
      throwsA(isA<FormatException>()),
    );
  });

  test('未 READY 时丢弃输入状态，READY 后才上行', () async {
    final _FakeTransport transport = _FakeTransport();
    final DispatchClient client = DispatchClient(transport: transport);
    addTearDown(client.disconnect);
    await client.connect(
      credential: const DispatchCredential(
        gatewayUrl: 'ws://dispatch.local/im',
        credential: 'jwt-1',
        expiresAt: null,
      ),
      handlers: DispatchHandlers(
        onReady: (_) {},
        onMessage: (_) {},
        onRead: (_) {},
        onTyping: (_) {},
        onClosed: (_) {},
      ),
    );

    client.sendTyping('2');
    expect(transport.sent, hasLength(1), reason: 'READY 前只有认证帧');

    transport.deliver(
      pb.ServerFrame(
        ready: pb.Ready(connectionId: 'conn-1', heartbeatIntervalMs: 60),
      ),
    );
    client.sendTyping('2');
    final pb.ClientFrame frame = pb.ClientFrame.fromBuffer(
      transport.sent.last.sublist(1),
    );
    expect(frame.hasTyping(), isTrue);
    expect(frame.typing.peerAccountId, '2');
  });

  test('DispatchClient：认证、READY、心跳、下行事件与断开回调', () async {
    final _FakeTransport transport = _FakeTransport();
    final DispatchClient client = DispatchClient(transport: transport);
    addTearDown(client.disconnect);

    final List<MessageRecord> messages = <MessageRecord>[];
    final List<ConversationState> reads = <ConversationState>[];
    final List<TypingEvent> typings = <TypingEvent>[];
    Object? closed;
    int? heartbeatMs;
    await client.connect(
      credential: const DispatchCredential(
        gatewayUrl: 'ws://dispatch.local/im',
        credential: 'jwt-1',
        expiresAt: null,
      ),
      handlers: DispatchHandlers(
        onReady: (int interval) => heartbeatMs = interval,
        onMessage: messages.add,
        onRead: reads.add,
        onTyping: typings.add,
        onClosed: (Object? error) => closed = error,
      ),
    );

    expect(
      pb.ClientFrame.fromBuffer(transport.sent.single.sublist(1))
          .authenticate
          .jwt,
      'jwt-1',
    );

    transport.deliver(
      pb.ServerFrame(
        ready: pb.Ready(connectionId: 'conn-1', heartbeatIntervalMs: 60),
      ),
    );
    expect(heartbeatMs, 60);

    await Future<void>.delayed(const Duration(milliseconds: 70));
    expect(
      transport.sent
          .skip(1)
          .every(
            (Uint8List data) =>
                pb.ClientFrame.fromBuffer(data.sublist(1)).hasHeartbeat(),
          ),
      isTrue,
      reason: 'READY 后按心跳间隔上行',
    );
    transport.deliver(pb.ServerFrame(heartbeatAck: pb.HeartbeatAck()));

    transport.deliver(
      pb.ServerFrame(
        messageCreated: pb.MessageCreated(
          messageId: '901',
          conversationId: 'c-1',
          convSeq: '3',
          senderId: '2',
          text: '你好',
          createdAt: '2026-11-10T09:00:00Z',
          unreadDelta: 1,
          conversationType: 'dm',
          conversationRef: '2',
          replyTo: pb.MessageReply(
            messageId: '900',
            senderId: '2',
            text: '原消息',
          ),
        ),
      ),
    );
    expect(messages.single.conversationKey, 'dm:2');
    expect(messages.single.convSeq, 3);
    expect(messages.single.unreadDelta, 1);
    expect(messages.single.replyTo?.messageId, '900');
    expect(messages.single.replyTo?.senderId, 2);
    expect(messages.single.replyTo?.text, '原消息');

    transport.deliver(
      pb.ServerFrame(
        conversationRead: pb.ConversationRead(
          state: pb.ConversationState(
            conversationId: 'c-1',
            readSeq: '3',
            latestSeq: '3',
            unreadCount: Int64(0),
            conversationType: 'dm',
            conversationRef: '2',
          ),
        ),
      ),
    );
    expect(reads.single.readSeq, 3);
    expect(reads.single.unreadCount, 0);

    client.sendTyping('2');
    final pb.ClientFrame typing = pb.ClientFrame.fromBuffer(
      transport.sent.last.sublist(1),
    );
    expect(typing.hasTyping(), isTrue);
    expect(typing.typing.peerAccountId, '2');

    transport.deliver(
      pb.ServerFrame(
        typing: pb.Typing(
          senderId: '2',
          sentAt: '2026-11-10T09:00:01Z',
          expiresInMs: 5000,
        ),
      ),
    );
    expect(typings.single.senderId, 2);
    expect(typings.single.conversationKey, 'dm:2');
    expect(typings.single.expiresInMs, 5000);

    transport.drop();
    expect(closed, isNotNull);
  });
}
