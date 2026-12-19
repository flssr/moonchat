import 'dart:async';

typedef TimerFactory = Timer Function(
  Duration duration,
  void Function() callback, {
  bool periodic,
});

Timer _defaultTimerFactory(
  Duration duration,
  void Function() callback, {
  bool periodic = false,
}) => periodic
    ? Timer.periodic(duration, (Timer _) => callback())
    : Timer(duration, callback);

/// Owns keyed timers so state holders can replace, prefix-cancel, and dispose
/// them without leaking handles.
class TimerRegistry {
  TimerRegistry({TimerFactory? timerFactory})
    : _timerFactory = timerFactory ?? _defaultTimerFactory;

  final TimerFactory _timerFactory;
  final Map<String, Timer> _timers = <String, Timer>{};
  bool _disposed = false;

  void schedule(String key, Duration duration, void Function() callback) {
    if (_disposed) {
      return;
    }
    cancel(key);
    bool fired = false;
    Timer? created;
    created = _timerFactory(duration, () {
      fired = true;
      if (_disposed) {
        return;
      }
      if (created != null && identical(_timers[key], created)) {
        _timers.remove(key);
      }
      callback();
    }, periodic: false);
    if (!fired && created.isActive) {
      _timers[key] = created;
    }
  }

  void schedulePeriodic(
    String key,
    Duration duration,
    void Function() callback,
  ) {
    if (_disposed) {
      return;
    }
    cancel(key);
    final Timer timer = _timerFactory(duration, () {
      if (_disposed) {
        return;
      }
      callback();
    }, periodic: true);
    if (_disposed) {
      timer.cancel();
      return;
    }
    if (timer.isActive) {
      _timers[key] = timer;
    }
  }

  void cancel(String key) {
    _timers.remove(key)?.cancel();
  }

  void cancelPrefix(String prefix) {
    final List<String> matches = _timers.keys
        .where((String key) => key.startsWith(prefix))
        .toList(growable: false);
    for (final String key in matches) {
      cancel(key);
    }
  }

  void cancelAll() {
    if (_timers.isEmpty) {
      return;
    }
    final List<Timer> active = _timers.values.toList(growable: false);
    _timers.clear();
    for (final Timer timer in active) {
      timer.cancel();
    }
  }

  bool hasActive(String key) => _timers[key]?.isActive ?? false;

  void dispose() {
    if (_disposed) {
      return;
    }
    _disposed = true;
    cancelAll();
  }
}
