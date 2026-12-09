import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/sticker_cache.dart';
import 'package:mondchat/storage.dart';

void main() {
  late Directory dir;

  setUp(() {
    dir = Directory.systemTemp.createTempSync('mondchat-desktop-test');
  });

  tearDown(() {
    if (dir.existsSync()) {
      dir.deleteSync(recursive: true);
    }
  });

  test('设置与头像写入本机文件后重新读取', () {
    final DesktopSettingsStore store = DesktopSettingsStore(dir: dir);
    store.save(const MoonSettings(
      textScale: 1.12,
      languageCode: 'en',
      themeMode: ThemeMode.dark,
    ));
    store.saveAvatars(<int, String>{7: 'avatars/builtin/human-1.webp'});

    final DesktopSettingsStore reopened = DesktopSettingsStore(dir: dir);
    final MoonSettings settings = reopened.load();
    expect(settings.textScale, 1.12);
    expect(settings.languageCode, 'en');
    expect(settings.themeMode, ThemeMode.dark);
    expect(reopened.loadAvatars(), <int, String>{
      7: 'avatars/builtin/human-1.webp',
    });
  });

  test('会话缓存写入本机文件后重新读取', () {
    final DesktopMessageCacheStore store = DesktopMessageCacheStore(dir: dir);
    store.save(1, <String, dynamic>{
      'active': 'dm:2',
      'messages': <String, dynamic>{
        'dm:2': <Map<String, dynamic>>[
          <String, dynamic>{'text': '缓存这条', 'sent_at': '2026-11-16T20:00:00Z'},
        ],
      },
    });

    final DesktopMessageCacheStore reopened = DesktopMessageCacheStore(dir: dir);
    final Map<String, dynamic>? data = reopened.load(1);
    expect(data?['active'], 'dm:2');
    expect((data?['messages'] as Map<String, dynamic>)['dm:2'], hasLength(1));

    reopened.clear(1);
    expect(DesktopMessageCacheStore(dir: dir).load(1), isNull);
  });

  test('本机文件里的未知头像 key 当作没选过，旧内置短名自动升级为标准 key', () {
    File('${dir.path}\\avatars.json').writeAsStringSync(
      '{"7":"female_01","8":"not_an_avatar"}',
    );
    final DesktopSettingsStore store = DesktopSettingsStore(dir: dir);
    expect(store.loadAvatars(), <int, String>{
      7: 'avatars/builtin/human-1.webp',
    });
  });

  test('登录态保存、恢复与清除', () {
    final DesktopSessionStore store = DesktopSessionStore(dir: dir);
    store.save(const StoredSession(token: 'jwt', accountId: 7));

    final DesktopSessionStore reopened = DesktopSessionStore(dir: dir);
    expect(reopened.load()?.token, 'jwt');
    expect(reopened.load()?.accountId, 7);

    reopened.clear();
    expect(DesktopSessionStore(dir: dir).load(), isNull);
  });

  test('表情包本地元数据与图片磁盘缓存的持久化与清空', () {
    final DesktopStickerCacheStore store = DesktopStickerCacheStore(dir: dir);
    const String stickerId = '11111111-2222-3333-4444-555555555555';
    store.save(
      1,
      StickerCacheSnapshot(
        etag: '"sp-1"',
        packs: <StickerPack>[
          StickerPack(
            packId: 3,
            name: '本地包',
            createdAt: DateTime.utc(2026, 12, 9),
            stickers: <Sticker>[
              Sticker(
                stickerId: stickerId,
                contentType: 'image/webp',
                sizeBytes: 4,
                createdAt: DateTime.utc(2026, 12, 9),
              ),
            ],
          ),
        ],
      ),
    );

    final DesktopStickerCacheStore reopened = DesktopStickerCacheStore(dir: dir);
    final StickerCacheSnapshot? loaded = reopened.load(1);
    expect(loaded?.etag, '"sp-1"');
    expect(loaded?.packs.single.name, '本地包');
    expect(loaded?.packs.single.stickers.single.stickerId, stickerId);

    reopened.clearAll();
    expect(DesktopStickerCacheStore(dir: dir).load(1), isNull);

    final DesktopStickerImageCache imgCache = DesktopStickerImageCache(dir: dir);
    imgCache.writeSync(stickerId, Uint8List.fromList(<int>[1, 2, 3, 4]));
    expect(imgCache.readSync(stickerId), orderedEquals(<int>[1, 2, 3, 4]));
    // 非法文件名（路径穿越）被拒绝
    imgCache.writeSync('../escape', Uint8List.fromList(<int>[9]));
    expect(imgCache.readSync('../escape'), isNull);

    imgCache.clearAll();
    expect(imgCache.readSync(stickerId), isNull);
  });
}
