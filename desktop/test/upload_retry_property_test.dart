import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';

import 'property_helpers.dart';

final String _avatarKey =
    'avatars/1/${List<String>.filled(64, 'a').join()}.webp';
final Uint8List _uploadBytes = Uint8List.fromList(<int>[1, 2, 3, 4]);

const List<_UploadFailure> _retryableFailures = <_UploadFailure>[
  _UploadFailure.network,
  _UploadFailure.serverError,
  _UploadFailure.upstreamUnavailable,
];

enum _UploadFailure {
  success,
  network,
  serverError,
  upstreamUnavailable,
  validation,
}

bool _isRetryable(_UploadFailure failure) => switch (failure) {
  _UploadFailure.network ||
  _UploadFailure.serverError ||
  _UploadFailure.upstreamUnavailable => true,
  _UploadFailure.success || _UploadFailure.validation => false,
};

String _failureCode(_UploadFailure failure) => switch (failure) {
  _UploadFailure.network => 'network',
  _UploadFailure.serverError => 'internal_error',
  _UploadFailure.upstreamUnavailable => 'upstream_unavailable',
  _UploadFailure.validation => 'validation_failed',
  _UploadFailure.success => 'success',
};

int? _failureStatus(_UploadFailure failure) => switch (failure) {
  _UploadFailure.network => null,
  _UploadFailure.serverError => 500,
  _UploadFailure.upstreamUnavailable => 429,
  _UploadFailure.validation => 400,
  _UploadFailure.success => 200,
};

class _UploadAttempts {
  int ticketCalls = 0;
  int confirmCalls = 0;
}

class _UploadRun {
  const _UploadRun.success(String this.saved) : error = null;

  const _UploadRun.failure(ApiException this.error) : saved = null;

  final String? saved;
  final ApiException? error;

  bool get succeeded => error == null;
}

class _AvatarUploadProbe {
  late final MockClient client = MockClient(_handle);

  _UploadAttempts _attempts = _UploadAttempts();
  List<_UploadFailure> _plan = const <_UploadFailure>[];
  void Function(int attempt, AppState state)? _onTicket;
  AppState? _state;

  Future<({_UploadRun run, _UploadAttempts attempts})> run(
    AppState state,
    List<_UploadFailure> plan, {
    void Function(int attempt, AppState state)? onTicket,
  }) async {
    _attempts = _UploadAttempts();
    _plan = plan;
    _onTicket = onTicket;
    _state = state;
    _UploadRun result;
    try {
      final String saved = await state.uploadAvatar(
        bytes: _uploadBytes,
        contentType: 'image/webp',
        alreadyPrepared: true,
      );
      result = _UploadRun.success(saved);
    } on ApiException catch (error) {
      result = _UploadRun.failure(error);
    }
    return (run: result, attempts: _attempts);
  }

  Future<http.Response> _handle(http.Request request) async {
    if (request.method == 'POST' &&
        request.url.path == '/api/accounts/me/avatar/upload-ticket') {
      final int attempt = _attempts.ticketCalls;
      _attempts.ticketCalls++;
      final AppState? state = _state;
      if (state == null) {
        throw StateError('upload probe was not started');
      }
      _onTicket?.call(attempt, state);
      final _UploadFailure failure = attempt < _plan.length
          ? _plan[attempt]
          : _UploadFailure.success;
      switch (failure) {
        case _UploadFailure.success:
          return jsonResponse(<String, Object?>{
            'object_key': _avatarKey,
            'upload_url': null,
            'expires_at': null,
            'already_exists': true,
          });
        case _UploadFailure.network:
          throw http.ClientException('injected network failure');
        case _UploadFailure.serverError:
          return jsonResponse(<String, Object?>{
            'code': 'internal_error',
            'message': 'boom',
          }, 500);
        case _UploadFailure.upstreamUnavailable:
          return jsonResponse(<String, Object?>{
            'code': 'upstream_unavailable',
            'message': 'busy',
          }, 429);
        case _UploadFailure.validation:
          return jsonResponse(<String, Object?>{
            'code': 'validation_failed',
            'message': 'bad',
          }, 400);
      }
    }
    if (request.method == 'PUT' &&
        request.url.path == '/api/accounts/me/avatar') {
      _attempts.confirmCalls++;
      return jsonResponse(<String, Object?>{'avatar': _avatarKey});
    }
    return jsonResponse(<String, Object?>{
      'code': 'not_found',
      'message': 'no route',
    }, 404);
  }
}

class _ExpectedUpload {
  const _ExpectedUpload({
    required this.attempts,
    required this.succeeds,
    this.terminal,
  });

  final int attempts;
  final bool succeeds;
  final _UploadFailure? terminal;
}

_ExpectedUpload _simulatePlan(List<_UploadFailure> plan, int budget) {
  for (int i = 0; i <= budget; i++) {
    final _UploadFailure failure = plan[i];
    if (failure == _UploadFailure.success) {
      return _ExpectedUpload(attempts: i + 1, succeeds: true);
    }
    if (!_isRetryable(failure)) {
      return _ExpectedUpload(
        attempts: i + 1,
        succeeds: false,
        terminal: failure,
      );
    }
    if (i == budget) {
      return _ExpectedUpload(
        attempts: i + 1,
        succeeds: false,
        terminal: failure,
      );
    }
  }
  throw StateError('plan shorter than budget + 1');
}

void _assertUploadOutcome(
  PropertyContext context,
  String label,
  _ExpectedUpload expected,
  _UploadRun run,
  _UploadAttempts attempts,
  int budget,
  int planLength,
) {
  context.require(
    attempts.ticketCalls == expected.attempts,
    'retry-budget',
    '$label ticket attempts=${attempts.ticketCalls} '
        'expected=${expected.attempts} budget=$budget',
  );
  context.require(
    attempts.ticketCalls <= budget + 1,
    'bounded-retry',
    '$label ticket attempts=${attempts.ticketCalls} exceeded budget=$budget',
  );
  context.require(
    attempts.ticketCalls <= planLength,
    'bounded-retry',
    '$label ticket attempts=${attempts.ticketCalls} '
        'planLength=$planLength',
  );
  if (expected.succeeds) {
    context.require(
      run.succeeded,
      'upload-success-convergence',
      '$label expected success but got ${run.error}',
    );
    context.require(
      run.saved == _avatarKey,
      'upload-success-convergence',
      '$label saved=${run.saved}',
    );
    context.require(
      attempts.confirmCalls == 1,
      'upload-success-convergence',
      '$label confirm calls=${attempts.confirmCalls}',
    );
    return;
  }
  context.require(
    !run.succeeded,
    'upload-terminal-error',
    '$label expected failure ${expected.terminal} but succeeded',
  );
  final _UploadFailure terminal = expected.terminal!;
  context.require(
    run.error?.code == _failureCode(terminal),
    'upload-terminal-error',
    '$label error code=${run.error?.code} '
        'expected=${_failureCode(terminal)}',
  );
  context.require(
    run.error?.statusCode == _failureStatus(terminal),
    'upload-terminal-error',
    '$label error status=${run.error?.statusCode} '
        'expected=${_failureStatus(terminal)}',
  );
  context.require(
    attempts.confirmCalls == 0,
    'upload-terminal-error',
    '$label confirm calls=${attempts.confirmCalls} on failure',
  );
}

List<_UploadFailure> _planOfLength(
  PropertyContext context,
  int length,
  _UploadFailure Function(int index, PropertyContext context) next,
) => List<_UploadFailure>.generate(
  length,
  (int index) => next(index, context),
  growable: false,
);

enum _StaleTarget { token, account }

enum _StaleScenario {
  clearedToken,
  clearedAccount,
  failureDuringToken,
  failureDuringAccount,
  successDuringToken,
  successDuringAccount,
  afterDelayToken,
  afterDelayAccount,
}

_StaleTarget _targetFor(_StaleScenario scenario) => switch (scenario) {
  _StaleScenario.clearedToken ||
  _StaleScenario.failureDuringToken ||
  _StaleScenario.successDuringToken ||
  _StaleScenario.afterDelayToken => _StaleTarget.token,
  _StaleScenario.clearedAccount ||
  _StaleScenario.failureDuringAccount ||
  _StaleScenario.successDuringAccount ||
  _StaleScenario.afterDelayAccount => _StaleTarget.account,
};

void _clearSession(AppState state, _StaleTarget target) {
  switch (target) {
    case _StaleTarget.token:
      state.loginToken = null;
    case _StaleTarget.account:
      state.account = null;
  }
}

void _mutateSession(AppState state, _StaleTarget target) {
  switch (target) {
    case _StaleTarget.token:
      state.loginToken = 'other-jwt';
    case _StaleTarget.account:
      state.account = const Account(
        accountId: 99,
        type: 'human',
        displayName: 'Other',
      );
  }
}

void main() {
  setUp(AppState.debugResetUploadRetryDelays);
  tearDown(AppState.debugResetUploadRetryDelays);

  propertyTest(
    'upload retry budget is bounded and terminal outcome matches seeded failures',
    (PropertyContext context) async {
      final int budget = context.nextInt(0, 4);
      AppState.uploadRetryDelays = List<Duration>.filled(budget, Duration.zero);
      final List<_UploadFailure> plan = context.sequence<_UploadFailure>(
        minLength: budget + 1,
        maxLength: budget + 1,
        next: (PropertyContext ctx) => ctx.pick(_UploadFailure.values),
      );
      final _AvatarUploadProbe probe = _AvatarUploadProbe();
      final AppState state = createPropertyAppState(
        client: probe.client,
        signedIn: true,
      );
      try {
        final ({_UploadRun run, _UploadAttempts attempts}) result = await probe
            .run(state, plan);
        _assertUploadOutcome(
          context,
          'single',
          _simulatePlan(plan, budget),
          result.run,
          result.attempts,
          budget,
          plan.length,
        );
      } finally {
        state.dispose();
      }
    },
  );

  propertyTest(
    'sequential uploads reset retry budget after exhaustion and success',
    (PropertyContext context) async {
      final int budget = context.nextInt(1, 4);
      AppState.uploadRetryDelays = List<Duration>.filled(budget, Duration.zero);
      final _AvatarUploadProbe probe = _AvatarUploadProbe();
      final AppState state = createPropertyAppState(
        client: probe.client,
        signedIn: true,
      );
      try {
        final List<_UploadFailure> exhaust = _planOfLength(
          context,
          budget + 1,
          (int index, PropertyContext ctx) => ctx.pick(_retryableFailures),
        );
        final List<_UploadFailure> succeedLast = _planOfLength(
          context,
          budget + 1,
          (int index, PropertyContext ctx) => index == budget
              ? _UploadFailure.success
              : ctx.pick(_retryableFailures),
        );

        final ({_UploadRun run, _UploadAttempts attempts}) first = await probe
            .run(state, exhaust);
        _assertUploadOutcome(
          context,
          'first-exhaust',
          _simulatePlan(exhaust, budget),
          first.run,
          first.attempts,
          budget,
          exhaust.length,
        );

        final ({_UploadRun run, _UploadAttempts attempts}) second = await probe
            .run(state, succeedLast);
        _assertUploadOutcome(
          context,
          'second-after-failure',
          _simulatePlan(succeedLast, budget),
          second.run,
          second.attempts,
          budget,
          succeedLast.length,
        );

        final ({_UploadRun run, _UploadAttempts attempts}) third = await probe
            .run(state, exhaust);
        _assertUploadOutcome(
          context,
          'third-after-success',
          _simulatePlan(exhaust, budget),
          third.run,
          third.attempts,
          budget,
          exhaust.length,
        );
      } finally {
        state.dispose();
      }
    },
  );

  propertyTest('stale session guards stop retries and later upload stages', (
    PropertyContext context,
  ) async {
    final int budget = context.nextInt(1, 3);
    final _StaleScenario scenario = context.pick(_StaleScenario.values);
    final _StaleTarget target = _targetFor(scenario);
    final _AvatarUploadProbe probe = _AvatarUploadProbe();
    final AppState state = createPropertyAppState(
      client: probe.client,
      signedIn: true,
    );
    try {
      if (scenario == _StaleScenario.clearedToken ||
          scenario == _StaleScenario.clearedAccount) {
        AppState.uploadRetryDelays = List<Duration>.filled(
          budget,
          Duration.zero,
        );
        _clearSession(state, target);
        final ({_UploadRun run, _UploadAttempts attempts}) result = await probe
            .run(state, const <_UploadFailure>[_UploadFailure.success]);
        context.require(
          !result.run.succeeded && result.run.error?.code == 'unauthenticated',
          'stale-session-guard',
          'cleared session error=${result.run.error}',
        );
        context.require(
          result.attempts.ticketCalls == 0 && result.attempts.confirmCalls == 0,
          'stale-session-guard',
          'cleared session made requests: '
              'ticket=${result.attempts.ticketCalls} '
              'confirm=${result.attempts.confirmCalls}',
        );
        return;
      }

      if (scenario == _StaleScenario.failureDuringToken ||
          scenario == _StaleScenario.failureDuringAccount) {
        AppState.uploadRetryDelays = List<Duration>.filled(
          budget,
          Duration.zero,
        );
        final _UploadFailure failure = context.pick(_retryableFailures);
        final List<_UploadFailure> plan = _planOfLength(
          context,
          budget + 1,
          (int index, PropertyContext ctx) =>
              index == 0 ? failure : _UploadFailure.success,
        );
        final ({_UploadRun run, _UploadAttempts attempts}) result = await probe
            .run(
              state,
              plan,
              onTicket: (int attempt, AppState current) {
                if (attempt == 0) {
                  _mutateSession(current, target);
                }
              },
            );
        context.require(
          !result.run.succeeded &&
              result.run.error?.code == _failureCode(failure),
          'stale-session-guard',
          'stale failure error=${result.run.error} '
              'expected=${_failureCode(failure)}',
        );
        context.require(
          result.attempts.ticketCalls == 1 && result.attempts.confirmCalls == 0,
          'stale-session-guard',
          'stale failure kept retrying: '
              'ticket=${result.attempts.ticketCalls} '
              'confirm=${result.attempts.confirmCalls}',
        );
        return;
      }

      if (scenario == _StaleScenario.successDuringToken ||
          scenario == _StaleScenario.successDuringAccount) {
        AppState.uploadRetryDelays = List<Duration>.filled(
          budget,
          Duration.zero,
        );
        final ({_UploadRun run, _UploadAttempts attempts}) result = await probe
            .run(
              state,
              const <_UploadFailure>[_UploadFailure.success],
              onTicket: (int attempt, AppState current) {
                if (attempt == 0) {
                  _mutateSession(current, target);
                }
              },
            );
        context.require(
          !result.run.succeeded && result.run.error?.code == 'upload_failed',
          'stale-session-stage-guard',
          'stale success error=${result.run.error}',
        );
        context.require(
          result.attempts.ticketCalls == 1 && result.attempts.confirmCalls == 0,
          'stale-session-stage-guard',
          'stale success continued stages: '
              'ticket=${result.attempts.ticketCalls} '
              'confirm=${result.attempts.confirmCalls}',
        );
        return;
      }

      AppState.uploadRetryDelays = List<Duration>.generate(
        budget,
        (int index) =>
            index == 0 ? const Duration(milliseconds: 1) : Duration.zero,
        growable: false,
      );
      final _UploadFailure failure = context.pick(_retryableFailures);
      final List<_UploadFailure> plan = _planOfLength(
        context,
        budget + 1,
        (int index, PropertyContext ctx) =>
            index == 0 ? failure : _UploadFailure.success,
      );
      final ({_UploadRun run, _UploadAttempts attempts}) result = await probe
          .run(
            state,
            plan,
            onTicket: (int attempt, AppState current) {
              if (attempt == 0) {
                Timer.run(() => _mutateSession(current, target));
              }
            },
          );
      context.require(
        !result.run.succeeded &&
            result.run.error?.code == _failureCode(failure),
        'stale-session-guard',
        'stale after-delay error=${result.run.error} '
            'expected=${_failureCode(failure)}',
      );
      context.require(
        result.attempts.ticketCalls == 1 && result.attempts.confirmCalls == 0,
        'stale-session-guard',
        'stale after-delay kept retrying: '
            'ticket=${result.attempts.ticketCalls} '
            'confirm=${result.attempts.confirmCalls}',
      );
    } finally {
      state.dispose();
    }
  });
}
