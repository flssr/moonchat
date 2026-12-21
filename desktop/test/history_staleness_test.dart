import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';

import 'property_helpers.dart';

/// Regression for the P2-13a review hand-off (Nit 4) and the P2-13b review
/// Nit 1: `loadHistory` awaits the history page, and a logout / account
/// switch landing inside that await gap must not let the stale result touch
/// the fresh session's state — no page, no flag emit, no notification.

Map<String, Object?> _staleMessage() => <String, Object?>{
  'message_id': 'dm-2-7',
  'conversation_id': 'c-dm-2',
  'conv_seq': '7',
  'sender_id': '$peerAccountId',
  'text': 'page fetched for the old session',
  'sent_at': '2026-11-10T09:00:00Z',
  'conversation_type': 'dm',
  'conversation_ref': '$peerAccountId',
};

http.Response _stalePage() => jsonResponse(<String, Object?>{
  'messages': <Map<String, Object?>>[_staleMessage()],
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
      gate.complete(_stalePage());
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

      // The account switch lands inside the await gap: a different token and
      // a different account id take over the very fields the guard re-checks.
      state
        ..loginToken = 'login-jwt-2'
        ..account = const Account(
          accountId: 9,
          type: 'human',
          displayName: 'Other',
        );
      gate.complete(_stalePage());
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
}
