import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';

import 'property_helpers.dart';

/// Regression for the P2-13a review hand-off (Nit 4), the P2-13b review
/// Nit 1 and its Blocking follow-up B1: `loadHistory` awaits the history
/// page, and a logout / account switch landing inside that await gap must
/// not let the stale result touch the fresh session's state — no page, no
/// flag emit, no notification. A plain login-JWT renewal, on the other hand,
/// is NOT a session replacement: the page must land and the loading flag
/// must clear, or the conversation's history is stranded forever.

Map<String, Object?> _peerMessage() => <String, Object?>{
  'message_id': 'dm-2-7',
  'conversation_id': 'c-dm-2',
  'conv_seq': '7',
  'sender_id': '$peerAccountId',
  'text': 'page fetched for the old session',
  'sent_at': '2026-11-10T09:00:00Z',
  'conversation_type': 'dm',
  'conversation_ref': '$peerAccountId',
};

http.Response _historyPage() => jsonResponse(<String, Object?>{
  'messages': <Map<String, Object?>>[_peerMessage()],
});

/// Signed-in state whose history endpoint stays pending until the test
/// releases it, so session churn can be interleaved inside the await gap.
AppState _stateWithGatedHistory(
  Completer<http.Response> gate,
  void Function() onHistoryRequested,
) => createPropertyAppState(
  client: MockClient((http.Request request) {
    if (request.url.path.endsWith('/messages')) {
      onHistoryRequested();
      return gate.future;
    }
    return Future<http.Response>.value(
      jsonResponse(<String, Object?>{'code': 'not_found', 'message': ''}, 404),
    );
  }),
  signedIn: true,
);

Conversation _dm() =>
    Conversation(type: 'dm', targetId: peerAccountId, title: 'peer');

void main() {
  test(
    'logout during an awaited history page drops the stale result',
    () async {
      final Completer<http.Response> gate = Completer<http.Response>();
      int historyRequests = 0;
      final AppState state = _stateWithGatedHistory(
        gate,
        () => historyRequests++,
      );
      addTearDown(state.dispose);
      final Conversation dm = _dm();
      int notifications = 0;
      state.addListener(() => notifications++);

      final Future<void> loading = state.loadHistory(dm);
      await pumpEventQueue();
      expect(historyRequests, 1, reason: 'the fetch must be inside the await');

      state.logout();
      notifications = 0;
      gate.complete(_historyPage());
      await loading;

      expect(
        state.messagesOf(dm.key),
        isEmpty,
        reason: 'a page fetched for the old session must not land after logout',
      );
      expect(state.isHistoryLoading(dm.key), isFalse);
      expect(
        notifications,
        0,
        reason:
            'the stale fetch must not notify the fresh session; logout '
            'itself already cleared the history flags',
      );
    },
  );

  test(
    'session replacement during an awaited history page drops the stale result',
    () async {
      final Completer<http.Response> gate = Completer<http.Response>();
      int historyRequests = 0;
      final AppState state = _stateWithGatedHistory(
        gate,
        () => historyRequests++,
      );
      addTearDown(state.dispose);
      final Conversation dm = _dm();
      int notifications = 0;
      state.addListener(() => notifications++);

      final Future<void> loading = state.loadHistory(dm);
      await pumpEventQueue();
      expect(historyRequests, 1, reason: 'the fetch must be inside the await');

      // The account switch lands inside the await gap: a different account
      // id takes over — the identity the guard re-checks. A token-only
      // rotation is NOT a replacement (third test).
      state
        ..loginToken = 'login-jwt-2'
        ..account = const Account(
          accountId: 9,
          type: 'human',
          displayName: 'Other',
        );
      gate.complete(_historyPage());
      await loading;

      expect(
        state.messagesOf(dm.key),
        isEmpty,
        reason:
            'a page fetched for the old session must not land after a '
            'switch to another account',
      );
      expect(
        notifications,
        0,
        reason:
            'the stale fetch must not emit or notify against the fresh '
            'session',
      );
      expect(
        state.isHistoryLoading(dm.key),
        isTrue,
        reason:
            'the stale call leaves the flags exactly as this raw '
            'field-swap replacement left them; real replacements clear the '
            'history flags themselves, and any cleanup here would be an emit '
            'into the fresh session state',
      );
    },
  );

  test('login JWT renewal mid-fetch is not a session replacement', () async {
    final Completer<http.Response> gate = Completer<http.Response>();
    int historyRequests = 0;
    final AppState state = _stateWithGatedHistory(
      gate,
      () => historyRequests++,
    );
    addTearDown(state.dispose);
    final Conversation dm = _dm();
    int notifications = 0;
    state.addListener(() => notifications++);

    final Future<void> loading = state.loadHistory(dm);
    await pumpEventQueue();
    expect(historyRequests, 1, reason: 'the fetch must be inside the await');

    // Routine login-JWT renewal (`_scheduleLoginRenewal` shape): the same
    // account keeps its session, only the token rotates.
    state.loginToken = 'renewed-jwt';
    gate.complete(_historyPage());
    await loading;

    expect(
      state.messagesOf(dm.key),
      hasLength(1),
      reason:
          'the page was fetched for this very account; a token rotation '
          'must not drop it',
    );
    expect(
      state.isHistoryLoading(dm.key),
      isFalse,
      reason:
          'the renewal must not strand the loading flag (B1: silent '
          'permanent spinner, history paging and catch-up dead)',
    );
    expect(
      notifications,
      2,
      reason:
          'normal-path discipline: one upsert notification for the applied '
          'page plus exactly one finally-cleanup notification; the B1 '
          'regression produced none and stranded the flag',
    );
  });
}
