// This is a generated file - do not edit.
//
// Generated from ws.proto.

// @dart = 3.3

// ignore_for_file: annotate_overrides, camel_case_types, comment_references
// ignore_for_file: constant_identifier_names
// ignore_for_file: curly_braces_in_flow_control_structures
// ignore_for_file: deprecated_member_use_from_same_package, library_prefixes
// ignore_for_file: non_constant_identifier_names, prefer_relative_imports

import 'dart:core' as $core;

import 'package:fixnum/fixnum.dart' as $fixnum;
import 'package:protobuf/protobuf.dart' as $pb;

export 'package:protobuf/protobuf.dart' show GeneratedMessageGenericExtensions;

enum ClientFrame_Payload { authenticate, heartbeat, typing, notSet }

/// IDs and conversation sequences are decimal strings at the Web boundary.
class ClientFrame extends $pb.GeneratedMessage {
  factory ClientFrame({
    Authenticate? authenticate,
    Heartbeat? heartbeat,
    TypingSignal? typing,
  }) {
    final result = ClientFrame._();
    if (authenticate != null) result.authenticate = authenticate;
    if (heartbeat != null) result.heartbeat = heartbeat;
    if (typing != null) result.typing = typing;
    return result;
  }

  ClientFrame._();

  factory ClientFrame.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ClientFrame()..mergeFromBuffer(data, registry);
  factory ClientFrame.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ClientFrame()..mergeFromJson(json, registry);

  static const $core.Map<$core.int, ClientFrame_Payload>
      _ClientFrame_PayloadByTag = {
    1: ClientFrame_Payload.authenticate,
    2: ClientFrame_Payload.heartbeat,
    3: ClientFrame_Payload.typing,
    0: ClientFrame_Payload.notSet
  };
  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'ClientFrame',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: ClientFrame.$_createMessage)
    ..oo(0, [1, 2, 3])
    ..aOM<Authenticate>(1, _omitFieldNames ? '' : 'authenticate',
        subBuilder: Authenticate.$_createMessage)
    ..aOM<Heartbeat>(2, _omitFieldNames ? '' : 'heartbeat',
        subBuilder: Heartbeat.$_createMessage)
    ..aOM<TypingSignal>(3, _omitFieldNames ? '' : 'typing',
        subBuilder: TypingSignal.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ClientFrame clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ClientFrame copyWith(void Function(ClientFrame) updates) =>
      super.copyWith((message) => updates(message as ClientFrame))
          as ClientFrame;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use ClientFrame() / ClientFrame.new instead')
  static ClientFrame create() => ClientFrame._();
  static $pb.GeneratedMessage $_createMessage() => ClientFrame._();
  @$core.override
  ClientFrame createEmptyInstance() => ClientFrame._();
  @$core.pragma('dart2js:noInline')
  static ClientFrame getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<ClientFrame>(
          ClientFrame.$_createMessage);
  static ClientFrame? _defaultInstance;

  @$pb.TagNumber(1)
  @$pb.TagNumber(2)
  @$pb.TagNumber(3)
  ClientFrame_Payload whichPayload() =>
      _ClientFrame_PayloadByTag[$_whichOneof(0)]!;
  @$pb.TagNumber(1)
  @$pb.TagNumber(2)
  @$pb.TagNumber(3)
  void clearPayload() => $_clearField($_whichOneof(0));

  @$pb.TagNumber(1)
  Authenticate get authenticate => $_getN(0);
  @$pb.TagNumber(1)
  set authenticate(Authenticate value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasAuthenticate() => $_has(0);
  @$pb.TagNumber(1)
  void clearAuthenticate() => $_clearField(1);
  @$pb.TagNumber(1)
  Authenticate ensureAuthenticate() => $_ensure(0);

  @$pb.TagNumber(2)
  Heartbeat get heartbeat => $_getN(1);
  @$pb.TagNumber(2)
  set heartbeat(Heartbeat value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasHeartbeat() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeartbeat() => $_clearField(2);
  @$pb.TagNumber(2)
  Heartbeat ensureHeartbeat() => $_ensure(1);

  @$pb.TagNumber(3)
  TypingSignal get typing => $_getN(2);
  @$pb.TagNumber(3)
  set typing(TypingSignal value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasTyping() => $_has(2);
  @$pb.TagNumber(3)
  void clearTyping() => $_clearField(3);
  @$pb.TagNumber(3)
  TypingSignal ensureTyping() => $_ensure(2);
}

class Authenticate extends $pb.GeneratedMessage {
  factory Authenticate({
    $core.String? jwt,
  }) {
    final result = Authenticate._();
    if (jwt != null) result.jwt = jwt;
    return result;
  }

  Authenticate._();

  factory Authenticate.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Authenticate()..mergeFromBuffer(data, registry);
  factory Authenticate.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Authenticate()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'Authenticate',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: Authenticate.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'jwt')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Authenticate clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Authenticate copyWith(void Function(Authenticate) updates) =>
      super.copyWith((message) => updates(message as Authenticate))
          as Authenticate;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use Authenticate() / Authenticate.new instead')
  static Authenticate create() => Authenticate._();
  static $pb.GeneratedMessage $_createMessage() => Authenticate._();
  @$core.override
  Authenticate createEmptyInstance() => Authenticate._();
  @$core.pragma('dart2js:noInline')
  static Authenticate getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<Authenticate>(
          Authenticate.$_createMessage);
  static Authenticate? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get jwt => $_getSZ(0);
  @$pb.TagNumber(1)
  set jwt($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasJwt() => $_has(0);
  @$pb.TagNumber(1)
  void clearJwt() => $_clearField(1);
}

class Heartbeat extends $pb.GeneratedMessage {
  factory Heartbeat() => Heartbeat._();

  Heartbeat._();

  factory Heartbeat.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Heartbeat()..mergeFromBuffer(data, registry);
  factory Heartbeat.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Heartbeat()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'Heartbeat',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: Heartbeat.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Heartbeat clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Heartbeat copyWith(void Function(Heartbeat) updates) =>
      super.copyWith((message) => updates(message as Heartbeat)) as Heartbeat;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use Heartbeat() / Heartbeat.new instead')
  static Heartbeat create() => Heartbeat._();
  static $pb.GeneratedMessage $_createMessage() => Heartbeat._();
  @$core.override
  Heartbeat createEmptyInstance() => Heartbeat._();
  @$core.pragma('dart2js:noInline')
  static Heartbeat getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<Heartbeat>(Heartbeat.$_createMessage);
  static Heartbeat? _defaultInstance;
}

class TypingSignal extends $pb.GeneratedMessage {
  factory TypingSignal({
    $core.String? peerAccountId,
  }) {
    final result = TypingSignal._();
    if (peerAccountId != null) result.peerAccountId = peerAccountId;
    return result;
  }

  TypingSignal._();

  factory TypingSignal.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      TypingSignal()..mergeFromBuffer(data, registry);
  factory TypingSignal.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      TypingSignal()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'TypingSignal',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: TypingSignal.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'peerAccountId')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  TypingSignal clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  TypingSignal copyWith(void Function(TypingSignal) updates) =>
      super.copyWith((message) => updates(message as TypingSignal))
          as TypingSignal;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use TypingSignal() / TypingSignal.new instead')
  static TypingSignal create() => TypingSignal._();
  static $pb.GeneratedMessage $_createMessage() => TypingSignal._();
  @$core.override
  TypingSignal createEmptyInstance() => TypingSignal._();
  @$core.pragma('dart2js:noInline')
  static TypingSignal getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<TypingSignal>(
          TypingSignal.$_createMessage);
  static TypingSignal? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get peerAccountId => $_getSZ(0);
  @$pb.TagNumber(1)
  set peerAccountId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasPeerAccountId() => $_has(0);
  @$pb.TagNumber(1)
  void clearPeerAccountId() => $_clearField(1);
}

enum ServerFrame_Payload {
  ready,
  heartbeatAck,
  messageCreated,
  conversationRead,
  protocolError,
  typing,
  notSet
}

class ServerFrame extends $pb.GeneratedMessage {
  factory ServerFrame({
    Ready? ready,
    HeartbeatAck? heartbeatAck,
    MessageCreated? messageCreated,
    ConversationRead? conversationRead,
    ProtocolError? protocolError,
    Typing? typing,
  }) {
    final result = ServerFrame._();
    if (ready != null) result.ready = ready;
    if (heartbeatAck != null) result.heartbeatAck = heartbeatAck;
    if (messageCreated != null) result.messageCreated = messageCreated;
    if (conversationRead != null) result.conversationRead = conversationRead;
    if (protocolError != null) result.protocolError = protocolError;
    if (typing != null) result.typing = typing;
    return result;
  }

  ServerFrame._();

  factory ServerFrame.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ServerFrame()..mergeFromBuffer(data, registry);
  factory ServerFrame.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ServerFrame()..mergeFromJson(json, registry);

  static const $core.Map<$core.int, ServerFrame_Payload>
      _ServerFrame_PayloadByTag = {
    1: ServerFrame_Payload.ready,
    2: ServerFrame_Payload.heartbeatAck,
    3: ServerFrame_Payload.messageCreated,
    4: ServerFrame_Payload.conversationRead,
    5: ServerFrame_Payload.protocolError,
    6: ServerFrame_Payload.typing,
    0: ServerFrame_Payload.notSet
  };
  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'ServerFrame',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: ServerFrame.$_createMessage)
    ..oo(0, [1, 2, 3, 4, 5, 6])
    ..aOM<Ready>(1, _omitFieldNames ? '' : 'ready',
        subBuilder: Ready.$_createMessage)
    ..aOM<HeartbeatAck>(2, _omitFieldNames ? '' : 'heartbeatAck',
        subBuilder: HeartbeatAck.$_createMessage)
    ..aOM<MessageCreated>(3, _omitFieldNames ? '' : 'messageCreated',
        subBuilder: MessageCreated.$_createMessage)
    ..aOM<ConversationRead>(4, _omitFieldNames ? '' : 'conversationRead',
        subBuilder: ConversationRead.$_createMessage)
    ..aOM<ProtocolError>(5, _omitFieldNames ? '' : 'protocolError',
        subBuilder: ProtocolError.$_createMessage)
    ..aOM<Typing>(6, _omitFieldNames ? '' : 'typing',
        subBuilder: Typing.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ServerFrame clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ServerFrame copyWith(void Function(ServerFrame) updates) =>
      super.copyWith((message) => updates(message as ServerFrame))
          as ServerFrame;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use ServerFrame() / ServerFrame.new instead')
  static ServerFrame create() => ServerFrame._();
  static $pb.GeneratedMessage $_createMessage() => ServerFrame._();
  @$core.override
  ServerFrame createEmptyInstance() => ServerFrame._();
  @$core.pragma('dart2js:noInline')
  static ServerFrame getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<ServerFrame>(
          ServerFrame.$_createMessage);
  static ServerFrame? _defaultInstance;

  @$pb.TagNumber(1)
  @$pb.TagNumber(2)
  @$pb.TagNumber(3)
  @$pb.TagNumber(4)
  @$pb.TagNumber(5)
  @$pb.TagNumber(6)
  ServerFrame_Payload whichPayload() =>
      _ServerFrame_PayloadByTag[$_whichOneof(0)]!;
  @$pb.TagNumber(1)
  @$pb.TagNumber(2)
  @$pb.TagNumber(3)
  @$pb.TagNumber(4)
  @$pb.TagNumber(5)
  @$pb.TagNumber(6)
  void clearPayload() => $_clearField($_whichOneof(0));

  @$pb.TagNumber(1)
  Ready get ready => $_getN(0);
  @$pb.TagNumber(1)
  set ready(Ready value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasReady() => $_has(0);
  @$pb.TagNumber(1)
  void clearReady() => $_clearField(1);
  @$pb.TagNumber(1)
  Ready ensureReady() => $_ensure(0);

  @$pb.TagNumber(2)
  HeartbeatAck get heartbeatAck => $_getN(1);
  @$pb.TagNumber(2)
  set heartbeatAck(HeartbeatAck value) => $_setField(2, value);
  @$pb.TagNumber(2)
  $core.bool hasHeartbeatAck() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeartbeatAck() => $_clearField(2);
  @$pb.TagNumber(2)
  HeartbeatAck ensureHeartbeatAck() => $_ensure(1);

  @$pb.TagNumber(3)
  MessageCreated get messageCreated => $_getN(2);
  @$pb.TagNumber(3)
  set messageCreated(MessageCreated value) => $_setField(3, value);
  @$pb.TagNumber(3)
  $core.bool hasMessageCreated() => $_has(2);
  @$pb.TagNumber(3)
  void clearMessageCreated() => $_clearField(3);
  @$pb.TagNumber(3)
  MessageCreated ensureMessageCreated() => $_ensure(2);

  @$pb.TagNumber(4)
  ConversationRead get conversationRead => $_getN(3);
  @$pb.TagNumber(4)
  set conversationRead(ConversationRead value) => $_setField(4, value);
  @$pb.TagNumber(4)
  $core.bool hasConversationRead() => $_has(3);
  @$pb.TagNumber(4)
  void clearConversationRead() => $_clearField(4);
  @$pb.TagNumber(4)
  ConversationRead ensureConversationRead() => $_ensure(3);

  @$pb.TagNumber(5)
  ProtocolError get protocolError => $_getN(4);
  @$pb.TagNumber(5)
  set protocolError(ProtocolError value) => $_setField(5, value);
  @$pb.TagNumber(5)
  $core.bool hasProtocolError() => $_has(4);
  @$pb.TagNumber(5)
  void clearProtocolError() => $_clearField(5);
  @$pb.TagNumber(5)
  ProtocolError ensureProtocolError() => $_ensure(4);

  @$pb.TagNumber(6)
  Typing get typing => $_getN(5);
  @$pb.TagNumber(6)
  set typing(Typing value) => $_setField(6, value);
  @$pb.TagNumber(6)
  $core.bool hasTyping() => $_has(5);
  @$pb.TagNumber(6)
  void clearTyping() => $_clearField(6);
  @$pb.TagNumber(6)
  Typing ensureTyping() => $_ensure(5);
}

class Ready extends $pb.GeneratedMessage {
  factory Ready({
    $core.String? connectionId,
    $core.int? heartbeatIntervalMs,
  }) {
    final result = Ready._();
    if (connectionId != null) result.connectionId = connectionId;
    if (heartbeatIntervalMs != null)
      result.heartbeatIntervalMs = heartbeatIntervalMs;
    return result;
  }

  Ready._();

  factory Ready.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Ready()..mergeFromBuffer(data, registry);
  factory Ready.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Ready()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'Ready',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: Ready.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'connectionId')
    ..aI(2, _omitFieldNames ? '' : 'heartbeatIntervalMs')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Ready clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Ready copyWith(void Function(Ready) updates) =>
      super.copyWith((message) => updates(message as Ready)) as Ready;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use Ready() / Ready.new instead')
  static Ready create() => Ready._();
  static $pb.GeneratedMessage $_createMessage() => Ready._();
  @$core.override
  Ready createEmptyInstance() => Ready._();
  @$core.pragma('dart2js:noInline')
  static Ready getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<Ready>(Ready.$_createMessage);
  static Ready? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get connectionId => $_getSZ(0);
  @$pb.TagNumber(1)
  set connectionId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasConnectionId() => $_has(0);
  @$pb.TagNumber(1)
  void clearConnectionId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.int get heartbeatIntervalMs => $_getIZ(1);
  @$pb.TagNumber(2)
  set heartbeatIntervalMs($core.int value) => $_setSignedInt32(1, value);
  @$pb.TagNumber(2)
  $core.bool hasHeartbeatIntervalMs() => $_has(1);
  @$pb.TagNumber(2)
  void clearHeartbeatIntervalMs() => $_clearField(2);
}

class HeartbeatAck extends $pb.GeneratedMessage {
  factory HeartbeatAck() => HeartbeatAck._();

  HeartbeatAck._();

  factory HeartbeatAck.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      HeartbeatAck()..mergeFromBuffer(data, registry);
  factory HeartbeatAck.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      HeartbeatAck()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'HeartbeatAck',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: HeartbeatAck.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  HeartbeatAck clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  HeartbeatAck copyWith(void Function(HeartbeatAck) updates) =>
      super.copyWith((message) => updates(message as HeartbeatAck))
          as HeartbeatAck;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use HeartbeatAck() / HeartbeatAck.new instead')
  static HeartbeatAck create() => HeartbeatAck._();
  static $pb.GeneratedMessage $_createMessage() => HeartbeatAck._();
  @$core.override
  HeartbeatAck createEmptyInstance() => HeartbeatAck._();
  @$core.pragma('dart2js:noInline')
  static HeartbeatAck getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<HeartbeatAck>(
          HeartbeatAck.$_createMessage);
  static HeartbeatAck? _defaultInstance;
}

class MessageReply extends $pb.GeneratedMessage {
  factory MessageReply({
    $core.String? messageId,
    $core.String? senderId,
    $core.String? text,
  }) {
    final result = MessageReply._();
    if (messageId != null) result.messageId = messageId;
    if (senderId != null) result.senderId = senderId;
    if (text != null) result.text = text;
    return result;
  }

  MessageReply._();

  factory MessageReply.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      MessageReply()..mergeFromBuffer(data, registry);
  factory MessageReply.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      MessageReply()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'MessageReply',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: MessageReply.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'messageId')
    ..aOS(2, _omitFieldNames ? '' : 'senderId')
    ..aOS(3, _omitFieldNames ? '' : 'text')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  MessageReply clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  MessageReply copyWith(void Function(MessageReply) updates) =>
      super.copyWith((message) => updates(message as MessageReply))
          as MessageReply;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use MessageReply() / MessageReply.new instead')
  static MessageReply create() => MessageReply._();
  static $pb.GeneratedMessage $_createMessage() => MessageReply._();
  @$core.override
  MessageReply createEmptyInstance() => MessageReply._();
  @$core.pragma('dart2js:noInline')
  static MessageReply getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<MessageReply>(
          MessageReply.$_createMessage);
  static MessageReply? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get messageId => $_getSZ(0);
  @$pb.TagNumber(1)
  set messageId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasMessageId() => $_has(0);
  @$pb.TagNumber(1)
  void clearMessageId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.String get senderId => $_getSZ(1);
  @$pb.TagNumber(2)
  set senderId($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasSenderId() => $_has(1);
  @$pb.TagNumber(2)
  void clearSenderId() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.String get text => $_getSZ(2);
  @$pb.TagNumber(3)
  set text($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasText() => $_has(2);
  @$pb.TagNumber(3)
  void clearText() => $_clearField(3);
}

class MessageCreated extends $pb.GeneratedMessage {
  factory MessageCreated({
    $core.String? messageId,
    $core.String? conversationId,
    $core.String? convSeq,
    $core.String? senderId,
    $core.String? clientMessageId,
    $core.String? text,
    $core.String? createdAt,
    $core.int? unreadDelta,
    $core.String? conversationType,
    $core.String? conversationRef,
    MessageReply? replyTo,
  }) {
    final result = MessageCreated._();
    if (messageId != null) result.messageId = messageId;
    if (conversationId != null) result.conversationId = conversationId;
    if (convSeq != null) result.convSeq = convSeq;
    if (senderId != null) result.senderId = senderId;
    if (clientMessageId != null) result.clientMessageId = clientMessageId;
    if (text != null) result.text = text;
    if (createdAt != null) result.createdAt = createdAt;
    if (unreadDelta != null) result.unreadDelta = unreadDelta;
    if (conversationType != null) result.conversationType = conversationType;
    if (conversationRef != null) result.conversationRef = conversationRef;
    if (replyTo != null) result.replyTo = replyTo;
    return result;
  }

  MessageCreated._();

  factory MessageCreated.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      MessageCreated()..mergeFromBuffer(data, registry);
  factory MessageCreated.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      MessageCreated()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'MessageCreated',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: MessageCreated.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'messageId')
    ..aOS(2, _omitFieldNames ? '' : 'conversationId')
    ..aOS(3, _omitFieldNames ? '' : 'convSeq')
    ..aOS(4, _omitFieldNames ? '' : 'senderId')
    ..aOS(5, _omitFieldNames ? '' : 'clientMessageId')
    ..aOS(6, _omitFieldNames ? '' : 'text')
    ..aOS(7, _omitFieldNames ? '' : 'createdAt')
    ..aI(8, _omitFieldNames ? '' : 'unreadDelta')
    ..aOS(9, _omitFieldNames ? '' : 'conversationType')
    ..aOS(10, _omitFieldNames ? '' : 'conversationRef')
    ..aOM<MessageReply>(11, _omitFieldNames ? '' : 'replyTo',
        subBuilder: MessageReply.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  MessageCreated clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  MessageCreated copyWith(void Function(MessageCreated) updates) =>
      super.copyWith((message) => updates(message as MessageCreated))
          as MessageCreated;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use MessageCreated() / MessageCreated.new instead')
  static MessageCreated create() => MessageCreated._();
  static $pb.GeneratedMessage $_createMessage() => MessageCreated._();
  @$core.override
  MessageCreated createEmptyInstance() => MessageCreated._();
  @$core.pragma('dart2js:noInline')
  static MessageCreated getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<MessageCreated>(
          MessageCreated.$_createMessage);
  static MessageCreated? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get messageId => $_getSZ(0);
  @$pb.TagNumber(1)
  set messageId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasMessageId() => $_has(0);
  @$pb.TagNumber(1)
  void clearMessageId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.String get conversationId => $_getSZ(1);
  @$pb.TagNumber(2)
  set conversationId($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasConversationId() => $_has(1);
  @$pb.TagNumber(2)
  void clearConversationId() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.String get convSeq => $_getSZ(2);
  @$pb.TagNumber(3)
  set convSeq($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasConvSeq() => $_has(2);
  @$pb.TagNumber(3)
  void clearConvSeq() => $_clearField(3);

  @$pb.TagNumber(4)
  $core.String get senderId => $_getSZ(3);
  @$pb.TagNumber(4)
  set senderId($core.String value) => $_setString(3, value);
  @$pb.TagNumber(4)
  $core.bool hasSenderId() => $_has(3);
  @$pb.TagNumber(4)
  void clearSenderId() => $_clearField(4);

  @$pb.TagNumber(5)
  $core.String get clientMessageId => $_getSZ(4);
  @$pb.TagNumber(5)
  set clientMessageId($core.String value) => $_setString(4, value);
  @$pb.TagNumber(5)
  $core.bool hasClientMessageId() => $_has(4);
  @$pb.TagNumber(5)
  void clearClientMessageId() => $_clearField(5);

  @$pb.TagNumber(6)
  $core.String get text => $_getSZ(5);
  @$pb.TagNumber(6)
  set text($core.String value) => $_setString(5, value);
  @$pb.TagNumber(6)
  $core.bool hasText() => $_has(5);
  @$pb.TagNumber(6)
  void clearText() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.String get createdAt => $_getSZ(6);
  @$pb.TagNumber(7)
  set createdAt($core.String value) => $_setString(6, value);
  @$pb.TagNumber(7)
  $core.bool hasCreatedAt() => $_has(6);
  @$pb.TagNumber(7)
  void clearCreatedAt() => $_clearField(7);

  @$pb.TagNumber(8)
  $core.int get unreadDelta => $_getIZ(7);
  @$pb.TagNumber(8)
  set unreadDelta($core.int value) => $_setSignedInt32(7, value);
  @$pb.TagNumber(8)
  $core.bool hasUnreadDelta() => $_has(7);
  @$pb.TagNumber(8)
  void clearUnreadDelta() => $_clearField(8);

  @$pb.TagNumber(9)
  $core.String get conversationType => $_getSZ(8);
  @$pb.TagNumber(9)
  set conversationType($core.String value) => $_setString(8, value);
  @$pb.TagNumber(9)
  $core.bool hasConversationType() => $_has(8);
  @$pb.TagNumber(9)
  void clearConversationType() => $_clearField(9);

  @$pb.TagNumber(10)
  $core.String get conversationRef => $_getSZ(9);
  @$pb.TagNumber(10)
  set conversationRef($core.String value) => $_setString(9, value);
  @$pb.TagNumber(10)
  $core.bool hasConversationRef() => $_has(9);
  @$pb.TagNumber(10)
  void clearConversationRef() => $_clearField(10);

  @$pb.TagNumber(11)
  MessageReply get replyTo => $_getN(10);
  @$pb.TagNumber(11)
  set replyTo(MessageReply value) => $_setField(11, value);
  @$pb.TagNumber(11)
  $core.bool hasReplyTo() => $_has(10);
  @$pb.TagNumber(11)
  void clearReplyTo() => $_clearField(11);
  @$pb.TagNumber(11)
  MessageReply ensureReplyTo() => $_ensure(10);
}

class ConversationState extends $pb.GeneratedMessage {
  factory ConversationState({
    $core.String? conversationId,
    $core.String? readSeq,
    $core.String? latestSeq,
    $fixnum.Int64? unreadCount,
    MessageCreated? latestMessage,
    $core.String? conversationType,
    $core.String? conversationRef,
  }) {
    final result = ConversationState._();
    if (conversationId != null) result.conversationId = conversationId;
    if (readSeq != null) result.readSeq = readSeq;
    if (latestSeq != null) result.latestSeq = latestSeq;
    if (unreadCount != null) result.unreadCount = unreadCount;
    if (latestMessage != null) result.latestMessage = latestMessage;
    if (conversationType != null) result.conversationType = conversationType;
    if (conversationRef != null) result.conversationRef = conversationRef;
    return result;
  }

  ConversationState._();

  factory ConversationState.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ConversationState()..mergeFromBuffer(data, registry);
  factory ConversationState.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ConversationState()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'ConversationState',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: ConversationState.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'conversationId')
    ..aOS(2, _omitFieldNames ? '' : 'readSeq')
    ..aOS(3, _omitFieldNames ? '' : 'latestSeq')
    ..aInt64(4, _omitFieldNames ? '' : 'unreadCount')
    ..aOM<MessageCreated>(5, _omitFieldNames ? '' : 'latestMessage',
        subBuilder: MessageCreated.$_createMessage)
    ..aOS(6, _omitFieldNames ? '' : 'conversationType')
    ..aOS(7, _omitFieldNames ? '' : 'conversationRef')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ConversationState clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ConversationState copyWith(void Function(ConversationState) updates) =>
      super.copyWith((message) => updates(message as ConversationState))
          as ConversationState;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use ConversationState() / ConversationState.new instead')
  static ConversationState create() => ConversationState._();
  static $pb.GeneratedMessage $_createMessage() => ConversationState._();
  @$core.override
  ConversationState createEmptyInstance() => ConversationState._();
  @$core.pragma('dart2js:noInline')
  static ConversationState getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<ConversationState>(
          ConversationState.$_createMessage);
  static ConversationState? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get conversationId => $_getSZ(0);
  @$pb.TagNumber(1)
  set conversationId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasConversationId() => $_has(0);
  @$pb.TagNumber(1)
  void clearConversationId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.String get readSeq => $_getSZ(1);
  @$pb.TagNumber(2)
  set readSeq($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasReadSeq() => $_has(1);
  @$pb.TagNumber(2)
  void clearReadSeq() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.String get latestSeq => $_getSZ(2);
  @$pb.TagNumber(3)
  set latestSeq($core.String value) => $_setString(2, value);
  @$pb.TagNumber(3)
  $core.bool hasLatestSeq() => $_has(2);
  @$pb.TagNumber(3)
  void clearLatestSeq() => $_clearField(3);

  @$pb.TagNumber(4)
  $fixnum.Int64 get unreadCount => $_getI64(3);
  @$pb.TagNumber(4)
  set unreadCount($fixnum.Int64 value) => $_setInt64(3, value);
  @$pb.TagNumber(4)
  $core.bool hasUnreadCount() => $_has(3);
  @$pb.TagNumber(4)
  void clearUnreadCount() => $_clearField(4);

  @$pb.TagNumber(5)
  MessageCreated get latestMessage => $_getN(4);
  @$pb.TagNumber(5)
  set latestMessage(MessageCreated value) => $_setField(5, value);
  @$pb.TagNumber(5)
  $core.bool hasLatestMessage() => $_has(4);
  @$pb.TagNumber(5)
  void clearLatestMessage() => $_clearField(5);
  @$pb.TagNumber(5)
  MessageCreated ensureLatestMessage() => $_ensure(4);

  @$pb.TagNumber(6)
  $core.String get conversationType => $_getSZ(5);
  @$pb.TagNumber(6)
  set conversationType($core.String value) => $_setString(5, value);
  @$pb.TagNumber(6)
  $core.bool hasConversationType() => $_has(5);
  @$pb.TagNumber(6)
  void clearConversationType() => $_clearField(6);

  @$pb.TagNumber(7)
  $core.String get conversationRef => $_getSZ(6);
  @$pb.TagNumber(7)
  set conversationRef($core.String value) => $_setString(6, value);
  @$pb.TagNumber(7)
  $core.bool hasConversationRef() => $_has(6);
  @$pb.TagNumber(7)
  void clearConversationRef() => $_clearField(7);
}

class ConversationRead extends $pb.GeneratedMessage {
  factory ConversationRead({
    ConversationState? state,
  }) {
    final result = ConversationRead._();
    if (state != null) result.state = state;
    return result;
  }

  ConversationRead._();

  factory ConversationRead.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ConversationRead()..mergeFromBuffer(data, registry);
  factory ConversationRead.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ConversationRead()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'ConversationRead',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: ConversationRead.$_createMessage)
    ..aOM<ConversationState>(1, _omitFieldNames ? '' : 'state',
        subBuilder: ConversationState.$_createMessage)
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ConversationRead clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ConversationRead copyWith(void Function(ConversationRead) updates) =>
      super.copyWith((message) => updates(message as ConversationRead))
          as ConversationRead;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use ConversationRead() / ConversationRead.new instead')
  static ConversationRead create() => ConversationRead._();
  static $pb.GeneratedMessage $_createMessage() => ConversationRead._();
  @$core.override
  ConversationRead createEmptyInstance() => ConversationRead._();
  @$core.pragma('dart2js:noInline')
  static ConversationRead getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<ConversationRead>(
          ConversationRead.$_createMessage);
  static ConversationRead? _defaultInstance;

  @$pb.TagNumber(1)
  ConversationState get state => $_getN(0);
  @$pb.TagNumber(1)
  set state(ConversationState value) => $_setField(1, value);
  @$pb.TagNumber(1)
  $core.bool hasState() => $_has(0);
  @$pb.TagNumber(1)
  void clearState() => $_clearField(1);
  @$pb.TagNumber(1)
  ConversationState ensureState() => $_ensure(0);
}

class ProtocolError extends $pb.GeneratedMessage {
  factory ProtocolError({
    $core.String? code,
  }) {
    final result = ProtocolError._();
    if (code != null) result.code = code;
    return result;
  }

  ProtocolError._();

  factory ProtocolError.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ProtocolError()..mergeFromBuffer(data, registry);
  factory ProtocolError.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      ProtocolError()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'ProtocolError',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: ProtocolError.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'code')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ProtocolError clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  ProtocolError copyWith(void Function(ProtocolError) updates) =>
      super.copyWith((message) => updates(message as ProtocolError))
          as ProtocolError;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use ProtocolError() / ProtocolError.new instead')
  static ProtocolError create() => ProtocolError._();
  static $pb.GeneratedMessage $_createMessage() => ProtocolError._();
  @$core.override
  ProtocolError createEmptyInstance() => ProtocolError._();
  @$core.pragma('dart2js:noInline')
  static ProtocolError getDefault() =>
      _defaultInstance ??= $pb.GeneratedMessage.$_defaultFor<ProtocolError>(
          ProtocolError.$_createMessage);
  static ProtocolError? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get code => $_getSZ(0);
  @$pb.TagNumber(1)
  set code($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasCode() => $_has(0);
  @$pb.TagNumber(1)
  void clearCode() => $_clearField(1);
}

class Typing extends $pb.GeneratedMessage {
  factory Typing({
    $core.String? senderId,
    $core.String? sentAt,
    $core.int? expiresInMs,
  }) {
    final result = Typing._();
    if (senderId != null) result.senderId = senderId;
    if (sentAt != null) result.sentAt = sentAt;
    if (expiresInMs != null) result.expiresInMs = expiresInMs;
    return result;
  }

  Typing._();

  factory Typing.fromBuffer($core.List<$core.int> data,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Typing()..mergeFromBuffer(data, registry);
  factory Typing.fromJson($core.String json,
          [$pb.ExtensionRegistry registry = $pb.ExtensionRegistry.EMPTY]) =>
      Typing()..mergeFromJson(json, registry);

  static final $pb.BuilderInfo _i = $pb.BuilderInfo(
      _omitMessageNames ? '' : 'Typing',
      package: const $pb.PackageName(_omitMessageNames ? '' : 'mondchat.ws'),
      createEmptyInstance: Typing.$_createMessage)
    ..aOS(1, _omitFieldNames ? '' : 'senderId')
    ..aOS(2, _omitFieldNames ? '' : 'sentAt')
    ..aI(3, _omitFieldNames ? '' : 'expiresInMs')
    ..hasRequiredFields = false;

  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Typing clone() => deepCopy();
  @$core.Deprecated('See https://github.com/google/protobuf.dart/issues/998.')
  Typing copyWith(void Function(Typing) updates) =>
      super.copyWith((message) => updates(message as Typing)) as Typing;

  @$core.override
  $pb.BuilderInfo get info_ => _i;

  @$core.pragma('dart2js:noInline')
  @$core.Deprecated('Use Typing() / Typing.new instead')
  static Typing create() => Typing._();
  static $pb.GeneratedMessage $_createMessage() => Typing._();
  @$core.override
  Typing createEmptyInstance() => Typing._();
  @$core.pragma('dart2js:noInline')
  static Typing getDefault() => _defaultInstance ??=
      $pb.GeneratedMessage.$_defaultFor<Typing>(Typing.$_createMessage);
  static Typing? _defaultInstance;

  @$pb.TagNumber(1)
  $core.String get senderId => $_getSZ(0);
  @$pb.TagNumber(1)
  set senderId($core.String value) => $_setString(0, value);
  @$pb.TagNumber(1)
  $core.bool hasSenderId() => $_has(0);
  @$pb.TagNumber(1)
  void clearSenderId() => $_clearField(1);

  @$pb.TagNumber(2)
  $core.String get sentAt => $_getSZ(1);
  @$pb.TagNumber(2)
  set sentAt($core.String value) => $_setString(1, value);
  @$pb.TagNumber(2)
  $core.bool hasSentAt() => $_has(1);
  @$pb.TagNumber(2)
  void clearSentAt() => $_clearField(2);

  @$pb.TagNumber(3)
  $core.int get expiresInMs => $_getIZ(2);
  @$pb.TagNumber(3)
  set expiresInMs($core.int value) => $_setSignedInt32(2, value);
  @$pb.TagNumber(3)
  $core.bool hasExpiresInMs() => $_has(2);
  @$pb.TagNumber(3)
  void clearExpiresInMs() => $_clearField(3);
}

const $core.bool _omitFieldNames =
    $core.bool.fromEnvironment('protobuf.omit_field_names');
const $core.bool _omitMessageNames =
    $core.bool.fromEnvironment('protobuf.omit_message_names');
