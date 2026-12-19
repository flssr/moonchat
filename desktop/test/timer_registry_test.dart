import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/state/timer_registry.dart';

class _FakeTimer implements Timer {
  _FakeTimer({
    required this.due,
    required this.period,
    required this.periodic,
    required this.callback,
  });

  Duration due;
  final Duration period;
  final bool periodic;
  final void Function() callback;
  bool _active = true;
  int _ticks = 0;

  @override
  bool get isActive => _active;

  @override
  int get tick => _ticks;

  @override
  void cancel() {
    _active = false;
  }

  void fire() {
    if (!_active) {
      return;
    }
    _ticks++;
    if (periodic) {
      due += period;
    } else {
      _active = false;
    }
    callback();
  }
}

class _FakeClock {
  Duration _now = Duration.zero;
  final List<_FakeTimer> _timers = <_FakeTimer>[];

  Timer create(
    Duration duration,
    void Function() callback, {
    bool periodic = false,
  }) {
    final _FakeTimer timer = _FakeTimer(
      due: _now + duration,
      period: duration,
      periodic: periodic,
      callback: callback,
    );
    _timers.add(timer);
    return timer;
  }

  void elapse(Duration delta) {
    final Duration target = _now + delta;
    while (true) {
      _FakeTimer? next;
      for (final _FakeTimer timer in _timers) {
        if (!timer.isActive || timer.due > target) {
          continue;
        }
        if (next == null || timer.due < next.due) {
          next = timer;
        }
      }
      if (next == null) {
        break;
      }
      _now = next.due;
      next.fire();
    }
    _now = target;
  }
}

void main() {
  late _FakeClock clock;
  late TimerRegistry registry;

  setUp(() {
    clock = _FakeClock();
    registry = TimerRegistry(timerFactory: clock.create);
  });

  tearDown(() => registry.dispose());

  test('schedule replaces active timer with same key and clears on fire', () {
    final List<String> fired = <String>[];

    registry.schedule('save', const Duration(seconds: 1), () {
      fired.add('first');
    });
    expect(registry.hasActive('save'), isTrue);

    clock.elapse(const Duration(milliseconds: 500));
    registry.schedule('save', const Duration(seconds: 1), () {
      fired.add('second');
    });

    clock.elapse(const Duration(milliseconds: 600));
    expect(fired, isEmpty);
    expect(registry.hasActive('save'), isTrue);

    clock.elapse(const Duration(milliseconds: 400));
    expect(fired, <String>['second']);
    expect(registry.hasActive('save'), isFalse);
  });

  test('schedulePeriodic fires repeatedly until cancelled', () {
    int count = 0;

    registry.schedulePeriodic(
      'poll',
      const Duration(seconds: 2),
      () => count++,
    );
    clock.elapse(const Duration(seconds: 5));
    expect(count, 2);
    expect(registry.hasActive('poll'), isTrue);

    registry.cancel('poll');
    expect(registry.hasActive('poll'), isFalse);
    clock.elapse(const Duration(seconds: 6));
    expect(count, 2);
  });

  test('cancelPrefix removes only matching keys', () {
    final List<String> fired = <String>[];

    registry.schedule(
      'typing:dm:1',
      const Duration(seconds: 1),
      () => fired.add('dm:1'),
    );
    registry.schedule(
      'typing:dm:2',
      const Duration(seconds: 1),
      () => fired.add('dm:2'),
    );
    registry.schedule(
      'cache',
      const Duration(seconds: 1),
      () => fired.add('cache'),
    );

    registry.cancelPrefix('typing:');
    expect(registry.hasActive('typing:dm:1'), isFalse);
    expect(registry.hasActive('typing:dm:2'), isFalse);
    expect(registry.hasActive('cache'), isTrue);

    clock.elapse(const Duration(seconds: 1));
    expect(fired, <String>['cache']);
  });

  test('cancelAll stops one-shot and periodic timers', () {
    int calls = 0;
    registry.schedule('once', const Duration(seconds: 1), () => calls++);
    registry.schedulePeriodic(
      'tick',
      const Duration(seconds: 1),
      () => calls++,
    );

    registry.cancelAll();
    expect(registry.hasActive('once'), isFalse);
    expect(registry.hasActive('tick'), isFalse);

    clock.elapse(const Duration(seconds: 5));
    expect(calls, 0);
  });

  test('dispose cancels active timers and ignores future schedules', () {
    int calls = 0;
    registry.schedule('before', const Duration(seconds: 1), () => calls++);

    registry.dispose();
    registry.schedule('after', const Duration(seconds: 1), () => calls++);
    registry.schedulePeriodic(
      'after-p',
      const Duration(seconds: 1),
      () => calls++,
    );

    expect(registry.hasActive('before'), isFalse);
    expect(registry.hasActive('after'), isFalse);
    expect(registry.hasActive('after-p'), isFalse);

    clock.elapse(const Duration(seconds: 5));
    expect(calls, 0);
  });

  test('synchronous fake timer callback leaves no stale active entry', () {
    int calls = 0;
    final TimerRegistry syncRegistry = TimerRegistry(
      timerFactory:
          (
            Duration duration,
            void Function() callback, {
            bool periodic = false,
          }) {
            final _FakeTimer timer = _FakeTimer(
              due: Duration.zero,
              period: duration,
              periodic: periodic,
              callback: callback,
            )..fire();
            return timer;
          },
    );
    addTearDown(syncRegistry.dispose);

    syncRegistry.schedule('now', Duration.zero, () => calls++);
    expect(calls, 1);
    expect(syncRegistry.hasActive('now'), isFalse);
  });

  test(
    'synchronous schedulePeriodic callback disposing registry cancels timer',
    () {
      late TimerRegistry syncRegistry;
      _FakeTimer? created;
      int calls = 0;
      syncRegistry = TimerRegistry(
        timerFactory:
            (
              Duration duration,
              void Function() callback, {
              bool periodic = false,
            }) {
              final _FakeTimer timer = _FakeTimer(
                due: Duration.zero,
                period: duration,
                periodic: periodic,
                callback: callback,
              );
              created = timer;
              timer.fire();
              return timer;
            },
      );

      syncRegistry.schedulePeriodic('tick', const Duration(seconds: 1), () {
        calls++;
        syncRegistry.dispose();
      });

      expect(calls, 1);
      expect(created?.isActive, isFalse);
      expect(syncRegistry.hasActive('tick'), isFalse);
    },
  );
}
