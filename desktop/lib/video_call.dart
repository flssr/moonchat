import 'dart:async';
import 'dart:io';

/// Script of the local call program. Empty in normal builds, which hides the button.
const String _program = String.fromEnvironment('MONDCHAT_VIDEO_CALL');

/// Starts a program and returns once it runs; [exitCode] completes when it ends.
typedef StartedProgram = ({Future<int> exitCode});
typedef ProcessStarter = Future<StartedProgram> Function(
  String executable,
  List<String> arguments,
);

/// Starts the separate call program for one AI account.
class VideoCallLauncher {
  const VideoCallLauncher({this.program = _program, this.start = startHidden});

  /// Problems with starting show within this time; later the call window tells them itself.
  static const Duration startsWithin = Duration(seconds: 20);

  final String program;
  final ProcessStarter start;

  bool get available => program.isNotEmpty;

  /// Returns once the program runs, and throws when it is missing or can't be started. The
  /// result says whether it is still fine after [startsWithin]. A [voice] call has no pictures.
  Future<StartedCall> call({
    required int agentId,
    required int userId,
    bool voice = false,
  }) async {
    if (agentId <= 0 || userId <= 0) {
      throw ArgumentError('account ids must be positive');
    }
    if (!File(program).existsSync()) {
      throw FileSystemException('call program not found', program);
    }
    // Separate arguments, so nothing is ever parsed as a command line by a shell.
    final StartedProgram started = await start('powershell.exe', <String>[
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-STA',
      '-File',
      program,
      '-Agent',
      '$agentId',
      '-User',
      '$userId',
      if (voice) '-Voice',
    ]);
    return StartedCall(
      started.exitCode
          .then((int code) => code == 0)
          .timeout(startsWithin, onTimeout: () => true),
    );
  }

  /// Not detached: Windows PowerShell ends at once, without an error, when it is started that
  /// way. The program outlives this app all the same.
  static Future<StartedProgram> startHidden(
    String executable,
    List<String> arguments,
  ) async {
    final Process process = await Process.start(executable, arguments);
    // A full pipe would stop the program.
    unawaited(process.stdout.drain<void>());
    unawaited(process.stderr.drain<void>());
    return (exitCode: process.exitCode);
  }
}

class StartedCall {
  const StartedCall(this.opened);

  /// False when the program ended with an error while starting.
  final Future<bool> opened;
}
