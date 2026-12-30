import 'dart:async';
import 'dart:convert';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/captcha/captcha_challenge.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/app.dart';
import 'package:mondchat/greeting.dart';
import 'package:mondchat/message_cache.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/home_shell.dart';
import 'package:mondchat/ui/profile_panel.dart';

class _StubCaptcha implements CaptchaChallenge {
  _StubCaptcha(this.token);

  final String token;
  int calls = 0;

  @override
  Future<String> verify({
    required CaptchaConfig config,
    required String languageCode,
  }) async {
    calls++;
    return token;
  }

  @override
  void cancel() {}
}

/// 实时通道在测试里不连 WebSocket：只喂事件、看状态归并。
class _FakeDispatch implements DispatchChannel {
  bool connected = false;
  String? token;
  int connects = 0;
  DispatchHandlers? _handlers;

  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {
    expect(credential.credential, isNotEmpty);
    expect(credential.gatewayUrl, isNotEmpty);
    token = credential.credential;
    _handlers = handlers;
    connected = true;
    connects++;
    handlers.onReady(10000);
  }

  final List<String> typingPeers = <String>[];

  @override
  void sendTyping(String peerAccountId) => typingPeers.add(peerAccountId);

  @override
  Future<void> disconnect() async {
    connected = false;
  }

  void emitMessage(MessageRecord message) => _handlers?.onMessage(message);

  void emitRead(ConversationState state) => _handlers?.onRead(state);

  void emitTyping(TypingEvent event) => _handlers?.onTyping(event);

  void close() {
    connected = false;
    _handlers?.onClosed(StateError('socket closed'));
  }
}

Map<String, Object?> _account(int id, String name, {String type = 'human'}) =>
    <String, Object?>{'account_id': id, 'display_name': name, 'type': type};

http.Response _json(Object? body, int status) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

class _M {
  _M(
    this.seq,
    this.sender,
    this.text, {
    required this.id,
    this.clientId,
    this.replyTo,
  });

  final int seq;
  final int sender;
  final String text;
  final String id;
  final String? clientId;
  final Map<String, Object?>? replyTo;

  Map<String, Object?> json(String type, String ref) => <String, Object?>{
    'message_id': id,
    'conversation_id': 'c-$type-$ref',
    'conv_seq': '$seq',
    'sender_id': '$sender',
    'client_message_id': clientId,
    'text': text,
    'sent_at': '2026-11-10T09:00:00Z',
    'conversation_type': type,
    'conversation_ref': ref,
    if (replyTo != null) 'reply_to': replyTo,
  };
}

/// 有状态的假 Biz：好友/群真的增删，消息、快照与已读按 Dispatch 契约回。
class _FakeBiz {
  final List<Map<String, Object?>> friends = <Map<String, Object?>>[
    <String, Object?>{
      'peer_account_id': 2,
      'display_name': '小助手',
      'status': 'accepted',
      'incoming': false,
      'requested_at': '2026-11-09T09:00:00Z',
    },
  ];
  final List<Map<String, Object?>> pending = <Map<String, Object?>>[];
  final List<Map<String, Object?>> outgoing = <Map<String, Object?>>[];
  final List<Map<String, Object?>> rooms = <Map<String, Object?>>[
    <String, Object?>{
      'room_id': 7,
      'name': '月球基地',
      'owner_account_id': 1,
      'joined_at': '2026-11-09T10:00:00Z',
    },
  ];
  final Set<int> blocked = <int>{};
  final Map<int, List<Map<String, Object?>>> roomMembers =
      <int, List<Map<String, Object?>>>{};
  final List<(int, int)> invited = <(int, int)>[];
  bool unauthorized = false;
  final List<Map<String, Object?>> registered = <Map<String, Object?>>[];
  int _nextRoom = 8;

  final Map<String, List<_M>> threads = <String, List<_M>>{};
  final Map<String, int> readSeqs = <String, int>{};

  /// Per-conversation visibility floor (`visibility_start_seq`): messages
  /// below it are never returned by history, like after a room rejoin.
  final Map<String, int> visibleFrom = <String, int>{};
  final List<String> historyCalls = <String>[];
  final List<int> memberCountCalls = <int>[];
  final Set<int> onlinePeers = <int>{};
  int acceptedFriendListCalls = 0;
  final List<
    ({String type, String ref, String text, String clientId, String? replyTo})
  >
  sent =
      <
        ({
          String type,
          String ref,
          String text,
          String clientId,
          String? replyTo,
        })
      >[];
  final List<int> readMarks = <int>[];
  int _nextMessageId = 9001;
  String? lastSentMessageId;
  Completer<void>? sendGate;
  Completer<void>? markReadGate;
  String? failNextSendCode;
  bool markReadFails = false;

  int _nextSeq(String key) =>
      (threads[key]?.isEmpty ?? true) ? 1 : threads[key]!.last.seq + 1;

  String seedMessage(
    String type,
    String ref, {
    required int sender,
    required String text,
    Map<String, Object?>? replyTo,
  }) {
    final String key = '$type:$ref';
    final List<_M> thread = threads.putIfAbsent(key, () => <_M>[]);
    final String id = 'srv${_nextMessageId++}';
    thread.add(_M(_nextSeq(key), sender, text, id: id, replyTo: replyTo));
    return id;
  }

  Map<String, Object?> stateJson(String key) {
    final List<String> parts = key.split(':');
    final String type = parts[0];
    final String ref = parts[1];
    final List<_M> thread = threads[key] ?? const <_M>[];
    final int readSeq = readSeqs[key] ?? 0;
    final int me = 1;
    return <String, Object?>{
      'conversation_id': 'c-$type-$ref',
      'read_seq': '$readSeq',
      'latest_seq': '${thread.isEmpty ? 0 : thread.last.seq}',
      'unread_count': thread
          .where((_M m) => m.seq > readSeq && m.sender != me)
          .length,
      'latest_message': thread.isEmpty ? null : thread.last.json(type, ref),
      'conversation_type': type,
      'conversation_ref': ref,
    };
  }

  late final MockClient client = MockClient(_handle);

  Future<http.Response> _handle(http.Request req) async {
    if (unauthorized) {
      return _json(<String, Object?>{
        'code': 'unauthenticated',
        'message': 'expired',
      }, 401);
    }
    final String path = req.url.path;
    final String method = req.method;
    final Map<String, dynamic> body = req.body.isEmpty
        ? <String, dynamic>{}
        : jsonDecode(req.body) as Map<String, dynamic>;

    final bool needsAuth =
        path != '/api/auth/login' &&
        path != '/api/auth/register' &&
        path != '/api/auth/captcha-config' &&
        path != '/api/auth/email-code' &&
        !(path == '/api/sessions' && body.containsKey('account_key'));
    if (needsAuth) {
      final String? auth =
          req.headers['authorization'] ?? req.headers['Authorization'];
      if (auth == null || !auth.startsWith('Bearer ') || auth.length <= 7) {
        return _json(<String, Object?>{
          'code': 'unauthenticated',
          'message': 'no token',
        }, 401);
      }
    }

    if (method == 'GET' && path == '/api/conversations/unread-snapshot') {
      return _json(<String, Object?>{
        'conversations': <Object?>[
          for (final String key in threads.keys)
            if ((threads[key] ?? const <_M>[]).isNotEmpty) stateJson(key),
        ],
      }, 200);
    }
    if (path.startsWith('/api/conversations/')) {
      final List<String> parts = path.split('/');
      // /api/conversations/{type}/{ref}/{messages|read}
      final String type = parts[3];
      final String ref = parts[4];
      final String action = parts[5];
      final String key = '$type:$ref';
      final List<_M> thread = threads.putIfAbsent(key, () => <_M>[]);
      if (method == 'GET' && action == 'messages') {
        final String? before = req.url.queryParameters['before_seq'];
        final String? after = req.url.queryParameters['after_seq'];
        final int limit =
            int.tryParse(req.url.queryParameters['limit'] ?? '') ?? 50;
        historyCalls.add('$key:$before:$after');
        final int floor = visibleFrom[key] ?? 0;
        List<_M> page;
        if (after != null) {
          page = thread
              .where((_M m) => m.seq >= floor && m.seq > int.parse(after))
              .take(limit)
              .toList();
        } else {
          final int? beforeSeq = before == null ? null : int.parse(before);
          page = thread
              .where(
                (_M m) =>
                    m.seq >= floor && (beforeSeq == null || m.seq < beforeSeq),
              )
              .toList()
              .reversed
              .take(limit)
              .toList();
        }
        return _json(<String, Object?>{
          'messages': page.map((_M m) => m.json(type, ref)).toList(),
        }, 200);
      }
      if (method == 'POST' && action == 'messages') {
        final String text = (body['text'] as String).trim();
        final String clientId = (body['client_message_id'] as String?) ?? '';
        final String? replyToId = body['reply_to_message_id'] as String?;
        sent.add((
          type: type,
          ref: ref,
          text: text,
          clientId: clientId,
          replyTo: replyToId,
        ));
        final String? failure = failNextSendCode;
        if (failure != null) {
          failNextSendCode = null;
          return _json(<String, Object?>{
            'code': failure,
            'message': failure,
          }, failure == 'rate_limited' ? 429 : 403);
        }
        Map<String, Object?>? reply;
        if (replyToId != null) {
          for (final _M candidate in thread) {
            if (candidate.id == replyToId) {
              reply = <String, Object?>{
                'message_id': candidate.id,
                'sender_id': '${candidate.sender}',
                'text': candidate.text,
              };
              break;
            }
          }
        }
        final int seq = _nextSeq(key);
        final String id = 'srv${_nextMessageId++}';
        final _M stored = _M(
          seq,
          1,
          text,
          id: id,
          clientId: clientId,
          replyTo: reply,
        );
        thread.add(stored);
        lastSentMessageId = id;
        final Completer<void>? gate = sendGate;
        if (gate != null) {
          await gate.future;
        }
        return _json(<String, Object?>{
          ...stored.json(type, ref),
          'conversation': <String, Object?>{'type': type, 'id': ref},
        }, 201);
      }
      if (method == 'POST' && action == 'read') {
        if (markReadFails) {
          return _json(<String, Object?>{
            'code': 'upstream_unavailable',
            'message': 'read failed',
          }, 500);
        }
        final Completer<void>? gate = markReadGate;
        if (gate != null) {
          await gate.future;
        }
        final int seq = int.parse(body['read_seq'] as String);
        readMarks.add(seq);
        readSeqs[key] = seq > (readSeqs[key] ?? 0) ? seq : readSeqs[key]!;
        return _json(stateJson(key), 200);
      }
    }

    if (method == 'GET' && path == '/api/auth/captcha-config') {
      return _json(<String, Object?>{
        'prefix': 'pfx',
        'scene_id': 'scene',
        'region': 'cn',
      }, 200);
    }
    if (method == 'POST' && path == '/api/auth/email-code') {
      return _json(<String, Object?>{
        'ttl_seconds': 300,
        'cooldown_seconds': 60,
      }, 200);
    }
    if (method == 'POST' && path == '/api/auth/register') {
      registered.add(<String, Object?>{
        'email': body['email'],
        'display_name': body['display_name'],
        'email_code': body['email_code'],
      });
      return _json(<String, Object?>{
        'account_id': 5,
        'display_name': body['display_name'],
        'type': 'human',
      }, 201);
    }
    if (method == 'POST' && path == '/api/auth/login') {
      if (body['email'] == 'new@b.c') {
        return _json(<String, Object?>{
          'token': 'login-jwt',
          'expires_at': '2026-11-20T00:00:00Z',
          'account': _account(5, '新人'),
        }, 200);
      }
      return _json(<String, Object?>{
        'token': 'login-jwt',
        'expires_at': '2026-11-20T00:00:00Z',
        'account': _account(1, '阿月'),
      }, 200);
    }
    if (method == 'POST' && path == '/api/sessions') {
      final int id = (body['account_id'] as num?)?.toInt() ?? 1;
      final String auth =
          req.headers['authorization'] ?? req.headers['Authorization'] ?? '';
      if (auth == 'Bearer login-jwt-2' && id != 2) {
        return _json(<String, Object?>{
          'code': 'forbidden',
          'message': '这个账号不在你名下',
        }, 403);
      }
      return _json(<String, Object?>{
        'account_id': id,
        'display_name': id == 1 ? '阿月' : '小助手',
        'type': id == 1 ? 'human' : 'agent',
        'login_token': 'login-jwt-$id',
        'login_expires_at': '2027-11-20T00:00:00Z',
        'dispatch': <String, Object?>{
          'gateway_url': 'ws://dispatch.local/im',
          'credential': 'dispatch-jwt-$id',
        },
        'expires_at': '2027-11-11T10:00:00Z',
      }, 200);
    }
    if (method == 'GET' && path == '/api/accounts/mine') {
      final String auth =
          req.headers['authorization'] ?? req.headers['Authorization'] ?? '';
      final bool asAgent = auth == 'Bearer login-jwt-2';
      return _json(<String, Object?>{
        'items': asAgent
            ? <Object?>[_account(2, '小助手', type: 'agent')]
            : <Object?>[_account(1, '阿月'), _account(2, '小助手', type: 'agent')],
      }, 200);
    }
    if (method == 'GET' && path == '/api/friendships') {
      final bool wantPending = req.url.queryParameters['status'] == 'pending';
      if (!wantPending) {
        acceptedFriendListCalls++;
      }
      final List<Map<String, Object?>> list = wantPending
          ? pending
          : friends
                .map(
                  (Map<String, Object?> f) => <String, Object?>{
                    ...f,
                    'online': onlinePeers.contains(
                      (f['peer_account_id'] as num).toInt(),
                    ),
                  },
                )
                .toList();
      return _json(<String, Object?>{'items': list}, 200);
    }
    if (method == 'POST' && path == '/api/friendships') {
      final int peer = (body['peer_account_id'] as num).toInt();
      outgoing.add(<String, Object?>{
        'peer_account_id': peer,
        'display_name': '阿星',
        'status': 'pending',
        'incoming': false,
        'requested_at': '2026-11-10T09:00:00Z',
      });
      return _json(<String, Object?>{
        'peer_account_id': peer,
        'status': 'pending',
        'incoming': false,
      }, 201);
    }
    if (method == 'POST' && path.startsWith('/api/friendships/')) {
      final int peer = int.parse(path.split('/').last);
      if (body['action'] == 'accept') {
        pending.removeWhere(
          (Map<String, Object?> f) => f['peer_account_id'] == peer,
        );
        friends.add(<String, Object?>{
          'peer_account_id': peer,
          'display_name': '阿星',
          'status': 'accepted',
          'incoming': false,
          'requested_at': '2026-11-10T09:00:00Z',
        });
        return _json(<String, Object?>{
          'peer_account_id': peer,
          'status': 'accepted',
        }, 200);
      }
      pending.removeWhere(
        (Map<String, Object?> f) => f['peer_account_id'] == peer,
      );
      return http.Response('', 204);
    }
    if (method == 'DELETE' && path.startsWith('/api/friendships/')) {
      final int peer = int.parse(path.split('/').last);
      friends.removeWhere(
        (Map<String, Object?> f) => f['peer_account_id'] == peer,
      );
      return http.Response('', 204);
    }
    if (method == 'GET' && path == '/api/blocklist') {
      final List<Map<String, Object?>> items = <Map<String, Object?>>[];
      for (final int id in blocked) {
        String displayName = '对方';
        for (final Map<String, Object?> f in friends) {
          if (f['peer_account_id'] == id) {
            displayName = f['display_name'] as String;
            break;
          }
        }
        items.add(<String, Object?>{
          'account_id': id,
          'display_name': displayName,
          'created_at': '2026-11-10T09:00:00Z',
        });
      }
      return _json(<String, Object?>{
        'items': items,
        'total': items.length,
      }, 200);
    }
    if (method == 'POST' && path == '/api/blocklist') {
      final int id = (body['account_id'] as num).toInt();
      blocked.add(id);
      return _json(<String, Object?>{'account_id': id}, 201);
    }
    if (method == 'DELETE' && path.startsWith('/api/blocklist/')) {
      blocked.remove(int.parse(path.split('/').last));
      return http.Response('', 204);
    }
    if (method == 'GET' && path == '/api/rooms') {
      return _json(<String, Object?>{'items': rooms}, 200);
    }
    if (method == 'GET' && path == '/api/rooms/7/members') {
      return _json(<String, Object?>{
        'items': <Object?>[
          <String, Object?>{
            'account_id': 1,
            'display_name': '阿月',
            'is_friend': true,
            'joined_at': '2026-11-09T10:00:00Z',
          },
          <String, Object?>{
            'account_id': 2,
            'display_name': '小助手',
            'is_friend': true,
            'joined_at': '2026-11-09T10:00:00Z',
          },
        ],
        'page': 1,
        'size': 50,
        'total': 5,
      }, 200);
    }
    if (method == 'GET' && path.endsWith('/member-count')) {
      final int roomId = int.parse(path.split('/')[3]);
      memberCountCalls.add(roomId);
      return _json(<String, Object?>{'member_count': roomId == 7 ? 5 : 1}, 200);
    }
    if (method == 'POST' &&
        path.startsWith('/api/rooms/') &&
        path.endsWith('/members') &&
        path.split('/').length == 5) {
      final int roomId = int.parse(path.split('/')[3]);
      final int accountId = (body['account_id'] as num).toInt();
      invited.add((roomId, accountId));
      String displayName = '好友';
      for (final Map<String, Object?> f in friends) {
        if (f['peer_account_id'] == accountId) {
          displayName = f['display_name'] as String;
          break;
        }
      }
      final List<Map<String, Object?>> members = roomMembers.putIfAbsent(
        roomId,
        () => <Map<String, Object?>>[],
      );
      if (members.every(
        (Map<String, Object?> m) => m['account_id'] != accountId,
      )) {
        members.add(<String, Object?>{
          'account_id': accountId,
          'display_name': displayName,
          'is_friend': true,
          'joined_at': '2026-11-10T13:00:00Z',
        });
      }
      return _json(<String, Object?>{
        'room_id': roomId,
        'account_id': accountId,
        'joined_at': '2026-11-10T13:00:00Z',
      }, 201);
    }
    if (method == 'GET' &&
        path.startsWith('/api/rooms/') &&
        path.endsWith('/members')) {
      final int roomId = int.parse(path.split('/')[3]);
      final List<Map<String, Object?>> members =
          roomMembers[roomId] ?? const <Map<String, Object?>>[];
      return _json(<String, Object?>{
        'items': members,
        'page': 1,
        'size': 50,
        'total': members.length,
      }, 200);
    }
    if (method == 'POST' && path == '/api/rooms') {
      final int roomId = _nextRoom++;
      final Map<String, Object?> room = <String, Object?>{
        'room_id': roomId,
        'name': body['name'],
        'owner_account_id': 1,
        'created_at': '2026-11-10T12:00:00Z',
      };
      rooms.add(room);
      return _json(room, 201);
    }
    if (method == 'DELETE' && path.endsWith('/members/me')) {
      final int roomId = int.parse(path.split('/')[3]);
      rooms.removeWhere((Map<String, Object?> r) => r['room_id'] == roomId);
      return http.Response('', 204);
    }
    if (method == 'GET' && path.startsWith('/api/accounts/')) {
      final int id = int.parse(path.split('/').last);
      return _json(<String, Object?>{
        'account_id': id,
        'display_name': id == 2 ? '小助手' : '阿星',
        'is_friend': id == 2,
      }, 200);
    }
    return _json(<String, Object?>{
      'code': 'not_found',
      'message': 'no route',
    }, 404);
  }
}

class _FakeCache implements MessageCacheStore {
  final Map<int, Map<String, Object?>> saved = <int, Map<String, Object?>>{};

  @override
  Map<String, Object?>? load(int accountId) => saved[accountId];

  @override
  void save(int accountId, Map<String, Object?> data) =>
      saved[accountId] = data;

  @override
  void clear(int accountId) => saved.remove(accountId);
}

MessageRecord _record({
  String type = 'dm',
  String ref = '2',
  required int seq,
  required int sender,
  required String text,
  String? id,
  String? clientId,
  MessageReply? replyTo,
  int? unreadDelta,
  DateTime? sentAt,
}) => MessageRecord(
  messageId: id ?? '$type-$ref-$seq',
  conversationId: 'c-$type-$ref',
  convSeq: seq,
  senderId: sender,
  text: text,
  sentAt: sentAt ?? DateTime.now().toUtc(),
  conversationType: type,
  conversationRef: ref,
  clientMessageId: clientId,
  replyTo: replyTo,
  unreadDelta: unreadDelta ?? (sender == 1 ? 0 : 1),
);

AppState _stateOn(
  _FakeBiz biz, {
  _FakeDispatch? dispatch,
  SessionStore? session,
  MessageCacheStore? cache,
  DateTime Function()? now,
}) => AppState(
  api: ApiClient(baseUrl: 'http://mock.local', client: biz.client),
  dispatch: dispatch ?? _FakeDispatch(),
  session: session,
  cache: cache,
  now: now,
);

/// 等 READY 后的快照请求与缓冲归并跑完。
Future<void> _settle(AppState state) async {
  for (int i = 0; i < 100 && state.isSyncing; i++) {
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
  await Future<void>.delayed(Duration.zero);
}

void main() {
  test('登录后拉齐账号、好友、待处理与群，会话列表由好友与群拼出', () async {
    final _FakeBiz biz = _FakeBiz();
    biz.pending.add(<String, Object?>{
      'peer_account_id': 3,
      'display_name': '阿星',
      'status': 'pending',
      'incoming': true,
      'requested_at': '2026-11-10T09:00:00Z',
    });
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);

    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    expect(state.isReady, isTrue);
    expect(state.account?.displayName, '阿月');
    expect(state.accounts.length, 2);
    expect(state.friends.single.peerAccountId, 2);
    expect(state.pending.single.displayName, '阿星');
    expect(state.rooms.single.name, '月球基地');
    expect(state.conversations.map((Conversation c) => c.key), <String>[
      'dm:2',
      'room:7',
    ]);
  });

  test('登录后接上 Dispatch 通道并进入 LIVE', () async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    addTearDown(state.dispose);

    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    expect(dispatch.connected, isTrue);
    expect(dispatch.token, 'dispatch-jwt-1');
    expect(state.realtimeUp, isTrue);
    expect(state.isSyncing, isFalse);
  });

  test('发言成功：走 Biz REST，本地先落「发送中」，响应落定序号与 id', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    final Conversation dm = state.conversations.first;
    await state.sendMessage(dm, '  你好  ');

    final ChatMessage msg = state.messagesOf(dm.key).single;
    expect(msg.text, '你好');
    expect(msg.state, MessageState.sent);
    expect(msg.serverIdText, isNotNull);
    expect(msg.convSeq, 1);
    expect(biz.sent.single.type, 'dm');
    expect(biz.sent.single.ref, '2');
    expect(biz.sent.single.text, '你好');
    expect(biz.sent.single.clientId, isNotEmpty);
  });

  test('引用回复把 reply_to_message_id 发给 Biz，并把服务端摘要留在气泡上', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '被引用的原文');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    final Conversation dm = state.conversations.first;
    await state.loadHistory(dm, open: true);
    final ChatMessage target = state.messagesOf(dm.key).single;

    await state.sendMessage(dm, '引用回复', replyTo: target);

    expect(biz.sent.single.replyTo, target.serverIdText);
    final ChatMessage reply = state.messagesOf(dm.key).last;
    expect(reply.text, '引用回复');
    expect(reply.replyTo?.messageId, target.serverIdText);
    expect(reply.replyTo?.senderId, 2);
    expect(reply.replyTo?.text, '被引用的原文');
  });

  test('实时消息带 reply_to 时气泡保留引用摘要', () async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;
    state.selectConversation(dm.key);

    dispatch.emitMessage(
      _record(
        seq: 1,
        sender: 2,
        text: '回复正文',
        replyTo: const MessageReply(
          messageId: '9000',
          senderId: 2,
          text: '原消息',
        ),
      ),
    );
    await _settle(state);

    final ChatMessage message = state.messagesOf(dm.key).single;
    expect(message.replyTo?.messageId, '9000');
    expect(message.replyTo?.senderId, 2);
    expect(message.replyTo?.text, '原消息');
  });

  testWidgets('消息气泡显示引用块：原发送者与原文摘要', (WidgetTester tester) async {
    final _FakeBiz biz = _FakeBiz();
    final String originalId = biz.seedMessage(
      'dm',
      '2',
      sender: 2,
      text: '原始正文',
    );
    biz.seedMessage(
      'dm',
      '2',
      sender: 2,
      text: '回复正文',
      replyTo: <String, Object?>{
        'message_id': originalId,
        'sender_id': '2',
        'text': '原始正文',
      },
    );
    final AppState state = _stateOn(biz);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await tester.pump();
    state.selectConversation('dm:2');
    await state.loadHistory(state.conversationOf('dm:2')!, open: true);
    // 输入框自带光标闪烁，pumpAndSettle 永远等不到静止；这里只推几帧。
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('回复正文'), findsWidgets);
    expect(find.text('原始正文'), findsNWidgets(2));
    state.dispose();
  });

  test('发言被限流：消息标失败并保留正文，异常带 rate_limited', () async {
    final _FakeBiz biz = _FakeBiz()..failNextSendCode = 'rate_limited';
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    final Conversation dm = state.conversations.first;
    await expectLater(
      state.sendMessage(dm, '再说一句'),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'rate_limited',
        ),
      ),
    );

    final ChatMessage msg = state.messagesOf(dm.key).single;
    expect(msg.state, MessageState.failed);
    expect(msg.text, '再说一句');
  });

  test('推送消息按会话坐标归并，重复 id 不重复计算未读', () async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    dispatch.emitMessage(_record(seq: 1, sender: 2, text: '在吗'));
    dispatch.emitMessage(_record(seq: 1, sender: 2, text: '在吗'));
    await _settle(state);

    expect(state.unreadFor('dm:2'), 1);
    expect(state.lastMessage('dm:2')?.text, '在吗');
  });

  test('打开群聊时拉取当前人数并更新会话标题', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    expect(state.roomMemberCountOf(7), isNull);

    state.selectConversation('room:7');
    await Future<void>.delayed(Duration.zero);

    expect(biz.memberCountCalls, contains(7));
    expect(state.roomMemberCountOf(7), 5);
    expect(
      state.conversations.firstWhere((Conversation c) => c.isRoom).memberCount,
      5,
    );
  });

  test('消息发送者显示名：群聊用成员昵称，私聊用会话标题，自己用账号名', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('room', '7', sender: 2, text: '你好');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation room = state.conversationOf('room:7')!;
    await state.loadMembers(7);

    expect(state.senderNameFor(room, state.lastMessage('room:7')!), '小助手');

    final Conversation dm = state.conversationOf('dm:2')!;
    final ChatMessage peer = ChatMessage(
      localId: 'peer',
      conversationKey: dm.key,
      text: '在吗',
      sentAt: DateTime.now(),
      state: MessageState.sent,
      mine: false,
      senderAccountId: 2,
    );
    expect(state.senderNameFor(dm, peer), '小助手');

    final ChatMessage mine = ChatMessage(
      localId: 'mine',
      conversationKey: dm.key,
      text: '在',
      sentAt: DateTime.now(),
      state: MessageState.sent,
      mine: true,
      senderAccountId: 1,
    );
    expect(state.senderNameFor(dm, mine), '阿月');
  });

  test('群推送用 conversation_ref 归到 room:<room_id>，历史也按群号查', () async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    dispatch.emitMessage(
      _record(type: 'room', ref: '7', seq: 1, sender: 2, text: '群里说的'),
    );
    await _settle(state);
    expect(state.unreadFor('room:7'), 1);

    final Conversation room = state.conversations.firstWhere(
      (Conversation c) => c.isRoom,
    );
    await state.loadHistory(room);
    expect(biz.historyCalls.last, startsWith('room:7:'));
  });

  test('发好友申请后重新拉取，outgoing 不混进待处理', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    expect(state.pending, isEmpty);

    await state.requestFriend(4);

    expect(biz.outgoing.single['peer_account_id'], 4);
    expect(state.pending, isEmpty);
  });

  test('同意申请：申请移出待处理、进好友列表并自动打招呼', () async {
    final _FakeBiz biz = _FakeBiz();
    biz.pending.add(<String, Object?>{
      'peer_account_id': 4,
      'display_name': '阿星',
      'status': 'pending',
      'incoming': true,
      'requested_at': '2026-11-10T09:00:00Z',
    });
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');

    await state.respondFriend(4, 'accept');

    expect(state.pending, isEmpty);
    expect(
      biz.friends.map((Map<String, Object?> f) => f['peer_account_id']),
      contains(4),
    );
    final ChatMessage greeting = state
        .messagesOf('dm:4')
        .firstWhere((ChatMessage m) => m.text == '我们已经是好友啦，一起来聊天吧OWO');
    expect(greeting.mine, isTrue);
  });

  test('欢迎语第一次被拒：2 秒后用同一个气泡补发成功', () async {
    final _FakeBiz biz = _FakeBiz()..failNextSendCode = 'not_friend';
    biz.pending.add(<String, Object?>{
      'peer_account_id': 4,
      'display_name': '阿星',
      'status': 'pending',
      'incoming': true,
      'requested_at': '2026-11-10T09:00:00Z',
    });
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');

    await state.respondFriend(4, 'accept');
    expect(state.lastMessage('dm:4')?.state, MessageState.failed);

    await Future<void>.delayed(const Duration(milliseconds: 2300));
    expect(
      state.lastMessage('dm:4')?.state,
      MessageState.sent,
      reason: '2 秒后补发成功',
    );
    expect(biz.sent.length, 2);
  });

  test('删好友：写 tombstone 后从列表消失', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await state.requestFriend(4);
    await state.respondFriend(4, 'accept');

    await state.deleteFriend(4);

    expect(
      state.friends.map((Friendship f) => f.peerAccountId),
      isNot(contains(4)),
    );
  });

  test('建群：创建后群列表立刻包含它', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    expect(state.rooms.length, 1);

    final Room room = await state.createRoom('新群');

    expect(room.name, '新群');
    expect(state.rooms.map((Room r) => r.roomId), contains(room.roomId));
    expect(
      state.conversations.map((Conversation c) => c.key),
      contains('room:${room.roomId}'),
    );
  });

  test('建群后只通过邀请好友入群：成员接口调用并刷新成员列表', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    final Room room = await state.createRoom('新群');
    await state.addMember(room.roomId, 2);

    expect(biz.invited, <(int, int)>[(room.roomId, 2)]);
    expect(
      state.membersOf(room.roomId)?.items.map((RoomMember m) => m.accountId),
      contains(2),
    );
  });

  test('退群：群列表移除，当前群会话也清掉', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    state.selectConversation('room:7');

    await state.leaveRoom(7);

    expect(state.rooms, isEmpty);
    expect(
      state.conversations.map((Conversation c) => c.key),
      isNot(contains('room:7')),
    );
    expect(state.activeConversationKey, isNull);
  });

  test('401 一律回登录页并清掉凭据与通道', () async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    biz.unauthorized = true;
    await expectLater(
      state.refreshAll(),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'unauthenticated',
        ),
      ),
    );

    expect(state.isReady, isFalse);
    expect(state.loginToken, isNull);
    expect(state.account, isNull);
    expect(state.credential, isNull);
    expect(dispatch.connected, isFalse);
  });

  test('注册不签发 JWT，先过人机验证取邮箱验证码再注册与登录', () async {
    final _FakeBiz biz = _FakeBiz();
    final _StubCaptcha captcha = _StubCaptcha('captcha-token-1');
    final AppState state = AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: biz.client),
      dispatch: _FakeDispatch(),
      captcha: captcha,
    );
    addTearDown(state.dispose);

    final EmailCodeResult codeRes = await state.requestRegisterEmailCode(
      email: 'new@b.c',
    );
    expect(codeRes.ttlSeconds, 300);
    expect(codeRes.cooldownSeconds, 60);
    expect(captcha.calls, 1);

    await state.register(
      email: 'new@b.c',
      password: 'password1',
      displayName: '新人',
      emailCode: '123456',
    );
    expect(state.isReady, isFalse);
    expect(biz.registered.single['email'], 'new@b.c');
    expect(biz.registered.single['email_code'], '123456');

    await state.login(email: 'new@b.c', password: 'password1');
    expect(state.isReady, isTrue);
  });

  testWidgets('三个主视图靠状态切换，切走时清掉当前会话', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    expect(state.view, 'contacts');
    expect(find.text('好友 1'), findsOneWidget);

    await tester.tap(find.byTooltip('账号'));
    await tester.pumpAndSettle();
    expect(state.view, 'account');
    expect(find.text('当前账号'), findsOneWidget);

    state.selectConversation('dm:2');
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    expect(state.activeConversationKey, isNull);
    state.dispose();
  });

  testWidgets('输入提示显示在输入框上方，2 秒后自动消失', (WidgetTester tester) async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    state.selectConversation('dm:2');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('对方正在输入…'), findsNothing);

    dispatch.emitTyping(
      TypingEvent(
        senderId: 2,
        sentAt: DateTime.now().toUtc(),
        expiresInMs: 5000,
      ),
    );
    await tester.pump();
    expect(find.text('对方正在输入…'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('对方正在输入…')).dy,
      lessThan(tester.getTopLeft(find.text('写点什么…')).dy),
      reason: '提示在输入框上方，不在会话标题第二行',
    );

    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('对方正在输入…'), findsNothing);
    state.dispose();
  });

  testWidgets('窄屏下联系人与账号上下堆叠，不横向溢出', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(620, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.byTooltip('收起会话列表'), findsNothing);
    state.setSelectedContact(2);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('发消息'), findsOneWidget);
    expect(
      tester.getTopLeft(find.byType(ProfilePanel)).dy,
      greaterThan(tester.getTopLeft(find.text('联系人')).dy),
    );

    tester.view.physicalSize = const Size(390, 844);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);

    await tester.tap(find.byTooltip('账号'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    state.dispose();
  });

  testWidgets('建群时只能从好友里邀请，创建后进入新群会话', (WidgetTester tester) async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.add));
    await tester.pumpAndSettle();
    await tester.tap(find.text('创建群聊'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, '群名 1–20 字'), '新群');
    await tester.tap(find.text('邀请'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('#2'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('邀请 (1)'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('创建'));
    await _pumpFrames(tester, 20);

    final Room room = state.rooms.firstWhere((Room r) => r.name == '新群');
    expect(biz.invited, <(int, int)>[(room.roomId, 2)]);
    expect(state.activeConversationKey, 'room:${room.roomId}');
    state.dispose();
  });

  testWidgets('窄屏建群表单展开且高度被键盘压缩时联系人不溢出', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(390, 500);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.add));
    await tester.pumpAndSettle();
    await tester.tap(find.text('创建群聊'));
    await tester.pumpAndSettle();
    expect(find.text('创建'), findsOneWidget);
    expect(tester.takeException(), isNull);
    state.dispose();
  });

  testWidgets('资料页由状态开关，内容只读状态', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();
    expect(find.text('发消息'), findsNothing);

    state.openProfile(2);
    await tester.pumpAndSettle();
    expect(find.text('小助手'), findsWidgets);
    expect(find.text('发消息'), findsOneWidget);

    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();
    expect(state.profileAccountId, isNull);
    expect(find.text('发消息'), findsNothing);
    state.dispose();
  });

  testWidgets('草稿按会话隔离：给 A 打的话不会跟着切到 B', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    state.selectConversation('dm:2');
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '给甲的草稿');
    await tester.pump();

    state.setFilter('room');
    await tester.pumpAndSettle();
    await tester.tap(find.text('月球基地'));
    await tester.pumpAndSettle();

    final TextField composer = tester.widget<TextField>(
      find.byType(TextField).last,
    );
    expect(composer.controller?.text, isEmpty);
    expect(state.messagesOf('room:7'), isEmpty);
    state.dispose();
  });

  test('历史往前翻：首屏无 before_seq，第二次用最早的 conv_seq，翻到空页收尾', () async {
    final _FakeBiz biz = _FakeBiz();
    for (int i = 1; i <= 60; i++) {
      biz.seedMessage('dm', '2', sender: 2, text: '第 $i 条');
    }
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    await state.loadHistory(dm);
    expect(biz.historyCalls.first, 'dm:2:null:null', reason: '首屏没有游标');
    expect(state.messagesOf(dm.key).length, 50);
    expect(state.isHistoryDone(dm.key), isFalse);

    await state.loadHistory(dm);
    expect(biz.historyCalls[1], 'dm:2:11:null', reason: '第二页从最早的 conv_seq 往前翻');
    expect(state.messagesOf(dm.key).length, 60);

    await state.loadHistory(dm);
    expect(state.isHistoryDone(dm.key), isTrue);
    final int calls = biz.historyCalls.length;
    await state.loadHistory(dm);
    expect(biz.historyCalls.length, calls, reason: '到底后不该再查');
  });

  test('通道断开只影响实时状态，历史仍走 REST', () async {
    final _FakeBiz biz = _FakeBiz();
    biz.seedMessage('dm', '2', sender: 2, text: '历史');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(state.realtimeUp, isTrue);

    dispatch.close();
    expect(state.realtimeUp, isFalse);

    final Conversation dm = state.conversations.first;
    await state.loadHistory(dm);
    expect(state.messagesOf(dm.key).single.text, '历史');
  });

  test('失败消息重试成功：同一个气泡变成已发送', () async {
    final _FakeBiz biz = _FakeBiz()..failNextSendCode = 'rate_limited';
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    await expectLater(
      state.sendMessage(dm, '重试我'),
      throwsA(isA<ApiException>()),
    );
    final ChatMessage bubble = state.messagesOf(dm.key).single;
    expect(bubble.state, MessageState.failed);

    await state.retryMessage(dm, bubble);
    expect(state.messagesOf(dm.key).single.state, MessageState.sent);
    expect(state.messagesOf(dm.key).single.serverIdText, isNotNull);
    expect(biz.sent, hasLength(2), reason: '重试只补发同一句，不新建气泡');
    expect(
      biz.sent[0].clientId,
      biz.sent[1].clientId,
      reason: '重试复用 client_message_id',
    );
  });

  test('发送回执回来前，自己的推送回声按 client_message_id 认领气泡', () async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    final Completer<void> gate = Completer<void>();
    biz.sendGate = gate;
    final Future<void> sending = state.sendMessage(dm, '回声');
    await Future<void>.delayed(Duration.zero);
    final ChatMessage bubble = state.messagesOf(dm.key).single;
    expect(bubble.state, MessageState.sending);
    expect(biz.lastSentMessageId, isNotNull);

    dispatch.emitMessage(
      _record(
        seq: 1,
        sender: 1,
        text: '回声',
        id: biz.lastSentMessageId,
        clientId: bubble.clientMessageId,
      ),
    );
    await _settle(state);
    expect(state.messagesOf(dm.key), hasLength(1), reason: '同一条消息不能一真一假两条');
    expect(state.messagesOf(dm.key).single.serverIdText, biz.lastSentMessageId);

    gate.complete();
    await sending;
    expect(state.messagesOf(dm.key), hasLength(1));
    expect(state.messagesOf(dm.key).single.state, MessageState.sent);
  });

  test('重登先从本机缓存恢复上次会话与最后一条消息', () async {
    final _FakeCache cache = _FakeCache();
    final AppState first = _stateOn(_FakeBiz(), cache: cache);
    await first.login(email: 'a@b.c', password: 'password1');
    await _settle(first);
    final Conversation dm = first.conversations.first;
    first.selectConversation(dm.key);
    await first.sendMessage(dm, '缓存这条');
    first.flushCache();
    first.dispose();

    final AppState second = _stateOn(_FakeBiz(), cache: cache);
    addTearDown(second.dispose);
    await second.login(email: 'a@b.c', password: 'password1');
    await _settle(second);

    expect(second.activeConversationKey, dm.key);
    expect(second.messagesOf(dm.key).single.text, '缓存这条');
    expect(second.lastMessage(dm.key)?.text, '缓存这条');
  });

  test('登录快照直接给未读与预览，不需要逐会话补拉', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '离线来的');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    expect(state.lastMessage('dm:2')?.text, '离线来的');
    expect(state.unreadFor('dm:2'), 1);
    expect(biz.historyCalls, isEmpty, reason: '快照只给状态，不替你补历史');
  });

  test('历史回填不改变未读', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '历史');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(state.unreadFor('dm:2'), 1);

    await state.loadHistory(state.conversations.first);
    expect(state.unreadFor('dm:2'), 1);
    expect(biz.readMarks, isEmpty);
  });

  test('删好友后非好友的历史私聊仍保留在会话列表', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '99', sender: 99, text: '旧消息');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    final Conversation orphan = state.conversations.firstWhere(
      (Conversation c) => c.key == 'dm:99',
    );
    expect(orphan.title, isNotEmpty);
    expect(state.lastMessage(orphan.key)?.text, '旧消息');
  });

  test('草稿按会话保存，发送后清掉', () async {
    final AppState state = _stateOn(_FakeBiz());
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    state.setDraft(dm.key, '没发完');
    expect(state.draftFor(dm.key), '没发完');

    await state.sendMessage(dm, '没发完');
    expect(state.draftFor(dm.key), isEmpty);
  });

  test('后台收到消息累计未读；打开会话渲染后上报已读并清零', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;
    expect(state.unreadFor(dm.key), 1);

    state.selectConversation(dm.key);
    await state.loadHistory(dm);
    expect(state.unreadFor(dm.key), 1, reason: '1 秒 debounce 前不写');
    expect(biz.readMarks, isEmpty);

    await Future<void>.delayed(const Duration(milliseconds: 1200));
    expect(state.unreadFor(dm.key), 0);
    expect(biz.readMarks.single, 1);
  });

  test('已读上报失败时角标保留，不假装读过', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗')
      ..markReadFails = true;
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;
    expect(state.unreadFor(dm.key), 1);

    state.selectConversation(dm.key);
    await state.loadHistory(dm);
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    expect(state.unreadFor(dm.key), 1, reason: '服务端没确认，角标不能清');
  });

  test('重登后打开会话：缓存尾部之后的离线消息会补齐并清角标', () async {
    final _FakeCache cache = _FakeCache();
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '离线前');
    final AppState first = _stateOn(biz, cache: cache);
    await first.login(email: 'a@b.c', password: 'password1');
    await _settle(first);
    final Conversation dm = first.conversations.first;
    first.selectConversation(dm.key);
    await first.loadHistory(dm, open: true);
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    expect(first.unreadFor(dm.key), 0);
    first.flushCache();
    first.dispose();
    // 让第二次启动时没有选中的会话，专门验“打开会话”这一条路径。
    cache.saved[1]!['active'] = null;

    // 关掉软件后对端又发了一条：本地缓存只到上一条。
    biz.seedMessage('dm', '2', sender: 2, text: '离线来的');
    final AppState second = _stateOn(biz, cache: cache);
    addTearDown(second.dispose);
    await second.login(email: 'a@b.c', password: 'password1');
    await _settle(second);
    final Conversation dm2 = second.conversations.first;
    expect(second.unreadFor(dm2.key), 1);
    expect(second.messagesOf(dm2.key).last.text, '离线前');

    second.selectConversation(dm2.key);
    await second.loadHistory(dm2, open: true);
    await Future<void>.delayed(const Duration(milliseconds: 1200));

    expect(
      second.messagesOf(dm2.key).map((ChatMessage m) => m.text),
      contains('离线来的'),
    );
    expect(second.unreadFor(dm2.key), 0);
    expect(biz.readMarks.last, 2);
  });

  test('本地已是最新时打开会话不再发 after_seq 补拉', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '已读');
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    state.selectConversation(dm.key);
    await state.loadHistory(dm, open: true);
    await Future<void>.delayed(const Duration(milliseconds: 1200));
    expect(state.unreadFor(dm.key), 0);
    final int catchUps = biz.historyCalls
        .where((String call) => !call.endsWith(':null'))
        .length;

    state.selectConversation(dm.key);
    await state.loadHistory(dm, open: true);
    await Future<void>.delayed(Duration.zero);
    expect(
      biz.historyCalls.where((String call) => !call.endsWith(':null')).length,
      catchUps,
      reason: '本地已到 latest_seq，不该再补',
    );
  });

  test('双方同时发同一句话：对端消息不会被认领成本地待发气泡', () async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    await state.sendMessage(dm, '666');
    expect(state.messagesOf(dm.key).single.serverIdText, isNotNull);

    dispatch.emitMessage(_record(seq: 2, sender: 2, text: '666'));
    await _settle(state);

    final List<ChatMessage> list = state.messagesOf(dm.key);
    expect(list, hasLength(2));
    expect(list.where((ChatMessage m) => m.mine), hasLength(1));
    expect(list.where((ChatMessage m) => !m.mine), hasLength(1));
  });

  test('序号跳档：不先应用增量，用快照与 after_seq 收敛', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '第 1 条');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(state.unreadFor('dm:2'), 1);

    // 服务端在两次事件之间又提交了两条，但只有最后一条的事件到了。
    biz.seedMessage('dm', '2', sender: 2, text: '第 2 条');
    biz.seedMessage('dm', '2', sender: 2, text: '第 3 条');
    dispatch.emitMessage(_record(seq: 3, sender: 2, text: '第 3 条'));
    await _settle(state);

    expect(state.unreadFor('dm:2'), 3);
    expect(state.lastMessage('dm:2')?.text, '第 3 条');
    expect(state.isSyncing, isFalse);
  });

  test('跳档消息先落 UI 也不算已补齐：重开会话用 after_seq 补回中间缺口', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '第 1 条')
      ..seedMessage('dm', '2', sender: 2, text: '第 2 条');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;
    state.windowFocused = false;
    state.selectConversation(dm.key);
    await state.loadHistory(dm, open: true);

    // The server commits two more but only the last event is delivered; the
    // gap message is upserted into the UI list right away.
    biz.seedMessage('dm', '2', sender: 2, text: '第 3 条');
    final String fourth = biz.seedMessage('dm', '2', sender: 2, text: '第 4 条');
    dispatch.emitMessage(_record(seq: 4, sender: 2, text: '第 4 条', id: fourth));
    await _settle(state);
    await state.loadHistory(dm, open: true);

    expect(state.messagesOf('dm:2').map((ChatMessage m) => m.text), <String>[
      '第 1 条',
      '第 2 条',
      '第 3 条',
      '第 4 条',
    ], reason: 'UI 里的跳档消息不能挡住缺失消息的补拉');
    expect(
      biz.historyCalls,
      contains('dm:2:null:2'),
      reason: '补拉要从连续段末尾出发，而不是 UI 最大序号',
    );
  });

  test('退群重进的永久可见性空洞：补拉只试一次，之后打开不再空转', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('room', '7', sender: 2, text: '离开前 1')
      ..seedMessage('room', '7', sender: 2, text: '离开前 2');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    state.windowFocused = false;
    state.selectConversation('room:7');
    await state.loadHistory(state.conversationOf('room:7')!, open: true);
    expect(state.messagesOf('room:7'), hasLength(2));

    await state.leaveRoom(7);
    biz.seedMessage('room', '7', sender: 2, text: '离开期间 1');
    biz.seedMessage('room', '7', sender: 2, text: '离开期间 2');
    // Rejoin effect on the server: the visibility floor jumps past the away
    // messages (resetRoomVisibility sets it to last_seq + 1) and membership
    // is restored.
    biz.visibleFrom['room:7'] = 5;
    biz.rooms.add(<String, Object?>{
      'room_id': 7,
      'name': '月球基地',
      'owner_account_id': 1,
      'joined_at': '2026-11-09T10:00:00Z',
    });
    await state.refreshRelations();

    final String fifth = biz.seedMessage('room', '7', sender: 2, text: '重进后 1');
    final String sixth = biz.seedMessage('room', '7', sender: 2, text: '重进后 2');
    dispatch.emitMessage(
      _record(
        type: 'room',
        ref: '7',
        seq: 5,
        sender: 2,
        text: '重进后 1',
        id: fifth,
      ),
    );
    await _settle(state);
    dispatch.emitMessage(
      _record(
        type: 'room',
        ref: '7',
        seq: 6,
        sender: 2,
        text: '重进后 2',
        id: sixth,
      ),
    );
    await _settle(state);

    final Conversation room = state.conversationOf('room:7')!;
    for (int i = 0; i < 3; i++) {
      await state.loadHistory(room, open: true);
    }
    expect(state.messagesOf('room:7').map((ChatMessage m) => m.text), <String>[
      '离开前 1',
      '离开前 2',
      '重进后 1',
      '重进后 2',
    ], reason: '离开期间的消息永久不可见，可见消息必须全部展示');
    expect(
      biz.historyCalls.where((String c) => c == 'room:7:null:2').length,
      1,
      reason: '永久空洞只配一次补拉尝试，重复打开不再空转',
    );
    expect(
      state.isHistoryDone('room:7'),
      isTrue,
      reason: '卡死的会话不能永远跳过 before_seq 翻页与到底标记',
    );
  });

  test('ConversationRead 整体替换状态；后退的版本被丢弃', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(state.unreadFor('dm:2'), 1);

    dispatch.emitRead(
      const ConversationState(
        conversationId: 'c-dm-2',
        readSeq: 1,
        latestSeq: 1,
        unreadCount: 0,
        conversationType: 'dm',
        conversationRef: '2',
      ),
    );
    expect(state.unreadFor('dm:2'), 0);

    // 版本后退不能把已读打回去。
    dispatch.emitRead(
      const ConversationState(
        conversationId: 'c-dm-2',
        readSeq: 0,
        latestSeq: 1,
        unreadCount: 1,
        conversationType: 'dm',
        conversationRef: '2',
      ),
    );
    expect(state.unreadFor('dm:2'), 0);
  });

  test('后退的 ConversationRead 触发的重同步一次收敛，不空转也不重连', () async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(state.unreadFor('dm:2'), 1);
    expect(dispatch.connects, 1);

    dispatch.emitRead(
      const ConversationState(
        conversationId: 'c-dm-2',
        readSeq: 0,
        latestSeq: 0,
        unreadCount: 0,
        conversationType: 'dm',
        conversationRef: '2',
      ),
    );

    // One reconcile snapshot is the contract; the stale event must be dropped
    // there instead of looping 1s retries until the connection restarts.
    await _settle(state);
    await Future<void>.delayed(const Duration(milliseconds: 250));
    expect(state.isSyncing, isFalse, reason: '陈旧已读不该让同步空转');
    expect(state.realtimeUp, isTrue);
    expect(dispatch.connects, 1, reason: '不该为陈旧事件重连');
    expect(state.unreadFor('dm:2'), 1, reason: '陈旧已读不能改未读');
  });

  test('打开输入框就发输入状态，1 秒内连续输入只发一帧，之后仍可重新发', () async {
    DateTime now = DateTime.utc(2026, 12, 6, 12);
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch, now: () => now);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    // 打开输入框时草稿为空也发一帧，对端先看到“正在输入”。
    state.noteTyping(dm, opened: true);
    expect(dispatch.typingPeers, <String>['2']);

    // 1 秒内继续输入只发一帧；服务端自己还有 1 秒节流。
    now = now.add(const Duration(milliseconds: 500));
    state.setDraft(dm.key, '你');
    state.noteTyping(dm);
    expect(dispatch.typingPeers, <String>['2']);

    now = now.add(const Duration(seconds: 1));
    state.setDraft(dm.key, '你好');
    state.noteTyping(dm);
    expect(dispatch.typingPeers, <String>['2', '2']);

    // 不再依赖“已读后 2 秒”窗口：停很久后重新输入照常发。
    now = now.add(const Duration(seconds: 30));
    state.setDraft(dm.key, '你好呀');
    state.noteTyping(dm);
    expect(dispatch.typingPeers, <String>['2', '2', '2']);
  });

  test('窗口失焦收到当前私聊消息时不静默已读，切回前台后照常上报并发送输入状态', () async {
    DateTime now = DateTime.utc(2026, 12, 6, 12);
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '先来一句');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch, now: () => now);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    state.selectConversation(dm.key);
    await state.loadHistory(dm);
    await Future<void>.delayed(const Duration(milliseconds: 350));
    expect(state.unreadFor(dm.key), 0);
    expect(biz.readMarks, <int>[1]);

    // 切到别的窗口后收到新消息：不能在后台静默上报已读。
    state.setWindowFocused(false);
    biz.seedMessage('dm', '2', sender: 2, text: '在吗');
    dispatch.emitMessage(_record(seq: 2, sender: 2, text: '在吗', sentAt: now));
    await Future<void>.delayed(const Duration(milliseconds: 350));
    now = now.add(const Duration(seconds: 5));
    expect(biz.readMarks, <int>[1], reason: '失焦时不应上报已读');
    expect(state.unreadFor(dm.key), 1);

    // 切回前台后上报已读；输入状态早已不依赖已读返回。
    state.setWindowFocused(true);
    await Future<void>.delayed(const Duration(milliseconds: 350));
    expect(biz.readMarks, <int>[1, 2]);
    expect(state.unreadFor(dm.key), 0);

    now = now.add(const Duration(seconds: 1));
    state.setDraft(dm.key, '在');
    state.noteTyping(dm);
    expect(dispatch.typingPeers, <String>['2']);
  });

  test('已读上报还在途时，输入状态照常立即发出', () async {
    DateTime now = DateTime.utc(2026, 12, 6, 12);
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '第一句');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch, now: () => now);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    final Conversation dm = state.conversations.first;

    state.selectConversation(dm.key);
    await state.loadHistory(dm);
    await Future<void>.delayed(const Duration(milliseconds: 350));
    expect(state.unreadFor(dm.key), 0);

    now = now.add(const Duration(seconds: 5));
    state.setWindowFocused(false);
    biz.seedMessage('dm', '2', sender: 2, text: '第二句');
    dispatch.emitMessage(_record(seq: 2, sender: 2, text: '第二句', sentAt: now));
    expect(state.unreadFor(dm.key), 1);

    final Completer<void> readGate = Completer<void>();
    biz.markReadGate = readGate;
    state.setWindowFocused(true);

    // 刚切回前台、已读还在 200ms 去抖期：输入状态不再等已读，立刻发。
    state.setDraft(dm.key, '回');
    state.noteTyping(dm);
    expect(dispatch.typingPeers, <String>['2']);

    // 让在途的已读请求返回，收尾。
    await Future<void>.delayed(const Duration(milliseconds: 260));
    readGate.complete();
    biz.markReadGate = null;
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(state.unreadFor(dm.key), 0);
  });

  test('输入状态按 TTL 过期，消息到达后立即清除，迟到的旧事件被忽略', () async {
    final DateTime base = DateTime.utc(2026, 12, 6, 12);
    DateTime now = base;
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '在吗');
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch, now: () => now);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:2'), isTrue);

    // 服务端给 5 秒，显示端仍最多 2 秒。
    now = base.add(const Duration(seconds: 1));
    expect(state.isTyping('dm:2'), isTrue);
    now = base.add(const Duration(seconds: 3));
    expect(state.isTyping('dm:2'), isFalse, reason: '超过 2 秒不再显示');

    now = base;
    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:2'), isTrue);

    dispatch.emitMessage(
      _record(
        seq: 2,
        sender: 2,
        text: '新消息',
        sentAt: base.add(const Duration(seconds: 1)),
      ),
    );
    expect(state.isTyping('dm:2'), isFalse, reason: '消息到达立即清除');

    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:2'), isFalse, reason: '消息之后迟到的旧输入事件');
  });

  test('输入状态只接受当前未拉黑好友，陌生人与被拉黑账号被忽略', () async {
    final DateTime base = DateTime.utc(2026, 12, 6, 12);
    DateTime now = base;
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch, now: () => now);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:2'), isTrue);
    now = base.add(const Duration(milliseconds: 1500));
    expect(state.isTyping('dm:2'), isTrue);
    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: now, expiresInMs: 5000),
    );
    now = base.add(const Duration(milliseconds: 2600));
    expect(state.isTyping('dm:2'), isTrue, reason: '好友的新帧要延长显示');
    now = base.add(const Duration(seconds: 4));
    expect(state.isTyping('dm:2'), isFalse);

    now = base;
    dispatch.emitTyping(
      TypingEvent(senderId: 3, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:3'), isFalse, reason: '非好友的输入状态要丢弃');

    await state.toggleBlock(2);
    expect(state.isBlocked(2), isTrue);
    dispatch.emitTyping(
      TypingEvent(senderId: 2, sentAt: base, expiresInMs: 5000),
    );
    expect(state.isTyping('dm:2'), isFalse, reason: '拉黑后好友的输入状态也要丢弃');
  });

  test('断线后换凭据重连并重新 SYNC', () async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(dispatch.connects, 1);

    dispatch.close();
    expect(state.realtimeUp, isFalse);
    await Future<void>.delayed(const Duration(milliseconds: 2300));
    await _settle(state);

    expect(dispatch.connects, 2, reason: '重连要重新走 READY');
    expect(dispatch.token, 'dispatch-jwt-1', reason: '重连前重新取凭据');
    expect(state.realtimeUp, isTrue);
  });

  test('切进 agent 后还能切回真人：账号列表用归属者 token 查', () async {
    final AppState state = _stateOn(_FakeBiz());
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    await state.switchAccount(2);
    expect(state.loginToken, 'login-jwt-2');
    await _settle(state);
    expect(state.accounts.length, 2, reason: 'agent 视角的 mine 只回它自己，切号列表会丢真人');

    await state.switchAccount(1);
    expect(state.account?.accountId, 1);
    expect(state.loginToken, 'login-jwt-1');
  });

  test('切账号会带着新账号重连通道，并清掉上一个账号的消息', () async {
    final _FakeBiz biz = _FakeBiz();
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);
    expect(dispatch.token, 'dispatch-jwt-1');

    final Conversation dm = state.conversations.first;
    await state.sendMessage(dm, '甲的消息');
    expect(state.messagesOf(dm.key).length, 1);

    await state.switchAccount(2);
    await _settle(state);

    expect(dispatch.token, 'dispatch-jwt-2', reason: '要用新账号的凭据重连');
    expect(state.messagesOf(dm.key), isEmpty, reason: '上一个账号的缓存不能留');
  });

  test('登录后记住本机凭据，刷新用同一份凭据直接恢复会话', () async {
    final _MemorySessionStore session = _MemorySessionStore();
    final AppState first = _stateOn(_FakeBiz(), session: session);
    await first.login(email: 'a@b.c', password: 'password1');
    expect(session.session?.token, 'login-jwt');
    expect(session.session?.accountId, 1);
    first.dispose();

    final AppState restored = _stateOn(_FakeBiz(), session: session);
    addTearDown(restored.dispose);
    await restored.restore();
    await _settle(restored);

    expect(restored.isReady, isTrue);
    expect(restored.account?.accountId, 1);
  });

  test('取消记住我后，切号不会把本机会话写回', () async {
    final _MemorySessionStore session = _MemorySessionStore();
    final AppState state = _stateOn(_FakeBiz(), session: session);
    addTearDown(state.dispose);

    await state.login(email: 'a@b.c', password: 'password1', remember: false);
    expect(session.session, isNull);

    await state.switchAccount(2);
    expect(session.session, isNull);
  });

  test('切号清掉上一个账号的草稿', () async {
    final AppState state = _stateOn(_FakeBiz());
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    state.setDraft('dm:2', '别带过去');

    await state.switchAccount(2);
    expect(state.draftFor('dm:2'), isEmpty);
  });

  test('群被移除后轮询清掉选中项，窄屏不会停在空会话上', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    state.selectConversation('room:7');
    expect(state.activeConversationKey, 'room:7');

    biz.rooms.removeWhere((Map<String, Object?> r) => r['room_id'] == 7);
    await state.refreshRelations();
    expect(state.activeConversationKey, isNull);
  });

  for (final bool tick in <bool>[false, true]) {
    testWidgets('记住我默认不勾选；${tick ? '勾选后重启仍记得' : '不勾选重启后要重新输密码'}', (
      WidgetTester tester,
    ) async {
      final _MemorySessionStore session = _MemorySessionStore();
      final AppState state = _stateOn(_FakeBiz(), session: session);
      await tester.pumpWidget(MondChatApp(state: state));
      await tester.pumpAndSettle();
      expect(tester.widget<Checkbox>(find.byType(Checkbox)).value, isFalse);

      if (tick) {
        await tester.tap(find.byType(Checkbox));
        await tester.pump();
        expect(tester.widget<Checkbox>(find.byType(Checkbox)).value, isTrue);
      }
      await tester.enterText(find.byType(TextField).at(0), 'a@b.c');
      await tester.enterText(find.byType(TextField).at(1), 'password1');
      await tester.tap(find.text('登录'));
      await tester.pumpAndSettle();
      expect(state.isReady, isTrue);
      expect(session.session != null, tick);
      await tester.pumpWidget(const SizedBox());
      state.dispose();

      final AppState restarted = _stateOn(_FakeBiz(), session: session);
      await tester.pumpWidget(MondChatApp(state: restarted));
      await tester.pumpAndSettle();
      expect(find.byType(Checkbox), tick ? findsNothing : findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      restarted.dispose();
    });
  }

  testWidgets('刷新后登录页显示记住的账号，点登录恢复会话', (WidgetTester tester) async {
    final _MemorySessionStore session = _MemorySessionStore()
      ..session = const StoredSession(
        token: 'login-jwt',
        accountId: 1,
        displayName: '阿星',
      );
    final AppState state = _stateOn(_FakeBiz(), session: session);
    addTearDown(state.dispose);

    await tester.pumpWidget(MondChatApp(state: state));
    await tester.pumpAndSettle();
    expect(find.text('阿星'), findsOneWidget);
    expect(find.byType(HomeShell), findsNothing);

    await tester.tap(find.text('登录'));
    for (int i = 0; i < 20 && !state.isReady; i++) {
      await tester.pump(const Duration(milliseconds: 20));
    }
    expect(state.isReady, isTrue);
    expect(find.byType(HomeShell), findsNothing);
    expect(find.text('MondChat'), findsOneWidget);

    await tester.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
    expect(session.session?.token, isNotNull, reason: '以前记住的登录要继续保留');
    state.dispose();
  });

  test('本机记住的令牌失效：清掉副本并回登录页', () async {
    final _MemorySessionStore session = _MemorySessionStore()
      ..session = const StoredSession(token: 'stale', accountId: 1);
    final AppState state = _stateOn(
      _FakeBiz()..unauthorized = true,
      session: session,
    );
    addTearDown(state.dispose);

    await state.restore();

    expect(state.isReady, isFalse);
    expect(session.session, isNull);
  });

  test('关系列表靠轮询更新：别人发来的申请与别的群会出现', () async {
    final _FakeBiz biz = _FakeBiz();
    final AppState state = _stateOn(biz);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    int notified = 0;
    state.addListener(() => notified++);
    await state.refreshRelations();
    expect(notified, 0);

    biz.pending.add(<String, Object?>{
      'peer_account_id': 3,
      'display_name': '阿星',
      'status': 'pending',
      'incoming': true,
      'requested_at': '2026-11-10T09:00:00Z',
    });
    biz.rooms.add(<String, Object?>{
      'room_id': 9,
      'name': '别人的群',
      'owner_account_id': 4,
      'joined_at': '2026-11-10T10:00:00Z',
    });
    await state.refreshRelations();

    expect(notified, 1);
    expect(state.pending.single.peerAccountId, 3);
    expect(
      state.conversations.map((Conversation c) => c.key),
      contains('room:9'),
    );
  });

  test('问候语按时间分五档', () {
    expect(greetingKeyFor(DateTime(2026, 11, 24, 5)), '晚上好');
    expect(greetingKeyFor(DateTime(2026, 11, 24, 7)), '早上好');
    expect(greetingKeyFor(DateTime(2026, 11, 24, 10)), '上午好');
    expect(greetingKeyFor(DateTime(2026, 11, 24, 13)), '中午好');
    expect(greetingKeyFor(DateTime(2026, 11, 24, 17)), '下午好');
    expect(greetingKeyFor(DateTime(2026, 11, 24, 20)), '晚上好');
  });

  test('群消息 @ 我：会话标「有人@我」，打开后清掉', () async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    addTearDown(state.dispose);
    await state.login(email: 'a@b.c', password: 'password1');
    await _settle(state);

    dispatch.emitMessage(
      _record(type: 'room', ref: '7', seq: 1, sender: 2, text: '@阿月 早'),
    );
    await _settle(state);
    expect(state.isMentioned('room:7'), isTrue);

    state.selectConversation('room:7');
    expect(state.isMentioned('room:7'), isFalse);
  });

  testWidgets('群消息 @ 我后列表立刻出现「有人@我」', (WidgetTester tester) async {
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(_FakeBiz(), dispatch: dispatch);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await tester.pump();
    state.setFilter('room');
    await tester.pump();
    expect(find.text('月球基地'), findsOneWidget);

    dispatch.emitMessage(
      _record(type: 'room', ref: '7', seq: 1, sender: 2, text: '@阿月 早'),
    );
    await tester.pump();
    expect(
      find.byWidgetPredicate(
        (Widget w) => w is RichText && w.text.toPlainText().contains('有人@我'),
      ),
      findsOneWidget,
    );
    state.dispose();
  });

  testWidgets('消息页只有私聊/群聊两个页签', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    expect(find.text('全部'), findsNothing);
    expect(find.text('私聊'), findsWidgets);
    expect(find.text('群聊'), findsWidgets);
    state.dispose();
  });

  testWidgets('联系人查找只找好友：非好友显示未搜索到此好友', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();
    state.showView('contacts');
    await tester.pumpAndSettle();

    await tester.tap(find.byIcon(Icons.add));
    await tester.pumpAndSettle();
    expect(find.text('添加好友'), findsOneWidget, reason: '「+」菜单要有添加好友');
    await tester.tapAt(const Offset(300, 400));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField).first, '3');
    await tester.tap(find.text('查找'));
    await tester.pumpAndSettle();
    expect(find.text('未搜索到此好友'), findsOneWidget);
    state.dispose();
  });

  testWidgets('会话行右键：置顶排最前，删除只本机隐藏，来新消息自动回来', (WidgetTester tester) async {
    final _FakeBiz biz = _FakeBiz();
    biz.friends.add(<String, Object?>{
      'peer_account_id': 3,
      'display_name': '阿星',
      'status': 'accepted',
      'incoming': false,
      'requested_at': '2026-11-09T09:00:00Z',
    });
    final _FakeDispatch dispatch = _FakeDispatch();
    final AppState state = _stateOn(biz, dispatch: dispatch);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await _pumpFrames(tester, 20);

    // dm:2 有消息、dm:3 没有：默认有消息的在前。
    dispatch.emitMessage(_record(seq: 1, sender: 2, text: '早'));
    await _pumpFrames(tester, 10);
    expect(
      tester.getTopLeft(find.text('小助手')).dy <
          tester.getTopLeft(find.text('阿星')).dy,
      isTrue,
    );

    // 右键 dm:3 → 置顶：没有消息也排到最前。
    await tester.tapAt(
      tester.getCenter(find.text('阿星')),
      buttons: kSecondaryMouseButton,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('置顶'), findsOneWidget);
    await tester.tap(find.text('置顶'));
    await _pumpFrames(tester, 10);
    expect(state.isPinned('dm:3'), isTrue);
    expect(
      tester.getTopLeft(find.text('阿星')).dy <
          tester.getTopLeft(find.text('小助手')).dy,
      isTrue,
    );

    // 再右键 → 取消置顶。
    await tester.tapAt(
      tester.getCenter(find.text('阿星')),
      buttons: kSecondaryMouseButton,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('取消置顶'), findsOneWidget);
    await tester.tap(find.text('取消置顶'));
    await _pumpFrames(tester, 10);
    expect(state.isPinned('dm:3'), isFalse);

    // 删除：行消失，但对方再发消息会回来并照常计未读。
    await tester.tapAt(
      tester.getCenter(find.text('阿星')),
      buttons: kSecondaryMouseButton,
    );
    await _pumpFrames(tester, 10);
    await tester.tap(find.text('删除'));
    await _pumpFrames(tester, 10);
    expect(find.text('阿星'), findsNothing);
    expect(
      state.conversations.any((Conversation c) => c.key == 'dm:3'),
      isFalse,
    );

    dispatch.emitMessage(
      _record(type: 'dm', ref: '3', seq: 1, sender: 3, text: '来了'),
    );
    await _pumpFrames(tester, 10);
    expect(find.text('阿星'), findsOneWidget);
    expect(state.unreadFor('dm:3'), 1);
    state.dispose();
  });

  test('置顶与删除写进本机缓存，重登录还在', () async {
    final _FakeCache cache = _FakeCache();
    final AppState first = _stateOn(_FakeBiz(), cache: cache);
    await first.login(email: 'a@b.c', password: 'password1');
    await _settle(first);
    first.togglePin('dm:2');
    first.hideConversation('room:7');
    first.flushCache();
    first.dispose();

    final AppState second = _stateOn(_FakeBiz(), cache: cache);
    await second.login(email: 'a@b.c', password: 'password1');
    await _settle(second);
    expect(second.isPinned('dm:2'), isTrue);
    expect(
      second.conversations.any((Conversation c) => c.key == 'room:7'),
      isFalse,
    );
    second.dispose();
  });

  testWidgets('再点一次「消息」页签：收起当前会话，回到问候页', (WidgetTester tester) async {
    final String greeting = '${greetingKeyFor(DateTime.now())}，阿月';
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();
    state.selectConversation('dm:2');
    await tester.pumpAndSettle();
    expect(state.activeConversationKey, 'dm:2');
    expect(find.text(greeting), findsNothing, reason: '打开会话后不该是问候页');

    // 同一页签再点一次：会话退出，中间回到「问候，用户名」。
    await tester.tap(find.byTooltip('消息'));
    await tester.pumpAndSettle();
    expect(state.activeConversationKey, isNull);
    expect(state.view, 'messages');
    expect(find.text(greeting), findsOneWidget);
    state.dispose();
  });

  testWidgets('联系人未选人时显示与消息页相同的问候', (WidgetTester tester) async {
    final String greeting = '${greetingKeyFor(DateTime.now())}，阿月';
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();

    expect(find.text(greeting), findsOneWidget);
    state.dispose();
  });

  testWidgets('联系人再点同一个好友：收起右侧资料，回到问候', (WidgetTester tester) async {
    final String greeting = '${greetingKeyFor(DateTime.now())}，阿月';
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    await tester.tap(find.byTooltip('联系人'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('小助手').first);
    await tester.pumpAndSettle();
    expect(state.selectedContactId, 2);
    expect(find.text(greeting), findsNothing);

    await tester.tap(find.text('小助手').first);
    await tester.pumpAndSettle();
    expect(state.selectedContactId, isNull);
    expect(find.text(greeting), findsOneWidget);
    state.dispose();
  });

  testWidgets('再点一次当前会话行：收起会话，回到问候页', (WidgetTester tester) async {
    final String greeting = '${greetingKeyFor(DateTime.now())}，阿月';
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();
    state.selectConversation('dm:2');
    await tester.pumpAndSettle();
    expect(find.text(greeting), findsNothing);

    // 会话行标题在列表和标题栏各有一份，点列表里的那一份。
    await tester.tap(find.text('小助手').first);
    await tester.pumpAndSettle();
    expect(state.activeConversationKey, isNull);
    expect(state.view, 'messages');
    expect(find.text(greeting), findsOneWidget);

    // 再点一次又打开，不是单向的开关。
    await tester.tap(find.text('小助手').first);
    await tester.pumpAndSettle();
    expect(state.activeConversationKey, 'dm:2');
    state.dispose();
  });

  testWidgets('右键气泡「全选」只选这条消息，复制后选中还在', (WidgetTester tester) async {
    final _FakeBiz biz = _FakeBiz()
      ..seedMessage('dm', '2', sender: 2, text: '第一条')
      ..seedMessage('dm', '2', sender: 2, text: '第二条')
      ..seedMessage('dm', '2', sender: 2, text: '第三条');
    final AppState state = _stateOn(biz);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.pumpWidget(_shell(state));
    await _pumpFrames(tester);
    state.selectConversation('dm:2');
    await _pumpFrames(tester, 20);
    expect(find.text('第二条'), findsOneWidget);

    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (MethodCall call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map<Object?, Object?>)['text'] as String?;
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );

    final Offset second = tester.getCenter(find.text('第二条'));
    final Offset first = tester.getCenter(find.text('第一条'));

    // 没选中正文：气泡菜单还是四项。
    await tester.tapAt(
      second,
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('全选'), findsOneWidget, reason: '右键气泡应弹出菜单');
    expect(find.text('复制'), findsOneWidget);
    expect(find.text('转发'), findsOneWidget);
    expect(find.text('回复'), findsOneWidget);
    await tester.tap(find.text('全选'));
    await _pumpFrames(tester, 10);

    // 选中后右键同一条气泡：只剩一个「复制」，系统工具条不再叠一层。
    await tester.tapAt(
      second,
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('复制'), findsOneWidget, reason: '系统工具条不能和自己菜单重复');
    expect(find.text('全选'), findsNothing);
    expect(find.text('转发'), findsNothing);
    expect(find.text('回复'), findsNothing);

    // 「全选」只选这条气泡，不是整场会话。
    await tester.tap(find.text('复制'));
    await _pumpFrames(tester, 6);
    expect(copied, '第二条');
    expect(copied, isNot(contains('第一条')));
    expect(copied, isNot(contains('第三条')));
    expect(copied, isNot(contains('小助手')), reason: '发送者名字不是气泡正文');

    // 复制完选中还在：再右键同一条气泡仍只有「复制」。
    await tester.tapAt(
      second,
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('复制'), findsOneWidget);
    expect(find.text('全选'), findsNothing);
    await tester.tapAt(const Offset(400, 300)); // 点菜单遮罩收起
    await _pumpFrames(tester, 6);

    // 选中属于这一条：右键另一条气泡给的是那条消息的普通菜单。
    await tester.tapAt(
      first,
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('全选'), findsOneWidget);
    expect(find.text('复制'), findsOneWidget);
    expect(find.text('转发'), findsOneWidget);
    expect(find.text('回复'), findsOneWidget);
    await tester.tapAt(const Offset(400, 300));
    await _pumpFrames(tester, 6);

    // 点一下气泡清掉选中：空白处右键什么都不弹。
    await tester.tapAt(second);
    await _pumpFrames(tester, 6);
    final Rect listRect = tester.getRect(find.byType(ListView).last);
    final Offset blank = Offset(listRect.left + 4, listRect.center.dy);
    await tester.tapAt(
      blank,
      buttons: kSecondaryMouseButton,
      kind: PointerDeviceKind.mouse,
    );
    await _pumpFrames(tester, 10);
    expect(find.text('全选'), findsNothing);
    expect(find.text('复制'), findsNothing);
    state.dispose();
  });

  testWidgets('Enter 发送，Shift+Enter 只换行', (WidgetTester tester) async {
    final AppState state = await _loggedIn();
    await tester.pumpWidget(_shell(state));
    await tester.pumpAndSettle();

    state.selectConversation('dm:2');
    await tester.pumpAndSettle();

    final Finder composer = find.byType(TextField).last;
    await tester.enterText(composer, '晚安');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();

    expect(state.messagesOf('dm:2').single.text, '晚安');
    expect(tester.widget<TextField>(composer).controller?.text, isEmpty);

    await tester.enterText(composer, '第二行');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pumpAndSettle();

    expect(state.messagesOf('dm:2').length, 1, reason: 'Shift+Enter 是换行，不能发出去');
    state.dispose();
  });

  testWidgets('私聊标题显示好友在线呼吸灯与离线灰灯，复用好友列表刷新，非好友不显示', (
    WidgetTester tester,
  ) async {
    final _FakeBiz biz = _FakeBiz()..onlinePeers.add(2);
    final AppState state = _stateOn(biz);
    await state.login(email: 'a@b.c', password: 'password1');
    await tester.binding.setSurfaceSize(const Size(1280, 800));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    await tester.pumpWidget(_shell(state));
    await _pumpFrames(tester);

    // 打开好友私聊：立即刷新并显示「在线」
    final int beforeOpen = biz.acceptedFriendListCalls;
    state.selectConversation('dm:2');
    await _pumpFrames(tester);
    expect(biz.acceptedFriendListCalls, greaterThan(beforeOpen));
    expect(state.peerOnlineOf(2), isTrue);
    expect(find.text('在线'), findsOneWidget);

    // 对方断开后，15s 轮询 refreshRelations 立即变「离线」
    biz.onlinePeers.remove(2);
    await state.refreshRelations();
    await _pumpFrames(tester);
    expect(state.peerOnlineOf(2), isFalse);
    expect(find.text('离线'), findsOneWidget);

    // 对方重新上线后，切回前台立即刷新恢复「在线」
    state.setWindowFocused(false);
    biz.onlinePeers.add(2);
    final int beforeFocus = biz.acceptedFriendListCalls;
    state.setWindowFocused(true);
    await _pumpFrames(tester);
    expect(biz.acceptedFriendListCalls, greaterThan(beforeFocus));
    expect(state.peerOnlineOf(2), isTrue);
    expect(find.text('在线'), findsOneWidget);

    // 删好友后保留历史会话，但不再显示在线/离线状态也不触发刷新
    biz.seedMessage('dm', '2', sender: 2, text: '留痕');
    await state.deleteFriend(2);
    final int afterDelete = biz.acceptedFriendListCalls;
    state.selectConversation('dm:2');
    await _pumpFrames(tester);
    expect(biz.acceptedFriendListCalls, afterDelete);
    expect(state.peerOnlineOf(2), isNull);
    expect(find.text('在线'), findsNothing);
    expect(find.text('离线'), findsNothing);
    state.dispose();
  });
}

/// 不用 pumpAndSettle：消息区在内容不足一屏时会持续触发翻页，settle 永远等不到。
Future<void> _pumpFrames(WidgetTester tester, [int frames = 8]) async {
  for (int i = 0; i < frames; i++) {
    await tester.pump(const Duration(milliseconds: 30));
  }
}

/// 登录后的状态，供 widget 测试用。
Future<AppState> _loggedIn() async {
  final AppState state = _stateOn(_FakeBiz());
  await state.login(email: 'a@b.c', password: 'password1');
  return state;
}

Widget _shell(AppState state) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: HomeShell(
    state: state,
    onToggleTheme: (Brightness _) {},
    brightness: Brightness.light,
    textScale: 1.0,
    themeMode: ThemeMode.system,
    onThemeModeChanged: (ThemeMode _) {},
    onLanguageChanged: (String _) {},
    onTextScaleChanged: (double _) {},
  ),
);

/// 假的会话存储：只在本测试进程里记住一份。
class _MemorySessionStore implements SessionStore {
  StoredSession? session;

  @override
  StoredSession? load() => session;

  @override
  void save(StoredSession value) => session = value;

  @override
  void clear() => session = null;
}
