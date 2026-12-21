import 'dart:convert';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/state/app_state.dart';

/// Fixed seeds keep failures reproducible with `Random(seed)`.
const List<int> propertySeeds = <int>[
  0x5EED0001,
  0x5EED0002,
  0x5EED0003,
  0x5EED0004,
  0x5EED0005,
  0x5EED0006,
  0x5EED0007,
  0x5EED0008,
  0x5EED0009,
  0x5EED000A,
  0x5EED000B,
  0x5EED000C,
  0x5EED000D,
  0x5EED000E,
  0x5EED000F,
  0x5EED0010,
];

/// Reconnect tests use real backoff timers, so keep the seed subset small.
const List<int> reconnectSeeds = <int>[
  0x5EED0001,
  0x5EED0004,
  0x5EED000B,
  0x5EED0010,
];

const int selfAccountId = 1;
const int peerAccountId = 2;

const Account propertyAccount = Account(
  accountId: selfAccountId,
  type: 'human',
  displayName: 'Tester',
);

class PropertyViolation implements Exception {
  const PropertyViolation(this.seed, this.invariant, this.detail);

  final int seed;
  final String invariant;
  final String detail;

  @override
  String toString() =>
      'seed=$seed violated invariant "$invariant": $detail '
      '(reproduce with Random($seed))';
}

class PropertyContext {
  PropertyContext({required this.seed, required this.random});

  final int seed;
  final Random random;

  int nextInt(int min, int maxInclusive) =>
      min + random.nextInt(maxInclusive - min + 1);

  bool nextBool() => random.nextBool();

  T pick<T>(List<T> values) => values[random.nextInt(values.length)];

  List<T> sequence<T>({
    required int minLength,
    required int maxLength,
    required T Function(PropertyContext context) next,
  }) {
    final int length = nextInt(minLength, maxLength);
    return List<T>.generate(length, (_) => next(this), growable: false);
  }

  void require(bool condition, String invariant, String detail) {
    if (!condition) {
      throw PropertyViolation(seed, invariant, detail);
    }
  }
}

void propertyTest(
  String description,
  Future<void> Function(PropertyContext context) body, {
  List<int> seeds = propertySeeds,
}) {
  test(description, () async {
    for (final int seed in seeds) {
      final PropertyContext context = PropertyContext(
        seed: seed,
        random: Random(seed),
      );
      try {
        await body(context);
      } on PropertyViolation catch (violation) {
        fail(violation.toString());
      } catch (error, stackTrace) {
        fail('seed=${context.seed} threw $error\n$stackTrace');
      }
    }
  });
}

http.Response jsonResponse(Object? body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: const <String, String>{
    'content-type': 'application/json; charset=utf-8',
  },
);

AppState createPropertyAppState({
  required http.Client client,
  DispatchChannel? dispatch,
  bool signedIn = false,
}) {
  final AppState state = AppState(
    api: ApiClient(baseUrl: 'http://mock.local', client: client),
    dispatch: dispatch ?? TestDispatchChannel(),
  );
  if (signedIn) {
    state
      ..loginToken = 'login-jwt'
      ..identityToken = 'login-jwt'
      ..phase = AuthPhase.ready
      ..account = propertyAccount
      ..accounts = <Account>[propertyAccount];
  }
  return state;
}

class TestDispatchChannel implements DispatchChannel {
  TestDispatchChannel({this.autoReady = false});

  final bool autoReady;
  final List<String> connectedCredentials = <String>[];
  DispatchHandlers? _handlers;
  bool connected = false;

  DispatchHandlers? get handlers => _handlers;

  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {
    connectedCredentials.add(credential.credential);
    _handlers = handlers;
    connected = true;
    if (autoReady) {
      handlers.onReady(10000);
    }
  }

  @override
  void sendTyping(String peerAccountId) {}

  @override
  Future<void> disconnect() async {
    connected = false;
  }

  void emitMessage(MessageRecord message) {
    final DispatchHandlers? handlers = _handlers;
    if (handlers == null) {
      throw StateError('dispatch channel is not connected');
    }
    handlers.onMessage(message);
  }

  void emitRead(ConversationState state) {
    final DispatchHandlers? handlers = _handlers;
    if (handlers == null) {
      throw StateError('dispatch channel is not connected');
    }
    handlers.onRead(state);
  }

  void emitReady([int heartbeatIntervalMs = 10000]) {
    final DispatchHandlers? handlers = _handlers;
    if (handlers == null) {
      throw StateError('dispatch channel is not connected');
    }
    connected = true;
    handlers.onReady(heartbeatIntervalMs);
  }

  void emitClosed([Object? error]) {
    final DispatchHandlers? handlers = _handlers;
    if (handlers == null) {
      throw StateError('dispatch channel is not connected');
    }
    connected = false;
    handlers.onClosed(error ?? StateError('socket closed'));
  }
}

Future<void> settleAppState(AppState state) async {
  for (int i = 0; i < 400; i++) {
    if (!state.isSyncing) {
      await Future<void>.delayed(Duration.zero);
      if (!state.isSyncing) {
        return;
      }
    }
    await Future<void>.delayed(Duration.zero);
  }
  throw StateError('AppState did not leave SYNCING');
}

Future<void> waitForRealtimeReady(
  AppState state, {
  Duration timeout = const Duration(seconds: 5),
}) async {
  final Stopwatch watch = Stopwatch()..start();
  while (watch.elapsed < timeout) {
    if (state.realtimeUp && !state.isSyncing) {
      await Future<void>.delayed(Duration.zero);
      if (state.realtimeUp && !state.isSyncing) {
        return;
      }
    }
    await Future<void>.delayed(const Duration(milliseconds: 1));
  }
  throw StateError('realtime did not become ready within $timeout');
}
