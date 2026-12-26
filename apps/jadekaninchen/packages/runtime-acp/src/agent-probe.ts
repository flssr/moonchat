import fs from "node:fs";
import path from "node:path";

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
  "dsh",
]);
const MAX_SHORTCUTS = 512;
const MAX_SHORTCUT_BYTES = 64 * 1024;
const SHORTCUT_CACHE_TTL_MS = 30_000;

interface ShortcutCacheEntry {
  expiresAt: number;
  targets: string[];
}

const shortcutTargetCache = new Map<string, ShortcutCacheEntry>();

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

function homeDir(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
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
  const home = homeDir(env, platform);
  return home ? p.join(home, "AppData", "Local") : undefined;
}

function appData(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const p = pathApi(platform);
  const explicit = envDir(env, "APPDATA");
  if (explicit) return explicit;
  const home = homeDir(env, platform);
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
  const home = homeDir(env, "win32");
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
      push(npm, "codex.cmd");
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
  const home = homeDir(env, "linux");
  const dirs = [
    home ? p.join(home, ".local", "bin") : undefined,
    home ? p.join(home, ".opencode", "bin") : undefined,
    home ? p.join(home, ".npm-global", "bin") : undefined,
    home ? p.join(home, ".local", "share", "pnpm") : undefined,
    home ? p.join(home, "Library", "pnpm") : undefined,
    home ? p.join(home, ".bun", "bin") : undefined,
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

function decodeAnsi(bytes: Buffer): string {
  if (bytes.every((byte) => byte < 0x80)) return bytes.toString("latin1");
  try {
    return new TextDecoder("gbk").decode(bytes);
  } catch {
    return bytes.toString("latin1");
  }
}

function readCString(buffer: Buffer, start: number, end: number): string {
  const limit = Math.min(end, buffer.length);
  let stop = buffer.indexOf(0, start);
  if (stop < 0 || stop > limit) stop = limit;
  return decodeAnsi(buffer.subarray(start, stop));
}

function readWString(buffer: Buffer, start: number, end: number): string {
  const limit = Math.min(end, buffer.length);
  let stop = start;
  while (stop + 1 < limit && !(buffer[stop] === 0 && buffer[stop + 1] === 0)) {
    stop += 2;
  }
  return buffer.subarray(start, stop).toString("utf16le");
}

/**
 * Minimal MS-SHLLINK parser: extracts LinkInfo target and falls back to
 * RelativePath so Start Menu shortcuts can locate installed agent executables.
 */
export function parseWindowsShortcutTarget(buffer: Buffer): string | null {
  if (buffer.length < 0x4c || buffer.readUInt32LE(0) !== 0x4c) return null;
  const flags = buffer.readUInt32LE(20);
  let offset = 76;
  if (flags & 0x01) {
    if (offset + 2 > buffer.length) return null;
    offset += 2 + buffer.readUInt16LE(offset);
    if (offset > buffer.length) return null;
  }
  let target = "";
  if (flags & 0x02) {
    if (offset + 0x1c > buffer.length) return null;
    const start = offset;
    const infoSize = buffer.readUInt32LE(start);
    const headerSize = buffer.readUInt32LE(start + 4);
    const infoFlags = buffer.readUInt32LE(start + 8);
    if (
      infoSize < 0x1c ||
      start + infoSize > buffer.length ||
      headerSize < 0x1c ||
      headerSize > infoSize
    ) {
      return null;
    }
    const infoEnd = start + infoSize;
    if (infoFlags & 0x01) {
      const baseOff = buffer.readUInt32LE(start + 16);
      const suffixOff = buffer.readUInt32LE(start + 24);
      const hasUnicodeOffsets = headerSize >= 0x24 && start + 0x24 <= infoEnd;
      const baseUniOff = hasUnicodeOffsets
        ? buffer.readUInt32LE(start + 28)
        : 0;
      const suffixUniOff = hasUnicodeOffsets
        ? buffer.readUInt32LE(start + 32)
        : 0;
      const readAt = (relativeOffset: number, unicode: boolean) => {
        if (!relativeOffset || relativeOffset >= infoSize) return "";
        const absolute = start + relativeOffset;
        if (absolute >= infoEnd) return "";
        return unicode
          ? readWString(buffer, absolute, infoEnd)
          : readCString(buffer, absolute, infoEnd);
      };
      const base =
        (baseUniOff ? readAt(baseUniOff, true) : "") || readAt(baseOff, false);
      const suffix =
        (suffixUniOff ? readAt(suffixUniOff, true) : "") ||
        readAt(suffixOff, false);
      target = base && suffix ? path.win32.join(base, suffix) : base || suffix;
    }
    offset = infoEnd;
  }
  if (!target && flags & (0x04 | 0x08)) {
    const unicode = Boolean(flags & 0x80);
    const charSize = unicode ? 2 : 1;
    const skipString = (): boolean => {
      if (offset + 2 > buffer.length) return false;
      const count = buffer.readUInt16LE(offset);
      offset += 2 + count * charSize;
      return offset <= buffer.length;
    };
    if (flags & 0x04 && !skipString()) return null;
    if (flags & 0x08) {
      if (offset + 2 > buffer.length) return null;
      const count = buffer.readUInt16LE(offset);
      offset += 2;
      const bytes = count * charSize;
      if (offset + bytes > buffer.length) return null;
      const slice = buffer.subarray(offset, offset + bytes);
      target = unicode ? slice.toString("utf16le") : decodeAnsi(slice);
    }
  }
  const cleaned = target.trim().replace(/^"(.*)"$/, "$1");
  return cleaned || null;
}

function collectLnkFiles(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length >= MAX_SHORTCUTS) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= MAX_SHORTCUTS) break;
    const full = path.win32.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectLnkFiles(full, out, depth + 1);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".lnk")) {
      out.push(full);
    }
  }
  return out;
}

function normalizeLocalWindowsPath(value: string): string | null {
  if (!/^[a-zA-Z]:[\\/]/.test(value)) return null;
  return path.win32.normalize(value);
}

function collectWindowsShortcutTargets(env: NodeJS.ProcessEnv): string[] {
  const p = path.win32;
  const dirs = new Set<string>();
  const ad = appData(env, "win32");
  if (ad) {
    dirs.add(p.join(ad, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  dirs.add(
    p.join(
      programDataDir(env),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
    ),
  );
  const sortedDirs = [...dirs].sort();
  const cacheKey = sortedDirs.join("|");
  const now = Date.now();
  const cached = shortcutTargetCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.targets;

  const lnkFiles: string[] = [];
  for (const dir of sortedDirs) collectLnkFiles(dir, lnkFiles);
  const targets: string[] = [];
  for (const lnkPath of lnkFiles) {
    try {
      const stat = fs.statSync(lnkPath);
      if (!stat.isFile() || stat.size > MAX_SHORTCUT_BYTES) continue;
      const parsed = parseWindowsShortcutTarget(fs.readFileSync(lnkPath));
      if (!parsed || /^[\\/]{2}/.test(parsed)) continue;
      const resolved = p.isAbsolute(parsed)
        ? parsed
        : p.resolve(p.dirname(lnkPath), parsed);
      if (/^[\\/]{2}/.test(resolved)) continue;
      const local = normalizeLocalWindowsPath(resolved);
      if (local) targets.push(local);
    } catch {
      continue;
    }
  }
  shortcutTargetCache.set(cacheKey, {
    expiresAt: now + SHORTCUT_CACHE_TTL_MS,
    targets,
  });
  return targets;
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
  if (key === "codex-acp" && matches(/codex/)) {
    for (const rel of [["codex-acp.exe"], ["codex-acp.cmd"]]) {
      out.push(p.join(targetDir, ...rel));
    }
  }

  // Generic executable-name match; skip GUI app targets whose CLI lives elsewhere.
  if (key !== "opencode" && key !== "antigravity") {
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
  const pathExt = pathExtensions(env, "win32");
  for (const target of collectWindowsShortcutTargets(env)) {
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
 * Resolves a preset command on PATH first, then probes known installer locations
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
