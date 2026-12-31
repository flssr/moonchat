import fs from "node:fs";
import path from "node:path";
import { collectWindowsShortcutTargets } from "./win-lnk.js";

export interface AgentProbeOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  platform?: NodeJS.Platform;
}

export interface ResolvedCommand {
  path: string;
  source: "path" | "probe";
}

const WINDOWS_EXECUTABLE_EXTENSIONS = new Set([".com", ".exe", ".bat", ".cmd"]);
const DEFAULT_WINDOWS_PATH_EXT = [".com", ".exe", ".bat", ".cmd"];
const KNOWN_PROBE_KEYS = new Set([
  "opencode",
  "agy",
  "antigravity",
  "codex",
  "codex-acp",
  "claude",
  "dsh",
]);

export function readEnvValue(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

function pathApi(
  platform: NodeJS.Platform,
): typeof path.win32 | typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

function envDir(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = readEnvValue(env, name)?.trim();
  return value ? value : undefined;
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    // Missing path or permission error means candidate is not runnable.
    return false;
  }
}

function isExecutable(candidate: string, platform: NodeJS.Platform): boolean {
  if (!isFile(candidate)) return false;
  if (platform === "win32") return true;
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    // Non-executable POSIX file cannot be spawned directly.
    return false;
  }
}

function pathExtensions(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  if (platform !== "win32") return [""];
  const raw = readEnvValue(env, "PATHEXT")?.trim();
  const parsed = (raw || DEFAULT_WINDOWS_PATH_EXT.join(";"))
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => WINDOWS_EXECUTABLE_EXTENSIONS.has(ext));
  const unique: string[] = [];
  for (const ext of parsed) {
    if (!unique.includes(ext)) unique.push(ext);
  }
  return unique.length > 0 ? unique : [...DEFAULT_WINDOWS_PATH_EXT];
}

function findFile(
  base: string,
  pathExt: string[],
  platform: NodeJS.Platform,
): string | undefined {
  if (platform !== "win32") {
    return isExecutable(base, platform) ? base : undefined;
  }
  // Extensionless npm/pnpm shims are POSIX scripts and cannot be spawned by CreateProcessW.
  const ext = path.win32.extname(base).toLowerCase();
  if (ext && WINDOWS_EXECUTABLE_EXTENSIONS.has(ext)) {
    return isFile(base) ? base : undefined;
  }
  for (const candidateExt of pathExt) {
    const candidate = `${base}${candidateExt}`;
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function searchPath(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const p = pathApi(platform);
  const pathValue = readEnvValue(env, "PATH") ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  const pathExt = pathExtensions(env, platform);
  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const found = findFile(p.join(dir, command), pathExt, platform);
    if (found) return found;
  }
  return undefined;
}

export function resolveUserHomeDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform === "win32") {
    return envDir(env, "USERPROFILE") ?? envDir(env, "HOME");
  }
  return envDir(env, "HOME") ?? envDir(env, "USERPROFILE");
}

function localAppData(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const p = pathApi(platform);
  const explicit = envDir(env, "LOCALAPPDATA");
  if (explicit) return explicit;
  const home = resolveUserHomeDir(env, platform);
  return home ? p.join(home, "AppData", "Local") : undefined;
}

function appData(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const p = pathApi(platform);
  const explicit = envDir(env, "APPDATA");
  if (explicit) return explicit;
  const home = resolveUserHomeDir(env, platform);
  return home ? p.join(home, "AppData", "Roaming") : undefined;
}

function systemDrive(env: NodeJS.ProcessEnv): string {
  return envDir(env, "SYSTEMDRIVE") ?? "C:";
}

function programDataDir(env: NodeJS.ProcessEnv): string {
  return (
    envDir(env, "PROGRAMDATA") ??
    path.win32.join(systemDrive(env), "ProgramData")
  );
}

function joinIfComplete(
  p: typeof path.win32 | typeof path.posix,
  parts: Array<string | undefined>,
): string | undefined {
  if (parts.some((part) => !part)) return undefined;
  return p.join(...(parts as string[]));
}

function windowsKnownCandidates(key: string, env: NodeJS.ProcessEnv): string[] {
  const p = path.win32;
  const out: string[] = [];
  const push = (...parts: Array<string | undefined>) => {
    const joined = joinIfComplete(p, parts);
    if (joined) out.push(joined);
  };
  const lad = localAppData(env, "win32");
  const ad = appData(env, "win32");
  const home = resolveUserHomeDir(env, "win32");
  const pf =
    envDir(env, "PROGRAMFILES") ?? p.join(systemDrive(env), "Program Files");
  const pf86 =
    envDir(env, "PROGRAMFILES(X86)") ??
    p.join(systemDrive(env), "Program Files (x86)");
  const npm = ad ? p.join(ad, "npm") : undefined;
  const pnpm = lad ? p.join(lad, "pnpm") : undefined;
  const localBin = home ? p.join(home, ".local", "bin") : undefined;

  switch (key) {
    case "opencode":
      push(
        lad,
        "Programs",
        "ai.opencode.desktop",
        "resources",
        "opencode-cli.exe",
      );
      push(lad, "Programs", "opencode", "opencode.exe");
      push(home, ".opencode", "bin", "opencode.exe");
      push(home, ".opencode", "bin", "opencode.cmd");
      push(localBin, "opencode.cmd");
      push(localBin, "opencode.exe");
      push(npm, "opencode.cmd");
      push(pnpm, "opencode.cmd");
      break;
    case "agy":
    case "antigravity":
      push(lad, "agy", "bin", "agy.exe");
      push(lad, "agy", "bin", "agy.cmd");
      push(lad, "Programs", "antigravity", "agy.exe");
      push(lad, "Programs", "antigravity", "bin", "agy.exe");
      push(lad, "Programs", "antigravity", "bin", "agy.cmd");
      push(lad, "Programs", "antigravity", "resources", "bin", "agy.exe");
      push(lad, "Programs", "antigravity", "resources", "bin", "agy.cmd");
      push(home, ".gemini", "bin", "agy.exe");
      push(home, ".gemini", "bin", "agy.cmd");
      push(localBin, "agy.exe");
      push(localBin, "agy.cmd");
      push(npm, "agy.cmd");
      push(npm, "agy.exe");
      break;
    case "codex-acp":
      push(npm, "codex-acp.cmd");
      push(npm, "codex-acp.exe");
      push(pnpm, "codex-acp.cmd");
      push(pnpm, "codex-acp.exe");
      push(localBin, "codex-acp.cmd");
      push(localBin, "codex-acp.exe");
      push(lad, "Programs", "OpenAI", "Codex", "bin", "codex-acp.exe");
      push(lad, "Programs", "OpenAI", "Codex", "bin", "codex-acp.cmd");
      break;
    case "codex":
      push(lad, "Programs", "OpenAI", "Codex", "bin", "codex.exe");
      push(lad, "Programs", "OpenAI", "Codex", "bin", "codex.cmd");
      push(npm, "codex.cmd");
      push(npm, "codex.exe");
      push(pnpm, "codex.cmd");
      push(pnpm, "codex.exe");
      push(localBin, "codex.cmd");
      push(localBin, "codex.exe");
      break;
    case "dsh":
      for (const root of [
        lad ? p.join(lad, "Programs", "DeepSeek Harness") : undefined,
        p.join(pf, "DeepSeek Harness"),
        p.join(pf86, "DeepSeek Harness"),
      ]) {
        if (root) push(root, "resources", "runtime", "cli", "bin", "dsh.cmd");
      }
      push(localBin, "dsh.cmd");
      push(npm, "dsh.cmd");
      break;
  }

  push(npm, `${key}.cmd`);
  push(npm, `${key}.exe`);
  push(pnpm, `${key}.cmd`);
  push(pnpm, `${key}.exe`);
  push(localBin, `${key}.cmd`);
  push(localBin, `${key}.exe`);
  return [...new Set(out)];
}

function posixKnownCandidates(key: string, env: NodeJS.ProcessEnv): string[] {
  const p = path.posix;
  const out: string[] = [];
  const home = resolveUserHomeDir(env, "linux");
  const dirs = [
    home ? p.join(home, ".local", "bin") : undefined,
    home ? p.join(home, ".opencode", "bin") : undefined,
    home ? p.join(home, ".gemini", "bin") : undefined,
    home ? p.join(home, ".npm-global", "bin") : undefined,
    home ? p.join(home, ".local", "share", "pnpm") : undefined,
    home ? p.join(home, "Library", "pnpm") : undefined,
    home ? p.join(home, ".bun", "bin") : undefined,
    "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin",
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/usr/bin",
  ];
  const names = key === "antigravity" ? ["agy"] : [key];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) out.push(p.join(dir, name));
  }
  return out;
}

function shortcutCandidates(key: string, target: string): string[] {
  const p = path.win32;
  const out: string[] = [];
  const targetBase = p.basename(target).toLowerCase();
  const targetDir = p.dirname(target);
  const matches = (pattern: RegExp) => pattern.test(targetBase);

  if (key === "dsh" && matches(/deepseek[ _-]*harness/)) {
    for (const rel of [
      ["resources", "runtime", "cli", "bin", "dsh.cmd"],
      ["resources", "runtime", "cli", "bin", "dsh.exe"],
    ]) {
      out.push(p.join(targetDir, ...rel));
    }
  }
  if (key === "opencode") {
    if (targetBase === "opencode-cli.exe") out.push(target);
    if (matches(/opencode/)) {
      out.push(p.join(targetDir, "resources", "opencode-cli.exe"));
      out.push(p.join(targetDir, "opencode-cli.exe"));
    }
  }
  if (key === "agy" || key === "antigravity") {
    if (matches(/antigravity/) || matches(/^agy(\.|$)/)) {
      for (const rel of [
        ["agy.exe"],
        ["agy.cmd"],
        ["bin", "agy.exe"],
        ["bin", "agy.cmd"],
        ["resources", "bin", "agy.exe"],
        ["resources", "bin", "agy.cmd"],
      ]) {
        out.push(p.join(targetDir, ...rel));
      }
    }
  }
  if (key === "codex" && matches(/codex/)) {
    for (const rel of [
      ["codex.exe"],
      ["codex.cmd"],
      ["bin", "codex.exe"],
      ["bin", "codex.cmd"],
    ]) {
      out.push(p.join(targetDir, ...rel));
    }
  }
  if (key === "codex-acp" && matches(/codex/)) {
    for (const rel of [["codex-acp.exe"], ["codex-acp.cmd"]]) {
      out.push(p.join(targetDir, ...rel));
    }
  }

  // Generic executable-name match; skip GUI app targets whose CLI lives elsewhere.
  // `claude.exe` in the Start Menu is the desktop chat app, not the CLI.
  if (key !== "opencode" && key !== "antigravity" && key !== "claude") {
    if (
      targetBase === `${key}.exe` ||
      targetBase === `${key}.cmd` ||
      targetBase === `${key}.bat`
    ) {
      out.push(target);
    }
  }
  return out;
}

function probeWindowsShortcuts(
  key: string,
  env: NodeJS.ProcessEnv,
): string | null {
  const p = path.win32;
  const dirs: string[] = [];
  const ad = appData(env, "win32");
  if (ad) {
    dirs.push(p.join(ad, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  dirs.push(
    p.join(
      programDataDir(env),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
    ),
  );
  const pathExt = pathExtensions(env, "win32");
  for (const target of collectWindowsShortcutTargets(dirs)) {
    for (const candidate of shortcutCandidates(key, target)) {
      const found = findFile(candidate, pathExt, "win32");
      if (found) return found;
    }
  }
  return null;
}

function probeKnownAgent(
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const key = command.toLowerCase().replace(/\.(exe|cmd|bat|com)$/i, "");
  if (!key || !KNOWN_PROBE_KEYS.has(key)) return null;
  const pathExt = pathExtensions(env, platform);
  const candidates =
    platform === "win32"
      ? windowsKnownCandidates(key, env)
      : posixKnownCandidates(key, env);
  for (const candidate of candidates) {
    const found = findFile(candidate, pathExt, platform);
    if (found) return found;
  }
  if (platform === "win32") return probeWindowsShortcuts(key, env);
  return null;
}

/**
 * Resolves a command on PATH first, then probes known installer locations
 * and Start Menu shortcuts so agents work without a configured PATH.
 */
export function resolveCommandPath(
  command: string,
  options: AgentProbeOptions = {},
): ResolvedCommand | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const p = pathApi(platform);
  const trimmed = command.trim();
  if (!trimmed) return null;
  const pathExt = pathExtensions(env, platform);
  if (/[\\/]/.test(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    const base = p.isAbsolute(trimmed)
      ? trimmed
      : p.resolve(options.cwd ?? process.cwd(), trimmed);
    const found = findFile(base, pathExt, platform);
    return found ? { path: found, source: "path" } : null;
  }
  const onPath = searchPath(trimmed, env, platform);
  if (onPath) return { path: onPath, source: "path" };
  const probed = probeKnownAgent(trimmed, env, platform);
  return probed ? { path: probed, source: "probe" } : null;
}
