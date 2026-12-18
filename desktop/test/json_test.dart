import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/json.dart';

void main() {
  test('asJsonMap returns decoded maps and null for non-maps', () {
    final Object? decoded = jsonDecode('{"k":1}');
    expect(asJsonMap(decoded), <String, Object?>{'k': 1});
    expect(asJsonMap(<String, Object?>{'a': 'b'}), <String, Object?>{'a': 'b'});
    for (final Object? invalid in <Object?>[null, 'str', 42, <Object?>[]]) {
      expect(asJsonMap(invalid), isNull);
    }
  });

  test('asJsonList returns decoded lists and empty for non-lists', () {
    final Object? decoded = jsonDecode('[1,"two"]');
    expect(asJsonList(decoded), <Object?>[1, 'two']);
    expect(asJsonList(<Object?>['x']), <Object?>['x']);
    for (final Object? invalid in <Object?>[
      null,
      'str',
      42,
      <String, Object?>{},
    ]) {
      expect(asJsonList(invalid), isEmpty);
    }
  });

  test('jsonMapList accepts null and decoded object arrays', () {
    expect(jsonMapList(null), isEmpty);
    final Object? decoded = jsonDecode('[{"id":1},{"id":2}]');
    expect(jsonMapList(decoded), <JsonMap>[
      <String, Object?>{'id': 1},
      <String, Object?>{'id': 2},
    ]);
  });

  test('jsonMapList throws TypeError on malformed containers or items', () {
    expect(() => jsonMapList('not-a-list'), throwsA(isA<TypeError>()));
    expect(
      () => jsonMapList(jsonDecode('[1,2]')).toList(),
      throwsA(isA<TypeError>()),
    );
  });
}
