import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConversationKey } from "../types.js";

export function resolveHomeDir(override?: string): string {
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const envHome = process.env.JADEKANINCHEN_HOME?.trim();
  if (envHome) {
    return path.resolve(envHome);
  }
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Jadekaninchen");
  }
  return path.join(os.homedir(), ".jadekaninchen");
}

/**
 * Sanitizes a single path segment so it can NEVER traverse directories (`.`, `..`, `/`, `\`).
 * Strips dots completely and rejects empty/blank segments.
 */
export function sanitizeSegment(value: string): string {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "." || raw === "..") {
    throw new Error(`Invalid path segment: "${value}"`);
  }
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (
    !safe ||
    (/^_+$/.test(safe) &&
      (raw.includes("/") || raw.includes("\\") || /^\.+$/.test(raw)))
  ) {
    throw new Error(`Unsafe path segment: "${value}"`);
  }
  return safe;
}

/**
 * Resolves `segments` under `baseDir` and verifies the resulting path stays strictly inside `baseDir`.
 */
export function resolveInsideDir(
  baseDir: string,
  ...segments: string[]
): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Path traversal blocked: "${resolvedTarget}" escapes "${resolvedBase}"`,
    );
  }
  return resolvedTarget;
}

export function getGlobalPaths(homeDir: string) {
  return {
    homeDir,
    configFile: path.join(homeDir, "config.json"),
    accountsFile: path.join(homeDir, "accounts.json"),
    presetsFile: path.join(homeDir, "presets.json"),
    harnessVerificationsFile: path.join(homeDir, "harness-verifications.json"),
    pidFile: path.join(homeDir, "daemon.pid"),
    logFile: path.join(homeDir, "daemon.log"),
    accountsDir: path.join(homeDir, "accounts"),
  };
}

export function getAccountPaths(
  homeDir: string,
  accountId: string,
  workspaceRootOverride?: string,
) {
  const safeId = sanitizeSegment(accountId);
  const accountsRoot = path.join(homeDir, "accounts");
  const root = resolveInsideDir(accountsRoot, safeId);
  const memoryDir = path.join(root, "memory");
  const rawDir = path.join(memoryDir, "raw");
  const conversationsDir = path.join(memoryDir, "conversations");
  const customWsRoot = workspaceRootOverride?.trim();
  const workspacesDir = customWsRoot
    ? resolveInsideDir(path.resolve(customWsRoot), safeId)
    : path.join(root, "workspaces");
  const personasDir = path.join(root, "personas");

  return {
    root,
    secretsFile: path.join(root, "secrets.json"),
    syncCursorsFile: path.join(root, "sync-cursors.json"),
    activationFile: path.join(root, "activation.json"),
    sessionsFile: path.join(root, "sessions.json"),
    // Phase 1 reserved locations:
    moodFile: path.join(root, "mood.json"),
    proactiveStateFile: path.join(root, "proactive-state.json"),
    personasDir,
    memoryDir,
    selfMemoryFile: path.join(memoryDir, "self", "MEMORY.md"),
    rawDir,
    conversationsDir,
    workspacesDir,
    rawFileFor: (convKey: ConversationKey) =>
      resolveInsideDir(rawDir, `${sanitizeSegment(convKey)}.jsonl`),
    workspaceDirFor: (convKey: ConversationKey) =>
      resolveInsideDir(workspacesDir, sanitizeSegment(convKey)),
  };
}

export function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}
