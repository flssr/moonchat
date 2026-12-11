import 'package:flutter/material.dart';

import 'i18n/context_tr.dart';
import 'theme.dart';

/// 空会话区与联系人未选人时共用的问候语：按本地时间分五档，和昵称拼成一句。
String greetingKeyFor(DateTime now) {
  final int hour = now.hour;
  if (hour >= 18 || hour < 6) {
    return '晚上好';
  }
  if (hour < 9) {
    return '早上好';
  }
  if (hour < 12) {
    return '上午好';
  }
  if (hour < 14) {
    return '中午好';
  }
  return '下午好';
}

/// 居中的「早上好，昵称」；消息页空会话与联系人详情共用同一个样式。
class MoonGreeting extends StatelessWidget {
  const MoonGreeting({super.key, required this.name});

  final String name;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Text(
          trArgs(context, '{g}，{name}', <String, String>{
            'g': context.tr(greetingKeyFor(DateTime.now())),
            'name': name,
          }),
          textAlign: TextAlign.center,
          style: TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.w500,
            color: context.moon.ink2,
          ),
        ),
      ),
    );
  }
}
