import fs from "node:fs";
import path from "node:path";

const MAX_SHORTCUTS = 512;
const MAX_SHORTCUT_BYTES = 64 * 1024;
const SHORTCUT_CACHE_TTL_MS = 30_000;

interface ShortcutCacheEntry {
  expiresAt: number;
  targets: string[];
}

const shortcutTargetCache = new Map<string, ShortcutCacheEntry>();

function decodeAnsi(bytes: Buffer): string {
  if (bytes.every((byte) => byte < 0x80)) return bytes.toString("latin1");
  try {
    return new TextDecoder("gbk").decode(bytes);
  } catch {
    // Fallback when ICU/GBK decoder is unavailable on minimal builds.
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
    // Missing or unreadable Start Menu directory is non-fatal.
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

/**
 * Collects Start Menu shortcut targets, strictly accepting local drive-letter paths
 * and rejecting UNC shares, device namespaces, and oversized `.lnk` files.
 */
export function collectWindowsShortcutTargets(
  startMenuDirs: readonly string[],
): string[] {
  const p = path.win32;
  const sortedDirs = [...new Set(startMenuDirs)].sort();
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
      // Skip unreadable or broken shortcut files.
      continue;
    }
  }
  shortcutTargetCache.set(cacheKey, {
    expiresAt: now + SHORTCUT_CACHE_TTL_MS,
    targets,
  });
  return targets;
}
