import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { sleep } from "@jadekaninchen/core";
import { killProcessTree } from "@jadekaninchen/runtime-acp";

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
    // Cold CIM queries on hosted Windows runners can take several seconds.
    const psScript =
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; ` +
      `if ($p) { [PSCustomObject]@{ CommandLine = $p.CommandLine; CreationDate = $p.CreationDate.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress }`;
    let out: string;
    try {
      out = execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", psScript],
        {
          encoding: "utf8",
          timeout: 15_000,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
    } catch (err) {
      throw new Error(
        `powershell process inspection failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!out) return null;
    let parsed: { CommandLine?: string; CreationDate?: string };
    try {
      parsed = JSON.parse(out) as {
        CommandLine?: string;
        CreationDate?: string;
      };
    } catch {
      throw new Error(
        `powershell process inspection returned invalid output: ${out.slice(0, 120)}`,
      );
    }
    const createdAtMs = parsed.CreationDate
      ? Date.parse(parsed.CreationDate)
      : NaN;
    return {
      pid,
      commandLine: String(parsed.CommandLine ?? ""),
      createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null,
    };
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

  let snap: ProcessSnapshot | null;
  try {
    snap = inspector(info.pid);
  } catch (err) {
    return {
      match: false,
      reason: `inspect_failed:${err instanceof Error ? err.message : String(err)}`,
    };
  }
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

export function readPidFile(pidFile: string): PidFileInfo | null {
  try {
    return JSON.parse(fs.readFileSync(pidFile, "utf8")) as PidFileInfo;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForProcessExit(
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) return false;
    // During startup this timer is the only thing keeping the process alive.
    await sleep(50, true);
  }
  return true;
}

/**
 * Guarantees that no other daemon serves the same home directory before this one connects.
 * Two daemons on one home both receive every message, so each message gets two replies.
 *
 * A desktop-managed daemon (its pid file carries no token) that is still alive when the desktop
 * starts a new one has lost its window, because the desktop app is single-instance: replace it.
 * Any other live daemon belongs to someone else, so refuse to start.
 *
 * Returns the pid of the daemon that was replaced, or null when none was running.
 */
export async function claimHomeDir(options: {
  pidFile: string;
  managedByDesktop: boolean;
  inspector?: ProcessInspector;
}): Promise<number | null> {
  const info = readPidFile(options.pidFile);
  if (!info || !Number.isInteger(info.pid) || info.pid <= 0) return null;
  if (info.pid === process.pid || !isProcessAlive(info.pid)) return null;
  let check = verifyDaemonPid(info, options.inspector);
  if (!check.match && check.reason.startsWith("inspect_failed")) {
    await sleep(200, true);
    check = verifyDaemonPid(info, options.inspector);
  }
  if (!check.match) {
    if (check.reason.startsWith("inspect_failed")) {
      throw new Error(
        `Could not verify the process (PID ${info.pid}) that owns this data directory (${check.reason}). Refusing to start a second daemon.`,
      );
    }
    return null;
  }

  if (!options.managedByDesktop || info.token !== undefined) {
    throw new Error(
      `Another Jadekaninchen daemon (PID ${info.pid}) already uses this data directory. Stop it first (jk stop).`,
    );
  }

  if (process.platform !== "win32") {
    // Windows has no graceful signal; elsewhere let it close its connections first.
    try {
      process.kill(info.pid, "SIGTERM");
    } catch {
      // already exited
    }
    if (await waitForProcessExit(info.pid, 3_000)) return info.pid;
  }
  await killProcessTree(info.pid);
  if (!(await waitForProcessExit(info.pid, 3_000))) {
    throw new Error(
      `Could not stop the previous Jadekaninchen daemon (PID ${info.pid}) that still uses this data directory.`,
    );
  }
  return info.pid;
}
