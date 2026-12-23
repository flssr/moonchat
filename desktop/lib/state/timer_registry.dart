// The implementation lives in util/timer_registry.dart so state/, dispatch/
// and ui/ all depend downward on a layer-neutral path; this re-export keeps
// the imports pinned to state/timer_registry.dart (two test files) resolving.
export '../util/timer_registry.dart';
