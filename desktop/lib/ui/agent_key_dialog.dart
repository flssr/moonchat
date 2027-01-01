import 'package:flutter/material.dart';

import '../api/models.dart';
import '../captcha/captcha_challenge.dart';
import '../i18n/context_tr.dart';
import '../theme.dart';
import 'confirm_dialog.dart';
import 'widgets.dart';

/// Public website download section for Jadekaninchen pairing.
const String kJadekaninchenDownloadsUrl = String.fromEnvironment(
  'MONDCHAT_DOWNLOADS_URL',
  defaultValue: 'https://mondchat.com/#downloads',
);

/// Non-dismissible dialog for displaying a newly created agent's one-time key.
/// Closing before copying requires an explicit second confirmation so keys are
/// never lost to accidental clicks.
Future<void> showAgentKeyDialog(
  BuildContext context, {
  required CreatedAgent created,
  BrowserLauncher? openUrl,
}) {
  return showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (BuildContext context) =>
        _AgentKeyDialog(created: created, openUrl: openUrl ?? openExternalUrl),
  );
}

class _AgentKeyDialog extends StatefulWidget {
  const _AgentKeyDialog({required this.created, required this.openUrl});

  final CreatedAgent created;
  final BrowserLauncher openUrl;

  @override
  State<_AgentKeyDialog> createState() => _AgentKeyDialogState();
}

class _AgentKeyDialogState extends State<_AgentKeyDialog> {
  bool _copied = false;

  Future<void> _copy() async {
    await copyText(context, widget.created.accountKey, context.tr('密钥已复制'));
    if (mounted) {
      setState(() => _copied = true);
    }
  }

  Future<void> _openDownloads() async {
    try {
      await widget.openUrl(Uri.parse(kJadekaninchenDownloadsUrl));
    } catch (_) {
      if (!mounted) {
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            context.tr('无法打开浏览器，请手动访问官网下载区'),
            style: TextStyle(color: context.moon.ink),
          ),
          backgroundColor: context.moon.surface,
        ),
      );
    }
  }

  Future<void> _requestClose() async {
    if (_copied) {
      Navigator.of(context).pop();
      return;
    }
    final bool confirmed = await confirmMoonAction(
      context,
      title: context.tr('尚未复制密钥'),
      body: context.tr('尚未复制密钥，关闭后无法再次查看，确定关闭？'),
      confirmLabel: context.tr('确认关闭'),
    );
    if (confirmed && mounted) {
      Navigator.of(context).pop();
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return PopScope(
      canPop: false,
      child: AlertDialog(
        backgroundColor: p.surface,
        title: Text(
          context.tr('账号密钥（只显示一次）'),
          style: TextStyle(fontSize: 16, color: p.accent),
        ),
        content: SizedBox(
          width: 440,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(
                widget.created.displayName,
                style: TextStyle(
                  fontSize: 14,
                  fontWeight: FontWeight.w600,
                  color: p.ink,
                ),
              ),
              const SizedBox(height: 10),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: p.bg,
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: p.lineStrong),
                ),
                child: SelectableText(
                  widget.created.accountKey,
                  style: TextStyle(
                    fontSize: 12,
                    height: 1.5,
                    color: p.ink,
                    fontFamilyFallback: kMonoFallback,
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Text(
                context.tr(
                  '复制密钥后：① 打开玉兔（Jadekaninchen）粘贴并完成 AI 引擎握手验证；② 回到 MondChat 给这个 Agent 发第一条私聊消息，收到真实回复才算配对可用。离开后无法再次查看。',
                ),
                style: TextStyle(fontSize: 12, height: 1.6, color: p.ink2),
              ),
              const SizedBox(height: 12),
              MoonButton(
                label: context.tr('下载玉兔客户端'),
                icon: Icons.open_in_new,
                kind: MoonButtonKind.text,
                small: true,
                onPressed: _openDownloads,
              ),
            ],
          ),
        ),
        actions: <Widget>[
          MoonButton(
            label: context.tr(_copied ? '已复制' : '复制密钥'),
            icon: _copied ? Icons.check : Icons.copy_outlined,
            kind: _copied ? MoonButtonKind.secondary : MoonButtonKind.primary,
            small: true,
            onPressed: _copy,
          ),
          MoonButton(
            label: context.tr('我知道了'),
            kind: MoonButtonKind.text,
            small: true,
            onPressed: _requestClose,
          ),
        ],
      ),
    );
  }
}
