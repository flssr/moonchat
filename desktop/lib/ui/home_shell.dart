import 'package:flutter/material.dart';

import '../video_call.dart';
import '../api/models.dart';
import '../call_sounds.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import '../update_channel.dart';
import 'account_view.dart';
import 'blocklist_dialog.dart';
import 'confirm_dialog.dart';
import 'connection_banner.dart';
import 'contacts_view.dart';
import 'delete_account_dialog.dart';
import 'guide.dart';
import 'messages_view.dart';
import 'profile_editor.dart';
import 'profile_panel.dart';
import 'settings_dialog.dart';
import 'widgets.dart';

/// 客户端外壳：56 导航 + 各视图自己的列表 / 内容 / 信息栏。
/// 当前视图与当前会话都在 `AppState` 里，这里只负责布局与窄屏的列表开关。
class HomeShell extends StatefulWidget {
  const HomeShell({
    super.key,
    required this.state,
    required this.onToggleTheme,
    required this.brightness,
    required this.textScale,
    required this.themeMode,
    required this.onThemeModeChanged,
    required this.onLanguageChanged,
    required this.onTextScaleChanged,
    this.notifyOnMessage = true,
    this.onNotifyChanged,
    this.messageSound = 'bounce',
    this.onMessageSoundChanged,
    this.videoCall = const VideoCallLauncher(),
    this.messageSoundVolume = 100,
    this.onMessageSoundVolumeChanged,
    this.update,
    this.startGuide = false,
    this.onGuideClosed,
  });

  final AppState state;
  final ValueChanged<Brightness> onToggleTheme;
  final Brightness brightness;
  final double textScale;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final ValueChanged<String> onLanguageChanged;
  final ValueChanged<double> onTextScaleChanged;
  final bool notifyOnMessage;
  final ValueChanged<bool>? onNotifyChanged;
  final String messageSound;
  final ValueChanged<String>? onMessageSoundChanged;
  final VideoCallLauncher videoCall;
  final int messageSoundVolume;
  final ValueChanged<int>? onMessageSoundVolumeChanged;

  /// 仅桌面壳提供；Web 为 null，设置里不显示版本与更新。
  final AppUpdate? update;

  /// Opens the first-run guide as soon as the shell appears.
  final bool startGuide;
  final VoidCallback? onGuideClosed;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  /// 窄屏下会话列表是否展开；null 表示按「有没有选中会话」自动决定。
  bool? _listOpen;
  String? _lastActiveKey;

  late bool _guideOpen = widget.startGuide;
  final GuideAnchors _anchors = GuideAnchors();

  void _closeGuide() {
    setState(() => _guideOpen = false);
    widget.onGuideClosed?.call();
  }

  Future<void> _confirmLogout(BuildContext context, AppState state) async {
    final bool confirmed = await confirmMoonAction(
      context,
      title: context.tr('退出登录'),
      body: context.tr('确认退出当前账号？'),
      confirmLabel: context.tr('退出登录'),
    );
    if (confirmed && mounted) {
      state.logout();
    }
  }

  @override
  Widget build(BuildContext context) {
    // 外壳自己监听状态：视图切换、资料页开关都靠它重建，不依赖外层有没有 AnimatedBuilder。
    return ListenableBuilder(
      listenable: widget.state,
      builder: (BuildContext context, Widget? _) => _buildShell(context),
    );
  }

  Widget _buildShell(BuildContext context) {
    final MoonPalette p = context.moon;
    final AppState state = widget.state;
    return Scaffold(
      backgroundColor: p.bg,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (BuildContext context, BoxConstraints c) {
            // 断点按整个客户端宽度判定（`docs/truth/frontend/design.md` 的容器查询对象是 .app），
            // 联系人与账号页也复用同一个 narrow，避免各自再按「扣掉导航栏后的宽度」量一次。
            final bool narrow = c.maxWidth <= MoonBreakpoints.hideList;
            final bool showInfo = c.maxWidth > MoonBreakpoints.hideInfo;
            // 选中/清空会话后回到自动模式，否则窄屏会卡在「列表 + 被挤扁的消息区」。
            if (state.activeConversationKey != _lastActiveKey) {
              _lastActiveKey = state.activeConversationKey;
              _listOpen = null;
            }
            // 没有选中会话时列表就是唯一可用的导航，不能再被收起；选中后才允许手动开合。
            final bool listVisible =
                !narrow ||
                state.activeConversationKey == null ||
                (_listOpen ?? false);

            final Widget body = switch (state.view) {
              'contacts' => ContactsView(
                key: ValueKey<String>('contacts-${state.account?.accountId}'),
                state: state,
                narrow: narrow,
              ),
              'account' => AccountView(
                key: ValueKey<String>('account-${state.account?.accountId}'),
                state: state,
                narrow: narrow,
              ),
              _ => MessagesView(
                // 切号要重建输入框与草稿控制器，不能把上一个账号的草稿带过来。
                key: ValueKey<String>('messages-${state.account?.accountId}'),
                state: state,
                showInfo: showInfo,
                showList: listVisible,
                onToggleList: narrow
                    ? () => setState(() => _listOpen = !listVisible)
                    : null,
              ),
            };

            return Stack(
              children: <Widget>[
                ExcludeFocus(
                  excluding: _guideOpen,
                  child: Row(
                    children: <Widget>[
                      _NavRail(
                        anchors: _anchors,
                        view: state.view,
                        account: state.account,
                        avatar: state.account == null
                            ? null
                            : state.avatarOf(state.account!.accountId),
                        onOpenProfile: () => showProfileEditor(context, state),
                        onOpenSettings: () => showSettingsDialog(
                          context,
                          textScale: widget.textScale,
                          themeMode: widget.themeMode,
                          onThemeModeChanged: widget.onThemeModeChanged,
                          onTextScaleChanged: widget.onTextScaleChanged,
                          onLanguageChanged: widget.onLanguageChanged,
                          notifyOnMessage: widget.notifyOnMessage,
                          onNotifyChanged: widget.onNotifyChanged,
                          messageSound: widget.messageSound,
                          onMessageSoundChanged: widget.onMessageSoundChanged,
                          messageSoundVolume: widget.messageSoundVolume,
                          onMessageSoundVolumeChanged:
                              widget.onMessageSoundVolumeChanged,
                          callSounds: CallSoundsFile.ofProgram(
                            widget.videoCall,
                          ),
                          onOpenBlocklist: () =>
                              showBlocklistDialog(context, state),
                          onLoadImageCacheSize: state.imageCacheBytes,
                          onClearImageCache: state.clearImageCache,
                          onDeleteAccount: state.account?.isAgent == true
                              ? null
                              : () => showDeleteAccountDialog(context, state),
                          update: widget.update,
                          onShowGuide: () => setState(() => _guideOpen = true),
                        ),
                        onSelect: state.showView,
                        pendingCount: state.pending.length,
                        unreadCount:
                            state.totalUnread + state.totalPendingJoinRequests,
                        brightness: widget.brightness,
                        onToggleTheme: widget.onToggleTheme,
                        onLogout: () => _confirmLogout(context, state),
                      ),
                      Expanded(
                        child: Column(
                          children: <Widget>[
                            ConnectionBanner(state: state),
                            Expanded(child: body),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                // 资料页是覆盖层，不改变左侧选中项（`docs/truth/frontend/README.md`）。
                if (state.profileAccountId != null)
                  ProfileOverlay(state: state),
                if (_guideOpen)
                  GuideOverlay(
                    anchors: _anchors,
                    onShowView: state.showView,
                    onClose: _closeGuide,
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _NavRail extends StatelessWidget {
  const _NavRail({
    required this.anchors,
    required this.view,
    required this.account,
    required this.avatar,
    required this.onOpenProfile,
    required this.onOpenSettings,
    required this.onSelect,
    required this.pendingCount,
    required this.unreadCount,
    required this.brightness,
    required this.onToggleTheme,
    required this.onLogout,
  });

  final GuideAnchors anchors;
  final String view;
  final Account? account;
  final String? avatar;
  final VoidCallback onOpenProfile;
  final VoidCallback onOpenSettings;
  final ValueChanged<String> onSelect;
  final int pendingCount;
  final int unreadCount;
  final Brightness brightness;
  final ValueChanged<Brightness> onToggleTheme;
  final VoidCallback onLogout;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Container(
      width: 56,
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(right: BorderSide(color: p.line)),
      ),
      child: Column(
        children: <Widget>[
          const SizedBox(height: 8),
          Tooltip(
            key: anchors.profile,
            message: context.tr('个人资料'),
            child: InkWell(
              onTap: onOpenProfile,
              child: SizedBox(
                width: 56,
                height: 44,
                child: Center(
                  child: MoonAvatar(
                    name: account?.displayName ?? '',
                    seed: account?.accountId ?? 0,
                    avatar: avatar,
                    size: 28,
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: 8),
          _RailButton(
            key: anchors.messages,
            icon: Icons.chat_bubble_outline,
            label: context.tr('消息'),
            selected: view == 'messages',
            badge: unreadCount,
            onTap: () => onSelect('messages'),
          ),
          _RailButton(
            key: anchors.contacts,
            icon: Icons.people_outline,
            label: context.tr('联系人'),
            selected: view == 'contacts',
            badge: pendingCount,
            onTap: () => onSelect('contacts'),
          ),
          _RailButton(
            key: anchors.account,
            icon: Icons.person_outline,
            label: context.tr('账号'),
            selected: view == 'account',
            onTap: () => onSelect('account'),
          ),
          const Spacer(),
          _RailButton(
            key: anchors.settings,
            icon: Icons.settings_outlined,
            label: context.tr('设置'),
            selected: false,
            onTap: onOpenSettings,
          ),
          _RailButton(
            icon: brightness == Brightness.dark
                ? Icons.light_mode_outlined
                : Icons.dark_mode_outlined,
            label: context.tr(brightness == Brightness.dark ? '切到亮色' : '切到暗色'),
            selected: false,
            onTap: () => onToggleTheme(brightness),
          ),
          _RailButton(
            icon: Icons.logout,
            label: context.tr('退出登录'),
            selected: false,
            onTap: onLogout,
          ),
          const SizedBox(height: 12),
        ],
      ),
    );
  }
}

class _RailButton extends StatelessWidget {
  const _RailButton({
    super.key,
    required this.icon,
    required this.label,
    required this.selected,
    required this.onTap,
    this.badge = 0,
  });

  final IconData icon;
  final String label;
  final bool selected;
  final VoidCallback onTap;
  final int badge;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Tooltip(
      message: label,
      child: InkWell(
        onTap: onTap,
        child: Container(
          width: 56,
          height: 44,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(
                color: selected ? p.ink : Colors.transparent,
                width: 2,
              ),
            ),
          ),
          child: Stack(
            clipBehavior: Clip.none,
            children: <Widget>[
              Icon(icon, size: 19, color: selected ? p.ink : p.ink3),
              if (badge > 0)
                Positioned(
                  right: -6,
                  top: -4,
                  child: Container(
                    height: 14,
                    constraints: const BoxConstraints(minWidth: 14),
                    padding: const EdgeInsets.symmetric(horizontal: 3),
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: p.accent,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      badge > 9 ? '9+' : '$badge',
                      style: TextStyle(fontSize: 9, color: p.accentInk),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
