import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

class NavigationState extends Equatable {
  const NavigationState({
    this.view = 'messages',
    this.activeConversationKey,
    this.filter = 'dm',
    this.contactsTab = 'friends',
    this.selectedContactId,
    this.profileAccountId,
    this.pinned = const <String>{},
    this.hidden = const <String, int>{},
  });

  static const Object _unset = Object();

  final String view;
  final String? activeConversationKey;
  final String filter;
  final String contactsTab;
  final int? selectedContactId;
  final int? profileAccountId;
  final Set<String> pinned;
  final Map<String, int> hidden;

  NavigationState copyWith({
    String? view,
    Object? activeConversationKey = _unset,
    String? filter,
    String? contactsTab,
    Object? selectedContactId = _unset,
    Object? profileAccountId = _unset,
    Set<String>? pinned,
    Map<String, int>? hidden,
  }) => NavigationState(
    view: view ?? this.view,
    activeConversationKey: identical(activeConversationKey, _unset)
        ? this.activeConversationKey
        : activeConversationKey as String?,
    filter: filter ?? this.filter,
    contactsTab: contactsTab ?? this.contactsTab,
    selectedContactId: identical(selectedContactId, _unset)
        ? this.selectedContactId
        : selectedContactId as int?,
    profileAccountId: identical(profileAccountId, _unset)
        ? this.profileAccountId
        : profileAccountId as int?,
    pinned: pinned ?? this.pinned,
    hidden: hidden ?? this.hidden,
  );

  @override
  List<Object?> get props => <Object?>[
    view,
    activeConversationKey,
    filter,
    contactsTab,
    selectedContactId,
    profileAccountId,
    pinned,
    hidden,
  ];
}

/// Manages active view, conversation selection, list filters, profile drawer,
/// and per-account pinned/hidden conversation preferences.
class NavigationCubit extends Cubit<NavigationState> {
  NavigationCubit({this._onSilentState, this._onLoudState})
    : super(const NavigationState());

  final void Function(NavigationState state)? _onSilentState;
  final void Function()? _onLoudState;

  void _emitSilent(NavigationState next) {
    if (isClosed || next == state) {
      return;
    }
    _onSilentState?.call(next);
    emit(next);
  }

  void _emitLoud(NavigationState next) {
    if (isClosed || next == state) {
      return;
    }
    emit(next);
    _onLoudState?.call();
  }

  bool isPinned(String key) => state.pinned.contains(key);

  bool isHidden(String key, int latestSeq) {
    final int? seq = state.hidden[key];
    return seq != null && latestSeq <= seq;
  }

  void setView(String value, {bool silent = false}) {
    final NavigationState next = state.copyWith(view: value);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void setActiveConversationKey(String? value, {bool silent = false}) {
    final NavigationState next = state.copyWith(activeConversationKey: value);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void setFilter(String value, {bool silent = false}) {
    final NavigationState next = state.copyWith(filter: value);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void setContactsTab(String value, {bool silent = false}) {
    final NavigationState next = state.copyWith(contactsTab: value);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void setSelectedContact(int? id, {bool silent = false}) {
    final NavigationState next = state.copyWith(selectedContactId: id);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void openProfile(int id) => _emitLoud(state.copyWith(profileAccountId: id));

  void closeProfile() => _emitLoud(state.copyWith(profileAccountId: null));

  void setProfileAccountId(int? id, {bool silent = false}) {
    final NavigationState next = state.copyWith(profileAccountId: id);
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void togglePin(String key) {
    final Set<String> next = Set<String>.of(state.pinned);
    if (!next.remove(key)) {
      next.add(key);
    }
    _emitLoud(state.copyWith(pinned: Set<String>.unmodifiable(next)));
  }

  void hideConversation(String key, {required int latestSeq}) {
    final Map<String, int> nextHidden = Map<String, int>.of(state.hidden)
      ..[key] = latestSeq;
    _emitLoud(
      state.copyWith(
        hidden: Map<String, int>.unmodifiable(nextHidden),
        activeConversationKey: state.activeConversationKey == key
            ? null
            : state.activeConversationKey,
      ),
    );
  }

  void showView(String nextView) {
    // Re-tapping messages collapses the active thread back to the welcome pane.
    final bool collapseActive =
        nextView != 'messages' || state.view == 'messages';
    _emitLoud(
      state.copyWith(
        view: nextView,
        activeConversationKey: collapseActive
            ? null
            : state.activeConversationKey,
      ),
    );
  }

  bool selectConversation(String? key, {bool notify = true}) {
    final NavigationState next = state.copyWith(
      view: 'messages',
      activeConversationKey: key,
    );
    if (isClosed || next == state) {
      return false;
    }
    if (notify) {
      _emitLoud(next);
    } else {
      _emitSilent(next);
    }
    return true;
  }

  void restorePinnedAndHidden({
    Iterable<String>? pinned,
    Map<String, int>? hidden,
  }) {
    _emitSilent(
      state.copyWith(
        pinned: pinned == null
            ? state.pinned
            : Set<String>.unmodifiable(pinned),
        hidden: hidden == null
            ? state.hidden
            : Map<String, int>.unmodifiable(hidden),
      ),
    );
  }

  void clearPinnedAndHidden() {
    _emitSilent(
      state.copyWith(pinned: const <String>{}, hidden: const <String, int>{}),
    );
  }

  void reset({bool clearPreferences = false}) {
    _emitSilent(
      NavigationState(
        pinned: clearPreferences ? const <String>{} : state.pinned,
        hidden: clearPreferences ? const <String, int>{} : state.hidden,
      ),
    );
  }
}
