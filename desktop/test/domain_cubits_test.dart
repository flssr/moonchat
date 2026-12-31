import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:bloc_test/bloc_test.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/state/contacts_cubit.dart';
import 'package:mondchat/state/navigation_cubit.dart';
import 'package:mondchat/state/profile_cubit.dart';
import 'package:mondchat/state/rooms_cubit.dart';
import 'package:mondchat/state/timer_registry.dart';

class _MemorySettingsStore implements SettingsStore {
  MoonSettings _settings = MoonSettings.defaults;
  Map<int, String> avatars = <int, String>{};
  String? _lastEmail;
  int avatarSaves = 0;

  @override
  MoonSettings load() => _settings;

  @override
  void save(MoonSettings settings) => _settings = settings;

  @override
  Map<int, String> loadAvatars() => avatars;

  @override
  void saveAvatars(Map<int, String> next) {
    avatarSaves++;
    avatars = Map<int, String>.of(next);
  }

  @override
  String? loadLastEmail() => _lastEmail;

  @override
  void saveLastEmail(String email) => _lastEmail = email;
}

class _StubDispatch implements DispatchChannel {
  DispatchHandlers? handlers;

  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {
    this.handlers = handlers;
  }

  @override
  void sendTyping(String peerAccountId) {}

  @override
  Future<void> disconnect() async {}
}

class _FakeTimer implements Timer {
  _FakeTimer(this.duration, this.callback, {required this.periodic});

  final Duration duration;
  final void Function() callback;
  final bool periodic;
  bool cancelled = false;
  int _ticks = 0;

  @override
  bool get isActive => !cancelled;

  @override
  int get tick => _ticks;

  void fire() {
    if (cancelled) {
      return;
    }
    _ticks++;
    if (!periodic) {
      cancelled = true;
    }
    callback();
  }

  @override
  void cancel() => cancelled = true;
}

class _FakeClock {
  final List<_FakeTimer> timers = <_FakeTimer>[];

  Timer create(Duration duration, void Function() cb, {bool periodic = false}) {
    final _FakeTimer timer = _FakeTimer(duration, cb, periodic: periodic);
    timers.add(timer);
    return timer;
  }

  _FakeTimer get last => timers.last;
}

http.Response _json(Object? body, {int status = 200}) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

ApiClient _api(Future<http.Response> Function(http.Request req) handler) =>
    ApiClient(baseUrl: 'http://mock.local', client: MockClient(handler));

const Account _account1 = Account(
  accountId: 1,
  type: 'human',
  displayName: 'Moon',
);
const Account _account2 = Account(
  accountId: 2,
  type: 'human',
  displayName: 'Star',
);
const String _builtin1 = 'avatars/builtin/human-1.webp';
const String _builtin2 = 'avatars/builtin/human-2.webp';
final String _uploadedKey =
    'avatars/1/${List<String>.filled(64, 'a').join()}.webp';

void main() {
  group('NavigationCubit', () {
    blocTest<NavigationCubit, NavigationState>(
      'preserves active conversation across view switches, selection, pin/hide, and profile drawer',
      build: NavigationCubit.new,
      act: (NavigationCubit cubit) {
        cubit
          ..selectConversation('dm:2')
          ..showView('messages')
          ..selectConversation('dm:3')
          ..showView('contacts')
          ..setContactsTab('pending')
          ..setSelectedContact(9)
          ..setFilter('room')
          ..openProfile(5)
          ..closeProfile()
          ..togglePin('dm:3')
          ..selectConversation('dm:3')
          ..hideConversation('dm:3', latestSeq: 4);
      },
      expect: () => <Object>[
        const NavigationState(view: 'messages', activeConversationKey: 'dm:2'),
        const NavigationState(view: 'messages', activeConversationKey: 'dm:3'),
        const NavigationState(view: 'contacts', activeConversationKey: 'dm:3'),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
        ),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
        ),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
        ),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
          profileAccountId: 5,
        ),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
        ),
        const NavigationState(
          view: 'contacts',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
          pinned: <String>{'dm:3'},
        ),
        const NavigationState(
          view: 'messages',
          activeConversationKey: 'dm:3',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
          pinned: <String>{'dm:3'},
        ),
        const NavigationState(
          view: 'messages',
          contactsTab: 'pending',
          selectedContactId: 9,
          filter: 'room',
          pinned: <String>{'dm:3'},
          hidden: <String, int>{'dm:3': 4},
        ),
      ],
      verify: (NavigationCubit cubit) {
        expect(cubit.isPinned('dm:3'), isTrue);
        expect(cubit.isHidden('dm:3', 4), isTrue);
        expect(cubit.isHidden('dm:3', 5), isFalse);
      },
    );

    test('reset keeps preferences unless cleared and notifies loudly once', () {
      int loud = 0;
      final NavigationCubit cubit = NavigationCubit(onLoudState: () => loud++);
      addTearDown(cubit.close);

      cubit
        ..restorePinnedAndHidden(
          pinned: const <String>['dm:1'],
          hidden: const <String, int>{'dm:2': 3},
        )
        ..setView('contacts')
        ..setView('contacts');
      expect(loud, 1);

      cubit.reset();
      expect(cubit.state.view, 'messages');
      expect(cubit.isPinned('dm:1'), isTrue);
      expect(cubit.isHidden('dm:2', 3), isTrue);

      cubit.reset(clearPreferences: true);
      expect(cubit.isPinned('dm:1'), isFalse);
      expect(cubit.isHidden('dm:2', 3), isFalse);
      expect(loud, 1);
    });

    test(
      'AppState selectConversation clears mention before single notify',
      () async {
        final _StubDispatch dispatch = _StubDispatch();
        final AppState state = AppState(
          api: _api((http.Request req) async {
            switch (req.url.path) {
              case '/api/auth/login':
                return _json(<String, Object?>{
                  'token': 'jwt-1',
                  'expires_at': '2030-01-01T00:00:00Z',
                  'account': <String, Object?>{
                    'account_id': 1,
                    'type': 'human',
                    'display_name': 'Moon',
                  },
                });
              case '/api/sessions':
                return _json(<String, Object?>{
                  'account_id': 1,
                  'type': 'human',
                  'display_name': 'Moon',
                  'expires_at': '2030-01-01T00:00:00Z',
                  'dispatch': <String, Object?>{
                    'gateway_url': 'ws://mock.local/im',
                    'credential': 'cred-1',
                  },
                });
              case '/api/accounts/mine':
              case '/api/friendships':
              case '/api/blocklist':
              case '/api/conversations/messages':
                return _json(<String, Object?>{'items': <Object?>[]});
              case '/api/conversations/unread-snapshot':
                return _json(<String, Object?>{
                  'conversations': <Object?>[
                    <String, Object?>{
                      'conversation_id': 'c-7',
                      'read_seq': 0,
                      'latest_seq': 0,
                      'unread_count': 0,
                      'conversation_type': 'room',
                      'conversation_ref': '7',
                    },
                  ],
                });
              case '/api/rooms':
                return _json(<String, Object?>{
                  'items': <Object?>[
                    <String, Object?>{
                      'room_id': 7,
                      'name': 'Lab',
                      'owner_account_id': 2,
                      'joined_at': '2026-12-09T00:00:00Z',
                    },
                  ],
                });
              case '/api/rooms/7/member-count':
                return _json(<String, Object?>{'member_count': 2});
              default:
                return http.Response('{}', 404);
            }
          }),
          dispatch: dispatch,
        );
        addTearDown(state.dispose);

        await state.login(email: 'moon@example.com', password: 'Password1');
        dispatch.handlers!.onReady(10000);
        for (int i = 0; i < 10 && state.isSyncing; i++) {
          await Future<void>.delayed(Duration.zero);
        }
        dispatch.handlers!.onMessage(
          const MessageRecord(
            messageId: 'm-1',
            conversationId: 'c-7',
            convSeq: 1,
            senderId: 2,
            text: '@Moon hi',
            sentAt: null,
            conversationType: 'room',
            conversationRef: '7',
            unreadDelta: 1,
          ),
        );
        expect(state.isMentioned('room:7'), isTrue);

        int notifications = 0;
        String? observedActive;
        bool? observedMentioned;
        state.addListener(() {
          notifications++;
          observedActive = state.activeConversationKey;
          observedMentioned = state.isMentioned('room:7');
        });

        state.selectConversation('room:7');
        expect(notifications, 1);
        expect(observedActive, 'room:7');
        expect(observedMentioned, isFalse);
      },
    );
  });

  group('ProfileCubit', () {
    late _MemorySettingsStore store;
    late List<String> storedAvatars;
    late int loudCalls;

    setUp(() {
      store = _MemorySettingsStore()..avatars = <int, String>{1: _builtin1};
      storedAvatars = <String>[];
      loudCalls = 0;
    });

    ProfileCubit buildCubit(
      Future<http.Response> Function(http.Request req) handler, {
      String? Function()? token,
      Account? Function()? account,
    }) => ProfileCubit(
      api: _api(handler),
      store: store,
      currentToken: token ?? () => 'jwt-1',
      currentAccount: account ?? () => _account1,
      putAvatarImage: (int id, String key, Uint8List _) async =>
          storedAvatars.add('$id:$key'),
      onLoudState: () => loudCalls++,
    );

    test(
      'loadProfile caches profile/avatar loudly and records errors',
      () async {
        bool fail = false;
        final ProfileCubit cubit = buildCubit((http.Request req) async {
          if (fail) {
            return _json(<String, Object?>{'message': 'nope'}, status: 500);
          }
          return _json(<String, Object?>{
            'account_id': 2,
            'display_name': 'Star',
            'is_friend': true,
            'avatar': _builtin2,
          });
        });
        addTearDown(cubit.close);

        expect(cubit.avatarOf(1), _builtin1);
        final Profile loaded = await cubit.loadProfile(2);
        expect(loaded.displayName, 'Star');
        expect(cubit.profileOf(2)?.isFriend, isTrue);
        expect(cubit.avatarOf(2), _builtin2);
        expect(store.avatars[2], _builtin2);
        expect(loudCalls, 1);

        fail = true;
        await expectLater(cubit.loadProfile(3), throwsA(isA<ApiException>()));
        expect(cubit.state.loading, isFalse);
        expect(cubit.state.error, 'nope');
        expect(loudCalls, 1);
      },
    );

    test('updateProfile validates payload and guards stale switches', () async {
      String token = 'jwt-1';
      Account me = _account1;
      bool missingGender = false;
      final Completer<http.Response> pending = Completer<http.Response>();
      final ProfileCubit cubit = buildCubit(
        (http.Request req) {
          if (missingGender) {
            return Future<http.Response>.value(
              _json(<String, Object?>{'account_id': 1, 'display_name': 'Moon'}),
            );
          }
          return pending.future;
        },
        token: () => token,
        account: () => me,
      );
      addTearDown(cubit.close);

      final Future<MyProfile?> inFlight = cubit.updateProfile(
        displayName: 'Moon2',
        gender: 'female',
      );
      token = 'jwt-2';
      me = _account2;
      pending.complete(
        _json(<String, Object?>{
          'account_id': 1,
          'display_name': 'Moon2',
          'gender': 'female',
          'avatar': _builtin2,
        }),
      );
      expect(await inFlight, isNull);
      expect(cubit.state.myProfile, isNull);
      expect(store.avatars[1], _builtin1);

      missingGender = true;
      await expectLater(
        cubit.updateProfile(displayName: 'Star', gender: 'other'),
        throwsA(
          isA<ApiException>().having(
            (ApiException e) => e.code,
            'code',
            'upstream_unavailable',
          ),
        ),
      );
    });

    test(
      'uploadAvatar completes 3 steps and aborts when session switches',
      () async {
        int putCalls = 0;
        int confirmCalls = 0;
        final List<String> stages = <String>[];
        final ProfileCubit cubit = buildCubit((http.Request req) async {
          if (req.url.path == '/api/accounts/me/avatar/upload-ticket') {
            return _json(<String, Object?>{
              'object_key': _uploadedKey,
              'upload_url': 'http://mock.local/oss/avatar',
              'already_exists': false,
            });
          }
          if (req.method == 'PUT' && req.url.path == '/oss/avatar') {
            putCalls++;
            return http.Response('', 200);
          }
          if (req.method == 'PUT' &&
              req.url.path == '/api/accounts/me/avatar') {
            confirmCalls++;
            return _json(<String, Object?>{'avatar': _uploadedKey});
          }
          return http.Response('{}', 404);
        });
        addTearDown(cubit.close);

        final String saved = await cubit.uploadAvatar(
          bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
          contentType: 'image/webp',
          alreadyPrepared: true,
          onStage: stages.add,
        );
        expect(saved, _uploadedKey);
        expect(putCalls, 1);
        expect(confirmCalls, 1);
        expect(storedAvatars, <String>['1:$_uploadedKey']);
        expect(cubit.state.uploadStage, isNull);
        expect(stages, <String>['申请上传凭证', '上传图片', '保存头像']);
        expect(loudCalls, 1);

        String token = 'jwt-1';
        Account me = _account1;
        int stalePuts = 0;
        final Completer<http.Response> ticket = Completer<http.Response>();
        final ProfileCubit staleCubit = buildCubit(
          (http.Request req) {
            if (req.url.path == '/api/accounts/me/avatar/upload-ticket') {
              return ticket.future;
            }
            stalePuts++;
            return Future<http.Response>.value(http.Response('', 200));
          },
          token: () => token,
          account: () => me,
        );
        addTearDown(staleCubit.close);

        final Future<String> upload = staleCubit.uploadAvatar(
          bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
          contentType: 'image/webp',
          alreadyPrepared: true,
        );
        token = 'jwt-2';
        me = _account2;
        ticket.complete(
          _json(<String, Object?>{
            'object_key': _uploadedKey,
            'upload_url': 'http://mock.local/oss/avatar',
            'already_exists': false,
          }),
        );
        await expectLater(
          upload,
          throwsA(
            isA<ApiException>().having(
              (ApiException e) => e.code,
              'code',
              'upload_failed',
            ),
          ),
        );
        expect(stalePuts, 0);
      },
    );

    test(
      'syncAvatars drops invalid keys and close guards late profile load',
      () async {
        final Completer<http.Response> completer = Completer<http.Response>();
        final ProfileCubit cubit = buildCubit((_) => completer.future);

        expect(
          cubit.syncAvatars(const <(int, String?)>[(1, 'bad-key')]),
          isTrue,
        );
        expect(cubit.avatarOf(1), isNull);
        final int saves = store.avatarSaves;
        expect(cubit.syncAvatars(const <(int, String?)>[(1, null)]), isFalse);
        expect(store.avatarSaves, saves);

        final Future<Profile> pending = cubit.loadProfile(2);
        await cubit.close();
        completer.complete(
          _json(<String, Object?>{
            'account_id': 2,
            'display_name': 'Late',
            'is_friend': false,
            'avatar': _builtin2,
          }),
        );
        await pending;
        expect(store.avatars.containsKey(2), isFalse);
        expect(loudCalls, 0);
      },
    );

    test('uploadAvatar aborts cleanly on account switch after put, confirm, and disk write', () async {
      for (final String switchAt in <String>['put', 'confirm', 'disk']) {
        store = _MemorySettingsStore()..avatars = <int, String>{1: _builtin1};
        loudCalls = 0;
        String token = 'jwt-1';
        Account me = _account1;
        int confirmCalls = 0;
        int diskCalls = 0;
        final Completer<http.Response> putDone = Completer<http.Response>();
        final Completer<http.Response> confirmDone = Completer<http.Response>();
        final Completer<void> diskDone = Completer<void>();

        final ProfileCubit cubit = ProfileCubit(
          api: _api((http.Request req) {
            if (req.url.path == '/api/accounts/me/avatar/upload-ticket') {
              return Future<http.Response>.value(
                _json(<String, Object?>{
                  'object_key': _uploadedKey,
                  'upload_url': 'http://mock.local/oss/avatar',
                  'already_exists': false,
                }),
              );
            }
            if (req.method == 'PUT' && req.url.path == '/oss/avatar') {
              if (switchAt == 'put') {
                token = 'jwt-2';
                me = _account2;
                putDone.complete(http.Response('', 200));
              }
              return switchAt == 'put'
                  ? putDone.future
                  : Future<http.Response>.value(http.Response('', 200));
            }
            if (req.method == 'PUT' &&
                req.url.path == '/api/accounts/me/avatar') {
              confirmCalls++;
              if (switchAt == 'confirm') {
                token = 'jwt-2';
                me = _account2;
                confirmDone.complete(
                  _json(<String, Object?>{'avatar': _uploadedKey}),
                );
              }
              return switchAt == 'confirm'
                  ? confirmDone.future
                  : Future<http.Response>.value(
                      _json(<String, Object?>{'avatar': _uploadedKey}),
                    );
            }
            return Future<http.Response>.value(http.Response('{}', 404));
          }),
          store: store,
          currentToken: () => token,
          currentAccount: () => me,
          putAvatarImage: (int id, String key, Uint8List _) {
            diskCalls++;
            if (switchAt == 'disk') {
              token = 'jwt-2';
              me = _account2;
              diskDone.complete();
            }
            return switchAt == 'disk' ? diskDone.future : Future<void>.value();
          },
          onLoudState: () => loudCalls++,
        );
        addTearDown(cubit.close);

        await expectLater(
          cubit.uploadAvatar(
            bytes: Uint8List.fromList(<int>[1, 2, 3, 4]),
            contentType: 'image/webp',
            alreadyPrepared: true,
          ),
          throwsA(
            isA<ApiException>().having(
              (ApiException e) => e.code,
              'code',
              'upload_failed',
            ),
          ),
        );
        expect(confirmCalls, switchAt == 'put' ? 0 : 1, reason: switchAt);
        expect(diskCalls, switchAt == 'disk' ? 1 : 0, reason: switchAt);
        expect(store.avatars[1], _builtin1, reason: switchAt);
        expect(loudCalls, 0, reason: switchAt);
      }
    });
  });

  group('ContactsCubit', () {
    test(
      'manages blocklist, peerOnlineOf, stale guards, and error paths',
      () async {
        String token = 'jwt-1';
        int accountId = 1;
        bool blockFails = false;
        int deleteStatus = 204;
        final Completer<http.Response> lateBlocklist =
            Completer<http.Response>();
        bool holdBlocklist = false;
        final ContactsCubit cubit = ContactsCubit(
          api: _api((http.Request req) async {
            if (req.url.path == '/api/blocklist' && req.method == 'GET') {
              if (holdBlocklist) {
                return lateBlocklist.future;
              }
              return _json(<String, Object?>{
                'items': <Object?>[
                  <String, Object?>{'account_id': 2, 'display_name': 'Star'},
                ],
                'total': 1,
              });
            }
            if (req.url.path == '/api/blocklist' && req.method == 'POST') {
              return blockFails
                  ? _json(<String, Object?>{'message': 'fail'}, status: 500)
                  : http.Response('', 204);
            }
            if (req.url.path.startsWith('/api/blocklist/') &&
                req.method == 'DELETE') {
              return http.Response('', 204);
            }
            if (req.url.path.startsWith('/api/friendships/') &&
                req.method == 'DELETE') {
              return deleteStatus == 204
                  ? http.Response('', 204)
                  : _json(<String, Object?>{
                      'code': deleteStatus == 404
                          ? 'not_found'
                          : 'internal_error',
                      'message': 'err',
                    }, status: deleteStatus);
            }
            return http.Response('{}', 404);
          }),
          currentToken: () => token,
          currentAccountId: () => accountId,
        );
        addTearDown(cubit.close);

        cubit.replaceFriends(const <Friendship>[
          Friendship(
            peerAccountId: 2,
            displayName: 'Star',
            status: 'accepted',
            incoming: false,
            requestedAt: null,
            online: true,
          ),
        ]);
        expect(cubit.peerOnlineOf(2), isTrue);

        final List<BlocklistItem> list = await cubit.loadBlocklist();
        expect(list.single.accountId, 2);
        expect(cubit.isBlocked(2), isTrue);
        expect(cubit.peerOnlineOf(2), isNull);

        expect(await cubit.toggleBlock(2), isFalse);
        expect(cubit.isBlocked(2), isFalse);
        expect(await cubit.toggleBlock(2), isTrue);
        expect(cubit.isBlocked(2), isTrue);
        await cubit.unblockAccount(2);
        expect(cubit.isBlocked(2), isFalse);

        blockFails = true;
        expect(await cubit.deleteFriendAndBlock(2), isTrue);
        expect(cubit.isBlocked(2), isFalse);

        deleteStatus = 404;
        expect(await cubit.removeUnavailableFriend(2), isTrue);
        deleteStatus = 500;
        await expectLater(
          cubit.removeUnavailableFriend(2),
          throwsA(isA<ApiException>()),
        );

        holdBlocklist = true;
        final Future<List<BlocklistItem>> staleLoad = cubit.loadBlocklist();
        token = 'jwt-2';
        accountId = 9;
        lateBlocklist.complete(
          _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{'account_id': 77, 'display_name': 'Old'},
            ],
            'total': 1,
          }),
        );
        await staleLoad;
        expect(cubit.isBlocked(77), isFalse);
      },
    );

    test('poll and welcome retry timers are cancelled on close', () async {
      final _FakeClock clock = _FakeClock();
      int polls = 0;
      int retries = 0;
      final ContactsCubit cubit = ContactsCubit(
        api: _api((_) async => _json(<Object>[])),
        currentToken: () => 'jwt-1',
        currentAccountId: () => 1,
        timers: TimerRegistry(timerFactory: clock.create),
      );

      cubit.startPolling(() async => polls++);
      final _FakeTimer pollTimer = clock.last;
      pollTimer.fire();
      expect(polls, 1);

      cubit.scheduleWelcomeRetry(() => retries++);
      final _FakeTimer firstRetry = clock.last;
      cubit.scheduleWelcomeRetry(() => retries++);
      final _FakeTimer secondRetry = clock.last;
      expect(firstRetry.cancelled, isTrue);

      await cubit.close();
      expect(pollTimer.cancelled, isTrue);
      expect(secondRetry.cancelled, isTrue);
      pollTimer.fire();
      secondRetry.fire();
      expect(polls, 1);
      expect(retries, 0);
    });

    test('scheduleWelcomeRetry ignores fire after account switch', () async {
      final _FakeClock clock = _FakeClock();
      String token = 'jwt-1';
      int accountId = 1;
      int retries = 0;
      final ContactsCubit cubit = ContactsCubit(
        api: _api((_) async => _json(<Object>[])),
        currentToken: () => token,
        currentAccountId: () => accountId,
        timers: TimerRegistry(timerFactory: clock.create),
      );
      addTearDown(cubit.close);

      cubit.scheduleWelcomeRetry(() => retries++);
      token = 'jwt-2';
      accountId = 2;
      clock.last.fire();
      expect(retries, 0);
    });

    test(
      'AppState toggleBlock clears active DM before single notify',
      () async {
        final AppState state =
            AppState(
                api: _api((http.Request req) async {
                  if (req.method == 'POST' &&
                      req.url.path == '/api/blocklist') {
                    return http.Response('', 204);
                  }
                  return http.Response('{}', 404);
                }),
              )
              ..loginToken = 'jwt-1'
              ..account = _account1
              ..activeConversationKey = 'dm:2';
        addTearDown(state.dispose);

        String? observedActive;
        int notifications = 0;
        state.addListener(() {
          notifications++;
          observedActive = state.activeConversationKey;
        });

        await state.toggleBlock(2);
        expect(notifications, 1);
        expect(state.isBlocked(2), isTrue);
        expect(observedActive, isNull);
      },
    );
  });

  group('RoomsCubit', () {
    test(
      'loads room details, count, cached members, and syncs avatars',
      () async {
        int memberCalls = 0;
        bool countFails = false;
        final List<(int, String?)> syncedAvatars = <(int, String?)>[];
        final RoomsCubit cubit = RoomsCubit(
          api: _api((http.Request req) async {
            switch (req.url.path) {
              case '/api/rooms/7':
                return _json(<String, Object?>{
                  'room_id': 7,
                  'name': 'Lab',
                  'owner_account_id': 1,
                  'member_count': 3,
                  'member_limit': 50,
                  'created_at': '2026-12-09T00:00:00Z',
                });
              case '/api/rooms/7/member-count':
                return countFails
                    ? _json(<String, Object?>{'message': 'err'}, status: 500)
                    : _json(<String, Object?>{'member_count': 5});
              case '/api/rooms/7/members':
                memberCalls++;
                return _json(<String, Object?>{
                  'items': <Object?>[
                    <String, Object?>{
                      'account_id': 2,
                      'display_name': 'Star',
                      'is_friend': true,
                      'avatar': _builtin2,
                      'joined_at': '2026-12-09T00:00:00Z',
                    },
                  ],
                  'page': 1,
                  'size': 50,
                  'total': 5,
                });
              case '/api/rooms/7/members/me':
                return http.Response('', 204);
              default:
                return http.Response('{}', 404);
            }
          }),
          currentToken: () => 'jwt-1',
          currentAccountId: () => 1,
          onAvatars: syncedAvatars.addAll,
        );
        addTearDown(cubit.close);

        final RoomDetail detail = await cubit.loadRoom(7);
        expect(detail.name, 'Lab');
        expect(cubit.memberCountOf(7), 3);

        await cubit.loadRoomMemberCount(7);
        expect(cubit.memberCountOf(7), 5);
        countFails = true;
        await cubit.loadRoomMemberCount(7);
        expect(cubit.memberCountOf(7), 5);

        await cubit.loadMembers(7);
        await cubit.loadMembers(7);
        expect(memberCalls, 1);
        expect(syncedAvatars, <(int, String?)>[(2, _builtin2)]);

        await cubit.loadMembers(7, force: true);
        expect(memberCalls, 2);

        expect(await cubit.leaveRoom(7), isTrue);
        expect(cubit.roomOf(7), isNull);
        expect(cubit.membersOf(7), isNull);
        expect(cubit.memberCountOf(7), isNull);
      },
    );

    test(
      'loadRoom records errors and guards stale switches and close',
      () async {
        String token = 'jwt-1';
        int accountId = 1;
        bool fail = true;
        final Completer<http.Response> lateRoom = Completer<http.Response>();
        final RoomsCubit cubit = RoomsCubit(
          api: _api((http.Request req) {
            if (fail) {
              return Future<http.Response>.value(
                _json(<String, Object?>{'message': 'room err'}, status: 500),
              );
            }
            return lateRoom.future;
          }),
          currentToken: () => token,
          currentAccountId: () => accountId,
        );

        await expectLater(cubit.loadRoom(7), throwsA(isA<ApiException>()));
        expect(cubit.state.loading, isFalse);
        expect(cubit.state.error, 'room err');

        fail = false;
        final Future<RoomDetail> stale = cubit.loadRoom(8);
        token = 'jwt-2';
        accountId = 2;
        lateRoom.complete(
          _json(<String, Object?>{
            'room_id': 8,
            'name': 'Old',
            'owner_account_id': 1,
            'member_count': 1,
            'member_limit': 50,
            'created_at': '2026-12-09T00:00:00Z',
          }),
        );
        await stale;
        expect(cubit.roomOf(8), isNull);

        await cubit.close();
        expect(cubit.isClosed, isTrue);
      },
    );

    test(
      'loadMembers skips state and avatar sync after account switch',
      () async {
        String token = 'jwt-1';
        int accountId = 1;
        final List<(int, String?)> syncedAvatars = <(int, String?)>[];
        final Completer<http.Response> lateMembers = Completer<http.Response>();
        final RoomsCubit cubit = RoomsCubit(
          api: _api((_) => lateMembers.future),
          currentToken: () => token,
          currentAccountId: () => accountId,
          onAvatars: syncedAvatars.addAll,
        );
        addTearDown(cubit.close);

        final Future<Paged<RoomMember>> pending = cubit.loadMembers(7);
        token = 'jwt-2';
        accountId = 2;
        lateMembers.complete(
          _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'account_id': 2,
                'display_name': 'Star',
                'is_friend': true,
                'avatar': _builtin2,
                'joined_at': '2026-12-09T00:00:00Z',
              },
            ],
            'page': 1,
            'size': 50,
            'total': 5,
          }),
        );
        await pending;
        expect(cubit.membersOf(7), isNull);
        expect(cubit.memberCountOf(7), isNull);
        expect(syncedAvatars, isEmpty);
      },
    );
  });
}
