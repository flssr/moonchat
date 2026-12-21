import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';

import 'property_helpers.dart';

class _ConversationSpec {
  const _ConversationSpec(this.type, this.ref);

  final String type;
  final String ref;

  String get key => '$type:$ref';
  String get id => 'c-$type-$ref';
}

const List<_ConversationSpec> _conversations = <_ConversationSpec>[
  _ConversationSpec('dm', '2'),
  _ConversationSpec('room', '7'),
];

const Map<String, Object?> _accountJson = <String, Object?>{
  'account_id': selfAccountId,
  'display_name': 'Tester',
  'type': 'human',
};

const Map<String, Object?> _friendJson = <String, Object?>{
  'peer_account_id': peerAccountId,
  'display_name': 'Peer',
  'status': 'accepted',
  'incoming': false,
  'requested_at': '2026-11-09T09:00:00Z',
};

const Map<String, Object?> _roomJson = <String, Object?>{
  'room_id': 7,
  'name': 'Room',
  'owner_account_id': selfAccountId,
  'joined_at': '2026-11-09T10:00:00Z',
};

class _SyncServer {
  final Map<String, List<MessageRecord>> _messages =
      <String, List<MessageRecord>>{
        for (final _ConversationSpec spec in _conversations)
          spec.key: <MessageRecord>[],
      };
  final Map<String, int> _readSeq = <String, int>{
    for (final _ConversationSpec spec in _conversations) spec.key: 0,
  };

  late final MockClient client = MockClient(_handle);

  MessageRecord append(_ConversationSpec spec, int senderId) {
    final List<MessageRecord> list = _messages[spec.key]!;
    final int seq = list.length + 1;
    final MessageRecord message = MessageRecord(
      messageId: '${spec.key}-m$seq',
      conversationId: spec.id,
      convSeq: seq,
      senderId: senderId,
      text: 'msg-$seq',
      sentAt: DateTime.utc(2026, 1, 1, 0, 0, seq),
      conversationType: spec.type,
      conversationRef: spec.ref,
      unreadDelta: senderId == selfAccountId ? 0 : 1,
    );
    list.add(message);
    return message;
  }

  List<MessageRecord> messagesFor(_ConversationSpec spec) =>
      List<MessageRecord>.unmodifiable(_messages[spec.key]!);

  void setReadSeq(_ConversationSpec spec, int value) {
    _readSeq[spec.key] = value;
  }

  int expectedUnread(_ConversationSpec spec) {
    final List<MessageRecord> list = _messages[spec.key]!;
    final int latest = list.length;
    final int read = min(_readSeq[spec.key]!, latest);
    return list
        .where(
          (MessageRecord message) =>
              message.convSeq > read && message.senderId != selfAccountId,
        )
        .length;
  }

  ConversationState stateAt(
    _ConversationSpec spec, {
    required int latestSeq,
    required int readSeq,
  }) {
    final List<MessageRecord> list = _messages[spec.key]!;
    final int latest = latestSeq < 0
        ? 0
        : (latestSeq > list.length ? list.length : latestSeq);
    final int read = readSeq < 0 ? 0 : (readSeq > latest ? latest : readSeq);
    final int unread = list
        .where(
          (MessageRecord message) =>
              message.convSeq > read &&
              message.convSeq <= latest &&
              message.senderId != selfAccountId,
        )
        .length;
    return ConversationState(
      conversationId: spec.id,
      readSeq: read,
      latestSeq: latest,
      unreadCount: unread,
      conversationType: spec.type,
      conversationRef: spec.ref,
      latestMessage: latest > 0 ? list[latest - 1] : null,
    );
  }

  ConversationState currentState(_ConversationSpec spec) {
    final int latest = _messages[spec.key]!.length;
    final int read = min(_readSeq[spec.key]!, latest);
    return stateAt(spec, latestSeq: latest, readSeq: read);
  }

  /// Finds a state that regresses a cursor and would change observable unread.
  ConversationState? regressionState(_ConversationSpec spec) {
    final ConversationState current = currentState(spec);
    for (int latest = current.latestSeq; latest >= 0; latest--) {
      final int maxRead = min(current.readSeq, latest);
      for (int read = maxRead; read >= 0; read--) {
        if (latest >= current.latestSeq && read >= current.readSeq) {
          continue;
        }
        final ConversationState stale = stateAt(
          spec,
          latestSeq: latest,
          readSeq: read,
        );
        if (stale.unreadCount != current.unreadCount) {
          return stale;
        }
      }
    }
    return null;
  }

  Map<String, Object?> _messageJson(MessageRecord message) => <String, Object?>{
    'message_id': message.messageId,
    'conversation_id': message.conversationId,
    'conv_seq': '${message.convSeq}',
    'sender_id': '${message.senderId}',
    'text': message.text,
    'sent_at': message.sentAt?.toIso8601String() ?? '2026-01-01T00:00:00Z',
    'conversation_type': message.conversationType,
    'conversation_ref': message.conversationRef,
    'unread_delta': message.unreadDelta,
  };

  Map<String, Object?> _stateJson(ConversationState state) => <String, Object?>{
    'conversation_id': state.conversationId,
    'read_seq': '${state.readSeq}',
    'latest_seq': '${state.latestSeq}',
    'unread_count': state.unreadCount,
    'latest_message': state.latestMessage == null
        ? null
        : _messageJson(state.latestMessage!),
    'conversation_type': state.conversationType,
    'conversation_ref': state.conversationRef,
  };

  Future<http.Response> _handle(http.Request request) async {
    final String path = request.url.path;
    final String method = request.method;
    if (method == 'POST' && path == '/api/auth/login') {
      return jsonResponse(<String, Object?>{
        'token': 'login-jwt',
        'expires_at': '2099-01-01T00:00:00Z',
        'account': _accountJson,
      });
    }
    if (method == 'POST' && path == '/api/sessions') {
      return jsonResponse(<String, Object?>{
        'account_id': selfAccountId,
        'display_name': 'Tester',
        'type': 'human',
        'login_token': 'login-jwt',
        'login_expires_at': '2099-01-01T00:00:00Z',
        'dispatch': <String, Object?>{
          'gateway_url': 'ws://dispatch.local/im',
          'credential': 'dispatch-jwt',
        },
        'expires_at': '2099-01-01T00:00:00Z',
      });
    }
    if (method == 'GET' && path == '/api/accounts/mine') {
      return jsonResponse(<String, Object?>{
        'items': <Object?>[_accountJson],
      });
    }
    if (method == 'GET' && path == '/api/friendships') {
      final bool accepted = request.url.queryParameters['status'] == 'accepted';
      return jsonResponse(<String, Object?>{
        'items': accepted ? <Object?>[_friendJson] : <Object?>[],
      });
    }
    if (method == 'GET' && path == '/api/rooms') {
      return jsonResponse(<String, Object?>{
        'items': <Object?>[_roomJson],
      });
    }
    if (method == 'GET' && path == '/api/blocklist') {
      return jsonResponse(<String, Object?>{'items': <Object?>[], 'total': 0});
    }
    if (method == 'GET' && path == '/api/conversations/unread-snapshot') {
      return jsonResponse(<String, Object?>{
        'conversations': <Object?>[
          for (final _ConversationSpec spec in _conversations)
            if (_messages[spec.key]!.isNotEmpty) _stateJson(currentState(spec)),
        ],
      });
    }
    if (path.startsWith('/api/conversations/')) {
      final List<String> parts = path.split('/');
      if (parts.length < 6) {
        return jsonResponse(<String, Object?>{'code': 'not_found'}, 404);
      }
      final String key = '${parts[3]}:${parts[4]}';
      final _ConversationSpec? spec = _conversationForKey(key);
      if (spec == null) {
        return jsonResponse(<String, Object?>{'code': 'not_found'}, 404);
      }
      final String action = parts[5];
      if (method == 'GET' && action == 'messages') {
        final List<MessageRecord> list = _messages[key]!;
        final String? after = request.url.queryParameters['after_seq'];
        final String? before = request.url.queryParameters['before_seq'];
        final int limit =
            int.tryParse(request.url.queryParameters['limit'] ?? '') ?? 50;
        if (after != null) {
          final int afterSeq = int.parse(after);
          final List<MessageRecord> page = list
              .where((MessageRecord message) => message.convSeq > afterSeq)
              .take(limit)
              .toList(growable: false);
          return jsonResponse(<String, Object?>{
            'messages': page.map(_messageJson).toList(growable: false),
          });
        }
        if (before != null) {
          final int beforeSeq = int.parse(before);
          final List<MessageRecord> filtered = list
              .where((MessageRecord message) => message.convSeq < beforeSeq)
              .toList(growable: false);
          final List<MessageRecord> page = filtered.length > limit
              ? filtered.sublist(filtered.length - limit)
              : filtered;
          return jsonResponse(<String, Object?>{
            'messages': page.map(_messageJson).toList(growable: false),
          });
        }
        final List<MessageRecord> page = list.length > limit
            ? list.sublist(list.length - limit)
            : List<MessageRecord>.unmodifiable(list);
        return jsonResponse(<String, Object?>{
          'messages': page.map(_messageJson).toList(growable: false),
        });
      }
      if (method == 'POST' && action == 'read') {
        return jsonResponse(_stateJson(currentState(spec)));
      }
    }
    return jsonResponse(<String, Object?>{
      'code': 'not_found',
      'message': 'no route',
    }, 404);
  }

  static _ConversationSpec? _conversationForKey(String key) {
    for (final _ConversationSpec spec in _conversations) {
      if (spec.key == key) {
        return spec;
      }
    }
    return null;
  }
}

class _SyncHarness {
  _SyncHarness(this.server, this.dispatch, this.state);

  final _SyncServer server;
  final TestDispatchChannel dispatch;
  final AppState state;

  static Future<_SyncHarness> start(PropertyContext context) async {
    final _SyncServer server = _SyncServer();
    for (final _ConversationSpec spec in _conversations) {
      final int initial = context.nextInt(1, 3);
      for (int i = 0; i < initial; i++) {
        final int sender = i == 0 || context.nextBool()
            ? peerAccountId
            : selfAccountId;
        server.append(spec, sender);
      }
    }
    final TestDispatchChannel dispatch = TestDispatchChannel(autoReady: true);
    final AppState state = createPropertyAppState(
      client: server.client,
      dispatch: dispatch,
    );
    // Disable read receipts so random event assertions stay timing-free.
    state.windowFocused = false;
    await state.login(email: 'a@b.c', password: 'password1');
    await waitForRealtimeReady(state);
    return _SyncHarness(server, dispatch, state);
  }

  void dispose() => state.dispose();
}

enum _ActionKind { inOrder, duplicate, gap, readForward }

class _SyncObservations {
  final Map<String, int> uiMaxSeq = <String, int>{};
  final Map<String, int> previewMaxSeq = <String, int>{};
}

int _maxUiSeq(AppState state, String key) {
  int maxSeq = 0;
  for (final ChatMessage message in state.messagesOf(key)) {
    final int? seq = message.convSeq;
    if (seq != null && seq > maxSeq) {
      maxSeq = seq;
    }
  }
  return maxSeq;
}

bool _sameStrings(List<String?> left, List<String?> right) {
  if (left.length != right.length) {
    return false;
  }
  for (int i = 0; i < left.length; i++) {
    if (left[i] != right[i]) {
      return false;
    }
  }
  return true;
}

void _assertSyncInvariants(
  PropertyContext context,
  _SyncHarness harness,
  _SyncObservations observations,
) {
  final AppState state = harness.state;
  int unreadSum = 0;
  for (final _ConversationSpec spec in _conversations) {
    final int unread = state.unreadFor(spec.key);
    final int expected = harness.server.expectedUnread(spec);
    context.require(
      unread >= 0,
      'unread-accounting',
      '${spec.key} unread=$unread is negative',
    );
    context.require(
      unread == expected,
      'unread-accounting',
      '${spec.key} local unread=$unread expected=$expected',
    );
    unreadSum += unread;

    final List<ChatMessage> messages = state.messagesOf(spec.key);
    final Set<String> seenIds = <String>{};
    int? previousSeq;
    for (final ChatMessage message in messages) {
      final String? id = message.serverIdText;
      if (id != null) {
        context.require(
          seenIds.add(id),
          'unique-message-application',
          '${spec.key} duplicate message_id=$id in UI',
        );
      }
      final int? seq = message.convSeq;
      if (seq != null) {
        if (previousSeq != null) {
          context.require(
            seq > previousSeq,
            'message-ordering',
            '${spec.key} conv_seq=$seq after $previousSeq',
          );
        }
        previousSeq = seq;
      }
    }

    final int observedUiMax = _maxUiSeq(state, spec.key);
    final int previousUiMax = observations.uiMaxSeq[spec.key] ?? 0;
    context.require(
      observedUiMax >= previousUiMax,
      'latest-seq-monotonic',
      '${spec.key} UI latest seq regressed from $previousUiMax '
          'to $observedUiMax',
    );
    observations.uiMaxSeq[spec.key] = observedUiMax;
    if (messages.isEmpty) {
      final int observedPreview = state.lastMessage(spec.key)?.convSeq ?? 0;
      final int previousPreview = observations.previewMaxSeq[spec.key] ?? 0;
      context.require(
        observedPreview >= previousPreview,
        'latest-seq-monotonic',
        '${spec.key} preview latest seq regressed from $previousPreview '
            'to $observedPreview',
      );
      observations.previewMaxSeq[spec.key] = observedPreview;
    }
  }
  context.require(
    state.totalUnread == unreadSum,
    'unread-accounting',
    'totalUnread=${state.totalUnread} expected=$unreadSum',
  );
}

void main() {
  propertyTest(
    'randomized sync events keep duplicate, ordering, cursor and unread invariants',
    (PropertyContext context) async {
      final _SyncHarness harness = await _SyncHarness.start(context);
      try {
        final _SyncObservations observations = _SyncObservations();
        _assertSyncInvariants(context, harness, observations);
        final List<({_ActionKind kind, _ConversationSpec spec})> actions =
            context.sequence<({_ActionKind kind, _ConversationSpec spec})>(
              minLength: 10,
              maxLength: 18,
              next: (PropertyContext ctx) => (
                kind: ctx.pick(_ActionKind.values),
                spec: ctx.pick(_conversations),
              ),
            );
        for (final ({_ActionKind kind, _ConversationSpec spec}) action
            in actions) {
          switch (action.kind) {
            case _ActionKind.inOrder:
              final int sender = context.nextBool()
                  ? selfAccountId
                  : peerAccountId;
              final MessageRecord message = harness.server.append(
                action.spec,
                sender,
              );
              harness.dispatch.emitMessage(message);
              await waitForRealtimeReady(harness.state);
            case _ActionKind.duplicate:
              final List<MessageRecord> existing = harness.server.messagesFor(
                action.spec,
              );
              final MessageRecord message = existing.isEmpty
                  ? harness.server.append(action.spec, peerAccountId)
                  : context.pick(existing);
              harness.dispatch.emitMessage(message);
              await waitForRealtimeReady(harness.state);
              final int uiCount = harness.state
                  .messagesOf(action.spec.key)
                  .length;
              final int unread = harness.state.unreadFor(action.spec.key);
              harness.dispatch.emitMessage(message);
              await waitForRealtimeReady(harness.state);
              context.require(
                harness.state.messagesOf(action.spec.key).length == uiCount,
                'unique-message-application',
                '${action.spec.key} replayed ${message.messageId} added a '
                    'second UI row',
              );
              context.require(
                harness.state.unreadFor(action.spec.key) == unread,
                'duplicate-unread-accounting',
                '${action.spec.key} replayed ${message.messageId} changed '
                    'unread from $unread '
                    'to ${harness.state.unreadFor(action.spec.key)}',
              );
            case _ActionKind.gap:
              harness.server.append(
                action.spec,
                context.nextBool() ? selfAccountId : peerAccountId,
              );
              final MessageRecord latest = harness.server.append(
                action.spec,
                context.nextBool() ? selfAccountId : peerAccountId,
              );
              harness.dispatch.emitMessage(latest);
              await waitForRealtimeReady(harness.state);
            case _ActionKind.readForward:
              final ConversationState current = harness.server.currentState(
                action.spec,
              );
              if (current.readSeq < current.latestSeq) {
                final int nextRead = context.nextInt(
                  current.readSeq + 1,
                  current.latestSeq,
                );
                harness.server.setReadSeq(action.spec, nextRead);
                harness.dispatch.emitRead(
                  harness.server.currentState(action.spec),
                );
                await waitForRealtimeReady(harness.state);
              }
          }
          _assertSyncInvariants(context, harness, observations);
        }
        _assertSyncInvariants(context, harness, observations);
      } finally {
        harness.dispose();
      }
    },
  );

  propertyTest(
    'regressed ConversationRead is discarded without regressing local state',
    (PropertyContext context) async {
      final _SyncHarness harness = await _SyncHarness.start(context);
      try {
        final _ConversationSpec spec = context.pick(_conversations);
        final ConversationState? stale = harness.server.regressionState(spec);
        context.require(
          stale != null,
          'generator',
          'no observable regression state for ${spec.key}',
        );
        final _SyncObservations observations = _SyncObservations();
        _assertSyncInvariants(context, harness, observations);
        final int unreadBefore = harness.state.unreadFor(spec.key);
        final List<String?> idsBefore = harness.state
            .messagesOf(spec.key)
            .map((ChatMessage message) => message.serverIdText)
            .toList(growable: false);
        harness.dispatch.emitRead(stale!);
        await Future<void>.delayed(Duration.zero);
        await Future<void>.delayed(Duration.zero);
        context.require(
          harness.state.unreadFor(spec.key) == unreadBefore,
          'latest-seq-monotonic',
          '${spec.key} stale read regressed unread from $unreadBefore '
              'to ${harness.state.unreadFor(spec.key)}',
        );
        context.require(
          harness.state.unreadFor(spec.key) ==
              harness.server.expectedUnread(spec),
          'unread-accounting',
          '${spec.key} stale read left unread '
              '${harness.state.unreadFor(spec.key)} expected '
              '${harness.server.expectedUnread(spec)}',
        );
        final List<String?> idsAfter = harness.state
            .messagesOf(spec.key)
            .map((ChatMessage message) => message.serverIdText)
            .toList(growable: false);
        context.require(
          _sameStrings(idsBefore, idsAfter),
          'latest-seq-monotonic',
          '${spec.key} stale read mutated UI messages',
        );
        final Stopwatch settleWatch = Stopwatch()..start();
        while (settleWatch.elapsed < const Duration(milliseconds: 1500)) {
          if (harness.state.realtimeUp && !harness.state.isSyncing) {
            break;
          }
          await Future<void>.delayed(const Duration(milliseconds: 10));
        }
        context.require(
          harness.state.realtimeUp &&
              !harness.state.isSyncing &&
              harness.dispatch.connectedCredentials.length == 1,
          'stale-read-resync-safety',
          '${spec.key} stale read left syncing=${harness.state.isSyncing} '
              'realtimeUp=${harness.state.realtimeUp} '
              'connects=${harness.dispatch.connectedCredentials.length} '
              'after 1.5s',
        );
        _assertSyncInvariants(context, harness, observations);
      } finally {
        harness.dispose();
      }
    },
  );

  propertyTest(
    'opening a conversation catches up complete ordered history without duplicates',
    (PropertyContext context) async {
      final _SyncHarness harness = await _SyncHarness.start(context);
      try {
        final _SyncObservations observations = _SyncObservations();
        for (final _ConversationSpec spec in _conversations) {
          final Conversation? conversation = harness.state.conversationOf(
            spec.key,
          );
          context.require(
            conversation != null,
            'caught-up-safety',
            'missing conversation ${spec.key}',
          );
          await harness.state.loadHistory(conversation!, open: true);
          final List<String?> actual = harness.state
              .messagesOf(spec.key)
              .map((ChatMessage message) => message.serverIdText)
              .toList(growable: false);
          final List<String?> expected = harness.server
              .messagesFor(spec)
              .map((MessageRecord message) => message.messageId)
              .toList(growable: false);
          context.require(
            _sameStrings(actual, expected),
            'caught-up-completeness',
            '${spec.key} UI ids=$actual expected=$expected',
          );
          _assertSyncInvariants(context, harness, observations);
        }
      } finally {
        harness.dispose();
      }
    },
  );

  propertyTest(
    'gap repair then opening conversation catches up skipped history',
    (PropertyContext context) async {
      final _SyncHarness harness = await _SyncHarness.start(context);
      try {
        final _ConversationSpec spec = context.pick(_conversations);
        final Conversation? conversation = harness.state.conversationOf(
          spec.key,
        );
        context.require(
          conversation != null,
          'caught-up-safety',
          'missing conversation ${spec.key}',
        );
        await harness.state.loadHistory(conversation!, open: true);
        harness.server.append(spec, peerAccountId);
        final MessageRecord skipped = harness.server.append(
          spec,
          peerAccountId,
        );
        harness.dispatch.emitMessage(skipped);
        await waitForRealtimeReady(harness.state);
        await harness.state.loadHistory(conversation, open: true);
        final List<String?> actual = harness.state
            .messagesOf(spec.key)
            .map((ChatMessage message) => message.serverIdText)
            .toList(growable: false);
        final List<String?> expected = harness.server
            .messagesFor(spec)
            .map((MessageRecord message) => message.messageId)
            .toList(growable: false);
        context.require(
          _sameStrings(actual, expected),
          'caught-up-completeness',
          '${spec.key} after gap UI ids=$actual expected=$expected',
        );
        _assertSyncInvariants(context, harness, _SyncObservations());
      } finally {
        harness.dispose();
      }
    },
  );

  propertyTest(
    'reconnect resyncs the snapshot and catch-up fills missed history safely',
    (PropertyContext context) async {
      final _SyncHarness harness = await _SyncHarness.start(context);
      try {
        final _SyncObservations observations = _SyncObservations();
        for (final _ConversationSpec spec in _conversations) {
          final Conversation? conversation = harness.state.conversationOf(
            spec.key,
          );
          context.require(
            conversation != null,
            'reconnect-safety',
            'missing conversation ${spec.key}',
          );
          await harness.state.loadHistory(conversation!, open: true);
        }
        _assertSyncInvariants(context, harness, observations);

        harness.dispatch.emitClosed();
        context.require(
          !harness.state.realtimeUp,
          'reconnect-safety',
          'realtimeUp stayed true after close',
        );
        for (final _ConversationSpec spec in _conversations) {
          final int missed = context.nextInt(1, 3);
          for (int i = 0; i < missed; i++) {
            harness.server.append(
              spec,
              context.nextBool() ? selfAccountId : peerAccountId,
            );
          }
        }
        await waitForRealtimeReady(
          harness.state,
          timeout: const Duration(seconds: 5),
        );
        context.require(
          harness.dispatch.connectedCredentials.length == 2,
          'reconnect-safety',
          'expected 2 connections, got '
              '${harness.dispatch.connectedCredentials.length}',
        );
        _assertSyncInvariants(context, harness, observations);

        for (final _ConversationSpec spec in _conversations) {
          final Conversation? conversation = harness.state.conversationOf(
            spec.key,
          );
          context.require(
            conversation != null,
            'reconnect-safety',
            'missing conversation ${spec.key} after reconnect',
          );
          await harness.state.loadHistory(conversation!, open: true);
          await waitForRealtimeReady(harness.state);
          final List<String?> actual = harness.state
              .messagesOf(spec.key)
              .map((ChatMessage message) => message.serverIdText)
              .toList(growable: false);
          final List<String?> expected = harness.server
              .messagesFor(spec)
              .map((MessageRecord message) => message.messageId)
              .toList(growable: false);
          context.require(
            _sameStrings(actual, expected),
            'caught-up-completeness',
            '${spec.key} after reconnect UI ids=$actual expected=$expected',
          );
          _assertSyncInvariants(context, harness, observations);
        }
      } finally {
        harness.dispose();
      }
    },
    seeds: reconnectSeeds,
  );
}
