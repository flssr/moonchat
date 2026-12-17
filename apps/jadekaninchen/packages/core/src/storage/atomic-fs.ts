import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function writeFileAtomic(
  filePath: string,
  content: string,
  mode?: number,
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${randomUUID()}.tmp`,
  );
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // On Windows rename can occasionally fail if target is being scanned; fallback copy+unlink.
    try {
      fs.writeFileSync(filePath, content, { encoding: "utf8", mode });
    } finally {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
    if (!fs.existsSync(filePath)) {
      throw err;
    }
  }
  if (mode !== undefined && process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // ignore on platforms without POSIX chmod
    }
  }
}

export function writeJsonAtomic(
  filePath: string,
  data: unknown,
  mode?: number,
): void {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, mode);
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function appendJsonl(filePath: string, record: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
}
