import { execFileSync } from "node:child_process";
import fs from "node:fs";

export interface PidFileInfo {
  pid: number;
  host?: string;
  port?: number;
  startedAt?: string;
  token?: string;
  scriptMarker?: string;
}

export interface ProcessSnapshot {
  pid: number;
  commandLine: string;
  createdAtMs: number | null;
}

export type ProcessInspector = (pid: number) => ProcessSnapshot | null;

const MAX_START_SKEW_MS = 60_000;

export function inspectOsProcess(pid: number): ProcessSnapshot | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  if (process.platform === "win32") {
    try {
      const psScript =
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; ` +
        `if ($p) { [PSCustomObject]@{ CommandLine = $p.CommandLine; CreationDate = $p.CreationDate.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress }`;
      const out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", psScript],
        {
          encoding: "utf8",
          timeout: 5_000,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      if (!out) return null;
      const parsed = JSON.parse(out) as {
        CommandLine?: string;
        CreationDate?: string;
      };
      const createdAtMs = parsed.CreationDate
        ? Date.parse(parsed.CreationDate)
        : NaN;
      return {
        pid,
        commandLine: String(parsed.CommandLine ?? ""),
        createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
      };
    } catch {
      return null;
    }
  }

  // POSIX (Linux / macOS)
  try {
    let commandLine = "";
    if (process.platform === "linux" && fs.existsSync(`/proc/${pid}/cmdline`)) {
      commandLine = fs
        .readFileSync(`/proc/${pid}/cmdline`, "utf8")
        .replace(/\0+/g, " ")
        .trim();
    }
    const psOut = execFileSync(
      "ps",
      ["-p", String(pid), "-o", "lstart=,args="],
      {
        encoding: "utf8",
        timeout: 3_000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (!psOut && !commandLine) return null;

    // `lstart` outputs 5 space-separated tokens: "Thu Dec 11 02:30:00 2026"
    const match = psOut.match(
      /^(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s*(.*)$/,
    );
    const createdAtMs = match ? Date.parse(match[1]) : NaN;
    if (!commandLine && match) {
      commandLine = match[2].trim();
    }
    return {
      pid,
      commandLine,
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies that a PID from `daemon.pid` still belongs to the exact Jadekaninchen daemon
 * process (command line identity + process start time within ±60s) before sending SIGTERM.
 * Prevents accidental killing of an unrelated process if the OS reused the PID after a crash.
 */
export function verifyDaemonPid(
  info: PidFileInfo,
  inspector: ProcessInspector = inspectOsProcess,
): { match: boolean; reason: string } {
  if (!Number.isInteger(info.pid) || info.pid <= 0) {
    return { match: false, reason: "invalid_pid" };
  }
  if (info.pid === process.pid) {
    return { match: false, reason: "self_pid" };
  }

  const snap = inspector(info.pid);
  if (!snap) {
    return { match: false, reason: "process_not_found" };
  }

  const cmdLower = snap.commandLine.toLowerCase();
  const marker = (info.scriptMarker || "jadekaninchen").toLowerCase();
  const looksLikeDaemon =
    cmdLower.includes(marker) ||
    (cmdLower.includes("cli.js") && cmdLower.includes("start"));
  if (!looksLikeDaemon) {
    return {
      match: false,
      reason: `cmdline_mismatch:${snap.commandLine.slice(0, 120)}`,
    };
  }

  if (info.startedAt && snap.createdAtMs !== null) {
    const recordedMs = Date.parse(info.startedAt);
    if (Number.isFinite(recordedMs)) {
      const skew = Math.abs(snap.createdAtMs - recordedMs);
      if (skew > MAX_START_SKEW_MS) {
        return { match: false, reason: `start_time_mismatch:skew=${skew}ms` };
      }
    }
  }

  return { match: true, reason: "verified" };
}
