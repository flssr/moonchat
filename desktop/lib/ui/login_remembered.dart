import 'package:flutter/material.dart';

import '../account_id.dart';
import '../i18n/context_tr.dart';
import '../i18n/moon_strings.dart';
import '../session/session_store.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'widgets.dart';

/// Shared login header with brand mark, theme toggle, and language picker.
class LoginBrandHeader extends StatelessWidget {
  const LoginBrandHeader({
    super.key,
    required this.dark,
    required this.languageCode,
    required this.onToggleTheme,
    this.onLanguageChanged,
  });

  final bool dark;
  final String languageCode;
  final VoidCallback onToggleTheme;
  final ValueChanged<String>? onLanguageChanged;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = dark ? MoonPalette.dark : MoonPalette.light;
    return Row(
      children: <Widget>[
        ClipRRect(
          borderRadius: BorderRadius.circular(7),
          child: Image.asset(
            'assets/mondchat-logo.png',
            width: 30,
            height: 30,
            filterQuality: FilterQuality.high,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              'MondChat',
              style: TextStyle(
                fontSize: 30,
                fontWeight: FontWeight.w400,
                letterSpacing: -0.8,
                color: p.ink,
              ),
            ),
          ),
        ),
        IconButton(
          tooltip: context.tr(dark ? '切到亮色' : '切到暗色'),
          visualDensity: VisualDensity.compact,
          onPressed: onToggleTheme,
          icon: Icon(
            dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined,
            size: 18,
            color: p.ink3,
          ),
        ),
        PopupMenuButton<String>(
          tooltip: context.tr('语言'),
          initialValue: languageCode,
          onSelected: onLanguageChanged,
          itemBuilder: (BuildContext context) => <PopupMenuEntry<String>>[
            for (final (String code, String label) in kMoonLanguages)
              PopupMenuItem<String>(
                value: code,
                child: Text(label, style: const TextStyle(fontSize: 13)),
              ),
          ],
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                Icon(Icons.language, size: 18, color: p.ink3),
                const SizedBox(width: 4),
                Text(
                  languageCode.toUpperCase(),
                  style: TextStyle(fontSize: 11, color: p.ink3),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// Quick sign-in card shown when a remembered session exists on disk.
class LoginRememberedPane extends StatelessWidget {
  const LoginRememberedPane({
    super.key,
    required this.state,
    required this.saved,
    required this.dark,
    required this.languageCode,
    required this.quote,
    required this.restoring,
    required this.onToggleTheme,
    required this.onRestore,
    required this.onSwitchAccount,
    this.onLanguageChanged,
  });

  final AppState state;
  final StoredSession saved;
  final bool dark;
  final String languageCode;
  final Widget quote;
  final bool restoring;
  final VoidCallback onToggleTheme;
  final VoidCallback onRestore;
  final VoidCallback onSwitchAccount;
  final ValueChanged<String>? onLanguageChanged;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = dark ? MoonPalette.dark : MoonPalette.light;
    final String name =
        saved.displayName ?? '#${shortAccountId(saved.accountId)}';
    final String? error = state.restoreError ?? state.logoutReason;
    return Theme(
      data: buildMoonTheme(dark ? Brightness.dark : Brightness.light),
      child: Container(
        color: p.surface,
        padding: const EdgeInsets.fromLTRB(44, 40, 44, 32),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            LoginBrandHeader(
              dark: dark,
              languageCode: languageCode,
              onToggleTheme: onToggleTheme,
              onLanguageChanged: onLanguageChanged,
            ),
            const SizedBox(height: 18),
            quote,
            const SizedBox(height: 24),
            Row(
              children: <Widget>[
                MoonAvatar(
                  name: name,
                  seed: saved.accountId,
                  avatar: state.avatarOf(saved.accountId),
                  size: 56,
                ),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(
                        name,
                        style: TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w600,
                          color: p.ink,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '#${shortAccountId(saved.accountId)}',
                        style: TextStyle(fontSize: 12, color: p.ink3),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 28),
            MoonButton(
              label: context.tr('登录'),
              onPressed: onRestore,
              busy: restoring,
            ),
            if (error != null) ...<Widget>[
              const SizedBox(height: 10),
              Text(
                context.tr(error),
                style: TextStyle(fontSize: 12, color: p.accent),
              ),
            ],
            const SizedBox(height: 8),
            MoonButton(
              label: context.tr('切换账号'),
              kind: MoonButtonKind.text,
              onPressed: onSwitchAccount,
            ),
          ],
        ),
      ),
    );
  }
}
