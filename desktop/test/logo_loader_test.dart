import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/widgets.dart';

Widget _host(Widget child) => MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      home: Center(child: child),
    );

void main() {
  testWidgets('加载动画放着 logo 图标与环绕弧', (WidgetTester tester) async {
    await tester.pumpWidget(_host(const MoonLogoLoader(size: 52)));

    expect(
      find.descendant(
        of: find.byType(MoonLogoLoader),
        matching: find.byType(Image),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byType(MoonLogoLoader),
        matching: find.byType(CustomPaint),
      ),
      findsOneWidget,
    );

    // 弧线在循环转动：推进两个周期不应抛错，也不应停。
    await tester.pump(const Duration(milliseconds: 700));
    await tester.pump(const Duration(milliseconds: 700));
    expect(tester.takeException(), isNull);
  });

  testWidgets('减少动态时退化为静态图标', (WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildMoonTheme(Brightness.light),
        home: const MediaQuery(
          data: MediaQueryData(disableAnimations: true),
          child: Center(child: MoonLogoLoader(size: 52)),
        ),
      ),
    );

    expect(
      find.descendant(
        of: find.byType(MoonLogoLoader),
        matching: find.byType(Image),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byType(MoonLogoLoader),
        matching: find.byType(CustomPaint),
      ),
      findsNothing,
    );
    // 控制器没有空转，pumpAndSettle 能正常结束。
    await tester.pumpAndSettle();
  });
}
