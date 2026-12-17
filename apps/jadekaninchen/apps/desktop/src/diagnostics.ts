import fs from "node:fs";
import path from "node:path";

export type CrashPhase =
  "daemon-start" | "version-lockstep" | "daemon-exit" | "main-fatal";

export interface CrashDiagnosticInput {
  homeDir: string;
  appVersion: string;
  electronVersion?: string;
  nodeVersion?: string;
  platform?: string;
  locale?: string;
  shellPid?: number;
  daemonPid?: number | null;
  phase: CrashPhase;
  detail: string;
  stderrTail?: string[];
  now?: Date;
}

export interface CrashDiagnosticResult {
  filePath: string;
  reportText: string;
}

function formatCrashStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

export function formatCrashDiagnosticReport(
  input: CrashDiagnosticInput,
): string {
  const ts = (input.now ?? new Date()).toISOString();
  const electronVer =
    input.electronVersion ?? process.versions.electron ?? "unknown";
  const nodeVer = input.nodeVersion ?? process.versions.node ?? "unknown";
  const platform = input.platform ?? `${process.platform}-${process.arch}`;
  const locale =
    input.locale ?? Intl.DateTimeFormat().resolvedOptions().locale ?? "unknown";
  const shellPid = input.shellPid ?? process.pid;

  const lines = [
    "=== Jadekaninchen Crash Diagnostic ===",
    `timestamp: ${ts}`,
    `appVersion: ${input.appVersion}`,
    `electronVersion: ${electronVer}`,
    `nodeVersion: ${nodeVer}`,
    `platform: ${platform}`,
    `locale: ${locale}`,
    `shellPid: ${shellPid}`,
    `daemonPid: ${input.daemonPid ?? "none"}`,
    `phase: ${input.phase}`,
    "",
    "--- Detail ---",
    input.detail.trim() || "(empty)",
  ];

  if (input.stderrTail && input.stderrTail.length > 0) {
    lines.push("", "--- Daemon stderr tail ---", ...input.stderrTail);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Writes a structured diagnostic crash log under `$JADEKANINCHEN_HOME/logs/crash-<timestamp>.log`
 * and returns both the file path and clipboard-ready text.
 */
export function writeCrashDiagnosticLog(
  input: CrashDiagnosticInput,
): CrashDiagnosticResult {
  const now = input.now ?? new Date();
  const reportText = formatCrashDiagnosticReport({ ...input, now });
  const logsDir = path.join(input.homeDir, "logs");
  const filePath = path.join(logsDir, `crash-${formatCrashStamp(now)}.log`);
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(filePath, reportText, "utf8");
  } catch {
    // Best-effort log write; still return reportText so user can copy diagnostics.
  }
  return { filePath, reportText };
}
