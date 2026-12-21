import 'dart:async';
import 'dart:typed_data';

import '../api/models.dart';
import '../util/timer_registry.dart';
import 'proto/ws.pb.dart' as pb;
import 'transport.dart';
import 'wire.dart';

/// READY 之后的上行是心跳与私聊输入状态；消息正文、历史与已读都走 Biz REST。
class DispatchHandlers {
  const DispatchHandlers({
    required this.onReady,
    required this.onMessage,
    required this.onRead,
    required this.onTyping,
    required this.onClosed,
    this.onProtocolError,
  });

  final void Function(int heartbeatIntervalMs) onReady;
  final void Function(MessageRecord message) onMessage;
  final void Function(ConversationState state) onRead;
  final void Function(TypingEvent event) onTyping;

  /// 连接失败或服务端关闭；调用方按退避换凭据重连。
  final void Function(Object? error) onClosed;
  final void Function(String code)? onProtocolError;
}

/// 状态层只认这个接口：测试用假通道，线上用 [DispatchClient]。
abstract class DispatchChannel {
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  });

  /// 私聊输入状态是纯提示：未 READY 或连接已关闭时直接丢弃。
  void sendTyping(String peerAccountId);

  Future<void> disconnect();
}

class DispatchClient implements DispatchChannel {
  DispatchClient({DispatchTransport? transport})
    : _transport = transport ?? createDispatchTransport();

  final DispatchTransport _transport;
  DispatchHandlers? _handlers;

  static const String _authTimerKey = 'auth';
  static const String _heartbeatTimerKey = 'heartbeat';

  final TimerRegistry _timers = TimerRegistry();
  Duration _heartbeatInterval = const Duration(seconds: 10);
  DateTime _lastInbound = DateTime.now();
  bool _ready = false;
  bool _terminated = false;

  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {
    await disconnect();
    _handlers = handlers;
    _ready = false;
    _terminated = false;
    _lastInbound = DateTime.now();
    _timers.schedule(_authTimerKey, const Duration(seconds: 10), () {
      _fail(TimeoutException('Dispatch 在 10 秒内没有 READY'));
    });
    try {
      await _transport.open(
        Uri.parse(credential.gatewayUrl),
        onData: _onData,
        onClosed: () => _fail(StateError('Dispatch 连接已关闭')),
        onError: _fail,
      );
    } catch (error) {
      _terminate();
      rethrow;
    }
    _send(
      pb.ClientFrame(authenticate: pb.Authenticate(jwt: credential.credential)),
    );
  }

  @override
  void sendTyping(String peerAccountId) {
    if (_terminated || !_ready || peerAccountId.isEmpty) {
      return;
    }
    _send(
      pb.ClientFrame(typing: pb.TypingSignal(peerAccountId: peerAccountId)),
    );
  }

  @override
  Future<void> disconnect() async {
    _terminate();
    await _transport.close();
  }

  /// Ends timer ownership; the client must not be reused afterwards. Kept
  /// off the [DispatchChannel] interface because test fakes implement the
  /// bare interface and own no timers.
  void dispose() => _timers.dispose();

  void _send(pb.ClientFrame frame) {
    if (_terminated) {
      return;
    }
    _transport.send(encodeClientFrame(frame));
  }

  void _onData(Uint8List data) {
    if (_terminated) {
      return;
    }
    _lastInbound = DateTime.now();
    final pb.ServerFrame frame;
    try {
      frame = decodeServerFrame(data);
    } catch (error) {
      _fail(error);
      return;
    }
    if (frame.hasReady()) {
      if (_ready) {
        _fail(StateError('Dispatch 重复 READY'));
        return;
      }
      _ready = true;
      _timers.cancel(_authTimerKey);
      final int interval = frame.ready.heartbeatIntervalMs;
      _heartbeatInterval = Duration(
        milliseconds: interval > 0 ? interval : 10000,
      );
      _timers.schedulePeriodic(_heartbeatTimerKey, _heartbeatInterval, _beat);
      _handlers?.onReady(interval > 0 ? interval : 10000);
      return;
    }
    if (!_ready) {
      _fail(StateError('Dispatch READY 前收到业务帧'));
      return;
    }
    if (frame.hasHeartbeatAck()) {
      return;
    }
    if (frame.hasMessageCreated()) {
      _handlers?.onMessage(_record(frame.messageCreated));
      return;
    }
    if (frame.hasConversationRead()) {
      _handlers?.onRead(_state(frame.conversationRead.state));
      return;
    }
    if (frame.hasTyping()) {
      _handlers?.onTyping(_typing(frame.typing));
      return;
    }
    if (frame.hasProtocolError()) {
      final String code = frame.protocolError.code;
      _handlers?.onProtocolError?.call(code);
      _fail(StateError('Dispatch 协议错误: $code'));
    }
  }

  void _beat() {
    if (_terminated || !_ready) {
      return;
    }
    final DateTime now = DateTime.now();
    if (now.difference(_lastInbound) > _heartbeatInterval * 2) {
      _fail(TimeoutException('Dispatch 心跳超时'));
      return;
    }
    _send(pb.ClientFrame(heartbeat: pb.Heartbeat()));
  }

  void _fail(Object error) {
    if (_terminated) {
      return;
    }
    final DispatchHandlers? handlers = _handlers;
    _terminate();
    handlers?.onClosed(error);
  }

  void _terminate() {
    _terminated = true;
    _ready = false;
    _timers.cancel(_authTimerKey);
    _timers.cancel(_heartbeatTimerKey);
  }

  static MessageRecord _record(pb.MessageCreated m) => MessageRecord(
    messageId: m.messageId,
    conversationId: m.conversationId,
    convSeq: _seq(m.convSeq),
    senderId: _id(m.senderId),
    text: m.text,
    sentAt: DateTime.tryParse(m.createdAt)?.toUtc(),
    conversationType: m.conversationType,
    conversationRef: m.conversationRef,
    clientMessageId: m.hasClientMessageId() ? m.clientMessageId : null,
    replyTo: m.hasReplyTo()
        ? MessageReply(
            messageId: m.replyTo.messageId,
            senderId: _id(m.replyTo.senderId),
            text: m.replyTo.text,
          )
        : null,
    unreadDelta: m.unreadDelta,
  );

  static ConversationState _state(pb.ConversationState s) => ConversationState(
    conversationId: s.conversationId,
    readSeq: _seq(s.readSeq),
    latestSeq: _seq(s.latestSeq),
    unreadCount: s.unreadCount.toInt(),
    conversationType: s.conversationType,
    conversationRef: s.conversationRef,
    latestMessage: s.hasLatestMessage() ? _record(s.latestMessage) : null,
  );

  static TypingEvent _typing(pb.Typing t) => TypingEvent(
    senderId: _id(t.senderId),
    sentAt: DateTime.tryParse(t.sentAt)?.toUtc(),
    expiresInMs: t.expiresInMs,
  );

  static int _seq(String value) => int.tryParse(value) ?? 0;

  static int _id(String value) => int.tryParse(value) ?? 0;
}

DispatchChannel createDispatchChannel() => DispatchClient();
