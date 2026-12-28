import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/update_channel.dart';
import 'package:mondchat/updater.dart';
import 'package:mondchat/updater_io.dart';

class _ScriptedTransport implements UpdateHttpTransport {
  _ScriptedTransport({required this.downloadHandler});

  final Future<UpdateStreamResponse> Function(Uri uri, String userAgent)
  downloadHandler;

  @override
  Future<({int statusCode, String body})> fetchText(
    Uri uri, {
    required String userAgent,
  }) {
    throw StateError('Unexpected fetchText: $uri');
  }

  @override
  Future<UpdateStreamResponse> openDownload(
    Uri uri, {
    required String userAgent,
  }) => downloadHandler(uri, userAgent);
}

String _sha256Hex(List<int> bytes) => sha256.convert(bytes).toString();

void main() {
  group('manifest parsing and compatibility', () {
    test('parses Schema v1 manifest and ignores unknown fields', () {
      const String raw = '''
\uFEFF{
  "schemaVersion": 1,
  "product": "mondchat",
  "channel": "stable",
  "version": "1.3.0",
  "build": 1003000,
  "publishedAt": "2026-12-28T00:00:00Z",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "size": 12345,
  "url": "https://github.com/flssr/moonchat/releases/download/mondchat-v1.3.0/MondChat-1.3.0-win-x64.zip",
  "installerUrl": "https://github.com/flssr/moonchat/releases/download/mondchat-v1.3.0/MondChat-Setup-1.3.0.exe",
  "installerSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "installerSize": 23456,
  "releaseNotesUrl": "https://github.com/flssr/moonchat/releases/tag/mondchat-v1.3.0",
  "futureField": {"ignored": true}
}
''';
      final UpdateManifest manifest = parseMondchatManifest(raw);
      expect(manifest.schemaVersion, 1);
      expect(manifest.product, 'mondchat');
      expect(manifest.channel, 'stable');
      expect(manifest.version, '1.3.0');
      expect(manifest.build, 1003000);
      expect(manifest.size, 12345);
      expect(manifest.installerSize, 23456);
    });

    test('parses legacy minimal manifest without installer fields', () {
      const String raw =
          '{"version":"1.2.6","build":42,"url":"https://github.com/flssr/moonchat/releases/download/x/app.zip","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}';
      final UpdateManifest manifest = parseMondchatManifest(raw);
      expect(manifest.version, '1.2.6');
      expect(manifest.build, 42);
      expect(manifest.installerUrl, isNull);
      final UpdateArtifact artifact = selectVerifiedArtifact(
        manifest,
        isInstalled: true,
      );
      expect(artifact.kind, UpdateArtifactKind.portableZip);
    });

    test('prefers installer for Inno installs and zip for portable installs', () {
      const UpdateManifest manifest = UpdateManifest(
        version: '1.3.0',
        build: 1003000,
        url: 'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
        sha256:
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        size: 100,
        installerUrl: 'https://github.com/flssr/moonchat/releases/download/x/MondChat-Setup.exe',
        installerSha256:
            'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        installerSize: 200,
      );
      expect(
        selectVerifiedArtifact(manifest, isInstalled: true).kind,
        UpdateArtifactKind.installerExe,
      );
      expect(
        selectVerifiedArtifact(manifest, isInstalled: false).kind,
        UpdateArtifactKind.portableZip,
      );
    });

    test('rejects manifest without valid sha256 or non-https url', () {
      const UpdateManifest missingSha = UpdateManifest(
        version: '1.3.0',
        build: 1003000,
        url: 'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
      );
      expect(
        () => selectVerifiedArtifact(missingSha, isInstalled: false),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.invalidManifest,
          ),
        ),
      );

      const UpdateManifest httpUrl = UpdateManifest(
        version: '1.3.0',
        build: 1003000,
        url:
            'http://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
        sha256:
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      );
      expect(
        () => selectVerifiedArtifact(httpUrl, isInstalled: false),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.insecureUrl,
          ),
        ),
      );
    });

    test('handles cross-channel stable/canary comparisons accurately', () {
      const UpdateManifest canaryManifest = UpdateManifest(
        version: '1.2.5-canary.15',
        build: 15,
      );
      expect(
        isUpdateAvailable(
          manifest: canaryManifest,
          currentBuild: 1002005,
          currentVersionText: '1.2.5',
          installedChannel: UpdateChannel.stable,
          targetChannel: UpdateChannel.canary,
        ),
        isTrue,
      );
      expect(
        isUpdateAvailable(
          manifest: canaryManifest,
          currentBuild: 15,
          currentVersionText: '1.2.5-canary.15',
          installedChannel: UpdateChannel.canary,
          targetChannel: UpdateChannel.canary,
        ),
        isFalse,
      );
    });
  });

  group('HTTPS, host allowlist and redirect safety', () {
    test(
      'rejects non-HTTPS redirect downgrades and protocol-relative hosts',
      () {
        final Uri base = Uri.parse(
          'https://github.com/flssr/moonchat/latest.json',
        );
        expect(
          resolveUpdateRedirectUri(
            base,
            'https://objects.githubusercontent.com/file.zip',
          ).toString(),
          'https://objects.githubusercontent.com/file.zip',
        );
        expect(
          resolveUpdateRedirectUri(base, '/cdn/file.zip').toString(),
          'https://github.com/cdn/file.zip',
        );
        expect(
          () => resolveUpdateRedirectUri(base, 'http://example.test/file.zip'),
          throwsA(
            isA<UpdateFailure>().having(
              (UpdateFailure e) => e.kind,
              'kind',
              UpdateErrorKind.insecureUrl,
            ),
          ),
        );
        expect(
          () => resolveUpdateRedirectUri(base, ''),
          throwsA(
            isA<UpdateFailure>().having(
              (UpdateFailure e) => e.kind,
              'kind',
              UpdateErrorKind.httpStatus,
            ),
          ),
        );
      },
    );

    test('allows trusted update download hosts', () {
      for (final String url in <String>[
        'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
        'https://objects.githubusercontent.com/file.zip',
        'https://release-assets.githubusercontent.com/file.zip',
      ]) {
        expect(validateUpdateUri(Uri.parse(url)).toString(), url);
      }
    });

    test('rejects https downloads on untrusted hosts', () {
      expect(
        () => validateUpdateUri(
          Uri.parse('https://evil.example.com/MondChat.zip'),
        ),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.insecureUrl,
          ),
        ),
      );
      const UpdateManifest manifest = UpdateManifest(
        version: '1.3.0',
        build: 1003000,
        url: 'https://evil.example.com/MondChat.zip',
        sha256:
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      );
      expect(
        () => selectVerifiedArtifact(manifest, isInstalled: false),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.insecureUrl,
          ),
        ),
      );
    });

    test('rejects redirects to untrusted hosts', () {
      final Uri base = Uri.parse(
        'https://github.com/flssr/moonchat/latest.json',
      );
      expect(
        () => resolveUpdateRedirectUri(
          base,
          'https://evil.example.com/MondChat.zip',
        ),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.insecureUrl,
          ),
        ),
      );
    });

    test('rejects update URLs and redirects containing userinfo', () {
      final Uri base = Uri.parse(
        'https://github.com/flssr/moonchat/latest.json',
      );
      for (final String url in <String>[
        'https://evil.example.com@github.com/flssr/moonchat/releases/download/x/MondChat.zip',
        'https://user:pass@github.com/flssr/moonchat/releases/download/x/MondChat.zip',
      ]) {
        expect(
          () => validateUpdateUri(Uri.parse(url)),
          throwsA(
            isA<UpdateFailure>().having(
              (UpdateFailure e) => e.kind,
              'kind',
              UpdateErrorKind.insecureUrl,
            ),
          ),
        );
        expect(
          () => resolveUpdateRedirectUri(base, url),
          throwsA(
            isA<UpdateFailure>().having(
              (UpdateFailure e) => e.kind,
              'kind',
              UpdateErrorKind.insecureUrl,
            ),
          ),
        );
      }
    });
  });

  group('in-app download, verification, progress, cancel and cleanup', () {
    late Directory tempDir;

    setUp(() {
      tempDir = Directory.systemTemp.createTempSync('mondchat-updater-test-');
    });

    tearDown(() {
      if (tempDir.existsSync()) {
        tempDir.deleteSync(recursive: true);
      }
    });

    test('rejects SHA-256 mismatch and removes partial file', () async {
      final List<int> bytes = utf8.encode('corrupted-zip-payload');
      final String wrongHash = _sha256Hex(utf8.encode('expected-good-payload'));
      final _ScriptedTransport transport = _ScriptedTransport(
        downloadHandler: (_, _) async => UpdateStreamResponse(
          statusCode: 200,
          contentLength: bytes.length,
          stream: Stream<List<int>>.fromIterable(<List<int>>[bytes]),
        ),
      );

      final Directory staging = Directory('${tempDir.path}/staging');
      await expectLater(
        () => downloadAndVerifyArtifact(
          transport: transport,
          artifact: UpdateArtifact(
            kind: UpdateArtifactKind.portableZip,
            url: 'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
            sha256: wrongHash,
            size: bytes.length,
          ),
          stagingDir: staging,
          fileName: 'MondChat.zip',
          userAgent: 'MondChat/1.0.0',
          cancelToken: UpdateCancelToken(),
          onProgress: (_, _) {},
          onVerifying: () {},
        ),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.hashMismatch,
          ),
        ),
      );
      expect(staging.listSync(), isEmpty);
    });

    test('rejects unexpected file size before installing', () async {
      final List<int> bytes = utf8.encode('short');
      final _ScriptedTransport transport = _ScriptedTransport(
        downloadHandler: (_, _) async => UpdateStreamResponse(
          statusCode: 200,
          contentLength: 999,
          stream: Stream<List<int>>.fromIterable(<List<int>>[bytes]),
        ),
      );
      final Directory staging = Directory('${tempDir.path}/staging');
      await expectLater(
        () => downloadAndVerifyArtifact(
          transport: transport,
          artifact: UpdateArtifact(
            kind: UpdateArtifactKind.portableZip,
            url: 'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
            sha256: _sha256Hex(bytes),
            size: 100,
          ),
          stagingDir: staging,
          fileName: 'MondChat.zip',
          userAgent: 'MondChat/1.0.0',
          cancelToken: UpdateCancelToken(),
          onProgress: (_, _) {},
          onVerifying: () {},
        ),
        throwsA(
          isA<UpdateFailure>().having(
            (UpdateFailure e) => e.kind,
            'kind',
            UpdateErrorKind.sizeMismatch,
          ),
        ),
      );
      expect(staging.listSync(), isEmpty);
    });

    test(
      'emits progress, supports mid-stream cancel, and deletes .part file',
      () async {
        final StreamController<List<int>> streamController =
            StreamController<List<int>>();
        final UpdateCancelToken cancelToken = UpdateCancelToken();
        final List<int> reportedBytes = <int>[];
        final Directory staging = Directory('${tempDir.path}/staging');

        final _ScriptedTransport transport = _ScriptedTransport(
          downloadHandler: (_, _) async => UpdateStreamResponse(
            statusCode: 200,
            contentLength: 100 * 1024,
            stream: streamController.stream,
            onAbort: () => unawaited(streamController.close()),
          ),
        );

        final Future<File> downloadFuture = downloadAndVerifyArtifact(
          transport: transport,
          artifact: UpdateArtifact(
            kind: UpdateArtifactKind.portableZip,
            url: 'https://github.com/flssr/moonchat/releases/download/x/MondChat.zip',
            sha256: _sha256Hex(List<int>.filled(100 * 1024, 7)),
            size: 100 * 1024,
          ),
          stagingDir: staging,
          fileName: 'MondChat.zip',
          userAgent: 'MondChat/1.0.0',
          cancelToken: cancelToken,
          onProgress: (int received, int? _) => reportedBytes.add(received),
          onVerifying: () {},
        );

        streamController.add(List<int>.filled(70 * 1024, 7));
        await Future<void>.delayed(const Duration(milliseconds: 20));
        cancelToken.cancel();

        await expectLater(
          downloadFuture,
          throwsA(
            isA<UpdateFailure>().having(
              (UpdateFailure e) => e.kind,
              'kind',
              UpdateErrorKind.cancelled,
            ),
          ),
        );
        expect(reportedBytes.any((int value) => value >= 70 * 1024), isTrue);
        expect(staging.listSync(), isEmpty);
      },
    );

    test(
      'full DesktopUpdate flow downloads, verifies, launches helper and exits',
      () async {
        final Directory appDir = Directory('${tempDir.path}/app')..createSync();
        final Directory updaterDir = Directory('${appDir.path}/updater')
          ..createSync();
        File('${updaterDir.path}/version.txt').writeAsStringSync('1.2.5');
        File('${updaterDir.path}/build.txt').writeAsStringSync('1002005');

        final List<int> payload = List<int>.generate(
          150 * 1024,
          (int i) => i % 251,
        );
        final String digest = _sha256Hex(payload);

        final HttpServer server = await HttpServer.bind(
          InternetAddress.loopbackIPv4,
          0,
        );
        addTearDown(server.close);
        server.listen((HttpRequest req) async {
          if (req.uri.path == '/latest.json') {
            req.response.statusCode = HttpStatus.ok;
            req.response.write(
              jsonEncode(<String, Object?>{
                'schemaVersion': 1,
                'product': 'mondchat',
                'channel': 'stable',
                'version': '1.3.0',
                'build': 1003000,
                'url': 'http://127.0.0.1:${server.port}/redirect-zip',
                'sha256': digest,
                'size': payload.length,
              }),
            );
          } else if (req.uri.path == '/redirect-zip') {
            req.response.statusCode = HttpStatus.found;
            req.response.headers.set(
              HttpHeaders.locationHeader,
              '/MondChat-1.3.0-win-x64.zip',
            );
          } else if (req.uri.path == '/MondChat-1.3.0-win-x64.zip') {
            req.response.statusCode = HttpStatus.ok;
            req.response.contentLength = payload.length;
            req.response.add(payload);
          } else {
            req.response.statusCode = HttpStatus.notFound;
          }
          await req.response.close();
        });

        File? launchedArtifact;
        UpdateArtifactKind? launchedKind;
        String? launchedSha;
        bool exitRequested = false;

        final DesktopUpdate updater = DesktopUpdate(
          appDir: appDir,
          feedUrlOverride: 'http://127.0.0.1:${server.port}/latest.json',
          allowInsecureForTesting: true,
          launchApplyHelper:
              ({
                required File scriptFile,
                required File stagedArtifact,
                required UpdateArtifactKind artifactKind,
                required String expectedSha256,
                required String targetVersion,
                required int targetBuild,
                required UpdateChannel targetChannel,
                required File resultFile,
                required Directory appDir,
              }) async {
                expect(scriptFile.existsSync(), isTrue);
                expect(stagedArtifact.existsSync(), isTrue);
                expect(targetVersion, '1.3.0');
                expect(targetBuild, 1003000);
                expect(targetChannel, UpdateChannel.stable);
                launchedArtifact = stagedArtifact;
                launchedKind = artifactKind;
                launchedSha = expectedSha256;
              },
          onRequestExit: () async {
            exitRequested = true;
          },
        );
        addTearDown(updater.dispose);

        final List<UpdateStage> stages = <UpdateStage>[];
        final StreamSubscription<UpdateState> sub = updater.states.listen(
          (UpdateState s) => stages.add(s.stage),
        );
        addTearDown(sub.cancel);

        final UpdateState checked = await updater.check();
        expect(checked.stage, UpdateStage.available);
        expect(checked.latestVersion, '1.3.0');

        await updater.startUpdate();

        expect(launchedKind, UpdateArtifactKind.portableZip);
        expect(launchedSha, digest);
        expect(launchedArtifact?.existsSync(), isTrue);
        expect(exitRequested, isTrue);
        expect(
          stages,
          containsAllInOrder(<UpdateStage>[
            UpdateStage.checking,
            UpdateStage.available,
            UpdateStage.downloading,
            UpdateStage.verifying,
            UpdateStage.installing,
            UpdateStage.readyToRestart,
          ]),
        );
      },
    );

    test('startup cleanup removes stale staging files and surfaces prior rollback error', () async {
      final Directory appDir = Directory('${tempDir.path}/app')..createSync();
      final Directory staging = Directory('${appDir.path}/updater/staging')
        ..createSync(recursive: true);
      File('${staging.path}/MondChat.zip.part').writeAsStringSync('half');
      Directory('${staging.path}/unpack-123').createSync();
      Directory('${staging.path}/backup-123').createSync();
      File('${staging.path}/apply-update-123.ps1').writeAsStringSync('# old');
      File('${staging.path}/last-result.json').writeAsStringSync(
        jsonEncode(<String, String>{
          'status': 'error',
          'code': 'apply_failed',
          'message': 'robocopy failed and rolled back',
        }),
      );

      final DesktopUpdate updater = DesktopUpdate(appDir: appDir);
      addTearDown(updater.dispose);

      await updater.cleanupStaleArtifacts();

      expect(File('${staging.path}/MondChat.zip.part').existsSync(), isFalse);
      expect(Directory('${staging.path}/unpack-123').existsSync(), isFalse);
      expect(Directory('${staging.path}/backup-123').existsSync(), isFalse);
      expect(
        File('${staging.path}/apply-update-123.ps1').existsSync(),
        isFalse,
      );
      expect(File('${staging.path}/last-result.json').existsSync(), isFalse);
      expect(updater.state.stage, UpdateStage.error);
      expect(updater.state.errorKind, UpdateErrorKind.applyFailed);
      expect(updater.state.canRetry, isTrue);
    });

    String formatPsFailure(ProcessResult res, Directory appDir) {
      final File logFile = File('${appDir.path}/updater/update.log');
      final String logText = logFile.existsSync()
          ? logFile.readAsStringSync().trim()
          : '<missing>';
      return 'exit=${res.exitCode}\nstdout=${res.stdout}\nstderr=${res.stderr}\nupdate.log=$logText';
    }

    void createTestZip(Directory sourceDir, File destinationZip) {
      if (destinationZip.existsSync()) {
        destinationZip.deleteSync();
      }
      final String psCommand =
          r"if ($PSVersionTable.PSVersion.Major -le 5) { $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules') }; "
          'Add-Type -AssemblyName System.IO.Compression.FileSystem; '
          "[IO.Compression.ZipFile]::CreateFromDirectory('${sourceDir.path}', '${destinationZip.path}')";
      final ProcessResult zipRes = Process.runSync('powershell.exe', <String>[
        '-NoProfile',
        '-Command',
        psCommand,
      ]);
      expect(
        zipRes.exitCode,
        0,
        reason: 'zip failed: stdout=${zipRes.stdout}\nstderr=${zipRes.stderr}',
      );
    }

    Future<void> runPortableApplyScenario({
      required String subDirName,
      Map<String, String>? environment,
      bool includeParentEnvironment = true,
    }) async {
      final Directory appDir = Directory('${tempDir.path}/$subDirName')
        ..createSync(recursive: true);
      final Directory userDataDir = Directory('${appDir.path}/MondChat')
        ..createSync(recursive: true);
      final Directory staging = Directory('${appDir.path}/updater/staging')
        ..createSync(recursive: true);

      final File exeFile = File('${appDir.path}/MondChat.exe')
        ..writeAsStringSync('v1-binary');
      final File settingsFile = File('${userDataDir.path}/settings.json')
        ..writeAsStringSync('{"theme":"dark"}');
      File('${appDir.path}/updater/version.txt').writeAsStringSync('1.2.5');
      File('${appDir.path}/updater/build.txt').writeAsStringSync('1002005');

      final File script = File('updater/update-mondchat.ps1');
      expect(script.existsSync(), isTrue);

      // 1) Invalid archive missing MondChat.exe must fail cleanly without touching v1 or user data.
      final Directory badPayload = Directory(
        '${tempDir.path}/$subDirName-bad-payload',
      )..createSync();
      File('${badPayload.path}/README.txt').writeAsStringSync('missing exe');
      final File badZip = File('${staging.path}/bad.zip');
      createTestZip(badPayload, badZip);
      final String badHash = await computeFileSha256(badZip);
      final File resultFile = File('${staging.path}/last-result.json');

      final ProcessResult badApply = Process.runSync(
        'powershell.exe',
        <String>[
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script.absolute.path,
          '-AppDir',
          appDir.path,
          '-StagedZip',
          badZip.path,
          '-ExpectedSha256',
          badHash,
          '-TargetVersion',
          '1.3.0',
          '-TargetBuild',
          '1003000',
          '-TargetChannel',
          'stable',
          '-ResultFile',
          resultFile.path,
          '-NoLaunch',
        ],
        environment: environment,
        includeParentEnvironment: includeParentEnvironment,
      );
      final String badDiag = formatPsFailure(badApply, appDir);
      expect(badApply.exitCode, isNot(0), reason: badDiag);
      expect(exeFile.readAsStringSync(), 'v1-binary', reason: badDiag);
      expect(
        settingsFile.readAsStringSync(),
        '{"theme":"dark"}',
        reason: badDiag,
      );
      expect(resultFile.existsSync(), isTrue, reason: badDiag);
      expect(badZip.existsSync(), isFalse, reason: badDiag);

      // 2) Valid archive replaces app binary, updates metadata, preserves user data, cleans staging.
      final Directory goodPayload = Directory(
        '${tempDir.path}/$subDirName-good-payload',
      )..createSync();
      File('${goodPayload.path}/MondChat.exe').writeAsStringSync('v2-binary');
      final File goodZip = File('${staging.path}/good.zip');
      createTestZip(goodPayload, goodZip);
      final String goodHash = await computeFileSha256(goodZip);

      final ProcessResult goodApply = Process.runSync(
        'powershell.exe',
        <String>[
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script.absolute.path,
          '-AppDir',
          appDir.path,
          '-StagedZip',
          goodZip.path,
          '-ExpectedSha256',
          goodHash,
          '-TargetVersion',
          '1.3.0',
          '-TargetBuild',
          '1003000',
          '-TargetChannel',
          'canary',
          '-ResultFile',
          resultFile.path,
          '-NoLaunch',
        ],
        environment: environment,
        includeParentEnvironment: includeParentEnvironment,
      );
      final String goodDiag = formatPsFailure(goodApply, appDir);
      expect(goodApply.exitCode, 0, reason: goodDiag);
      expect(exeFile.readAsStringSync(), 'v2-binary', reason: goodDiag);
      expect(
        settingsFile.readAsStringSync(),
        '{"theme":"dark"}',
        reason: goodDiag,
      );
      expect(
        File('${appDir.path}/updater/version.txt').readAsStringSync().trim(),
        '1.3.0',
        reason: goodDiag,
      );
      expect(
        File('${appDir.path}/updater/build.txt').readAsStringSync().trim(),
        '1003000',
        reason: goodDiag,
      );
      expect(
        File('${appDir.path}/updater/channel.txt').readAsStringSync().trim(),
        'canary',
        reason: goodDiag,
      );
      expect(goodZip.existsSync(), isFalse, reason: goodDiag);
      expect(resultFile.existsSync(), isFalse, reason: goodDiag);
    }

    test('PowerShell update-mondchat.ps1 applies portable zip, preserves user data, and rolls back invalid payloads', () async {
      await runPortableApplyScenario(subDirName: 'ps-app');
    }, skip: !Platform.isWindows);

    test('PowerShell update-mondchat.ps1 survives PowerShell 7 PSModulePath pollution', () async {
      // Mimic GitHub Actions `shell: pwsh` prepending Core-only PS 7 module manifests
      // ahead of Windows PowerShell 5.1 system modules in PSModulePath.
      final Directory fakePs7Modules = Directory(
        '${tempDir.path}/fake-ps7-modules',
      )..createSync(recursive: true);
      final Map<String, ({String guid, String dll, List<String> cmdlets})>
      shadowedModules =
          <String, ({String guid, String dll, List<String> cmdlets})>{
            'Microsoft.PowerShell.Utility': (
              guid: '1da87e53-152b-403e-98dc-74d7b4d63d59',
              dll: 'Microsoft.PowerShell.Commands.Utility.dll',
              cmdlets: <String>[
                'Get-FileHash',
                'ConvertTo-Json',
                'Invoke-WebRequest',
                'Get-Date',
              ],
            ),
            'Microsoft.PowerShell.Management': (
              guid: 'eefcb906-b326-4e99-9f54-8b4bb6ef3c6d',
              dll: 'Microsoft.PowerShell.Commands.Management.dll',
              cmdlets: <String>[
                'Join-Path',
                'Split-Path',
                'Test-Path',
                'Get-Process',
              ],
            ),
            'Microsoft.PowerShell.Archive': (
              guid: 'eb74e8da-9ae2-482a-a648-e96550fb8733',
              dll: 'NonExistentCoreOnly.dll',
              cmdlets: <String>['Compress-Archive', 'Expand-Archive'],
            ),
          };
      for (final MapEntry<
            String,
            ({String guid, String dll, List<String> cmdlets})
          >
          entry
          in shadowedModules.entries) {
        final Directory modDir = Directory(
          '${fakePs7Modules.path}/${entry.key}',
        )..createSync(recursive: true);
        final String exported = entry.value.cmdlets
            .map((String c) => "'$c'")
            .join(', ');
        File('${modDir.path}/${entry.key}.psd1').writeAsStringSync('''
@{
  GUID = '${entry.value.guid}'
  ModuleVersion = '7.0.0.0'
  CompatiblePSEditions = @('Core')
  PowerShellVersion = '7.0'
  CmdletsToExport = @($exported)
  RootModule = '${entry.value.dll}'
}
''');
      }

      final String existingModulePath =
          Platform.environment['PSModulePath'] ?? '';
      final Map<String, String> pollutedEnv = <String, String>{
        for (final MapEntry<String, String> entry
            in Platform.environment.entries)
          if (entry.key.toLowerCase() != 'psmodulepath') entry.key: entry.value,
        'PSModulePath': '${fakePs7Modules.path};$existingModulePath',
      };

      await runPortableApplyScenario(
        subDirName: 'ps-app-ps7-env',
        environment: pollutedEnv,
        includeParentEnvironment: false,
      );
    }, skip: !Platform.isWindows);
  });
}
