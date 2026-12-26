import { execFile, execFileSync, type ChildProcess } from "node:child_process";
import path from "node:path";

const FORBIDDEN_ENV_KEYS = new Set([
  "MONDCHAT_ACCOUNT_KEY",
  "JADEKANINCHEN_ACCOUNT_KEY",
  "ONEBOT_ACCESS_TOKEN",
]);

/**
 * Strict OS runtime allowlist passed from host env to ACP subprocesses.
 * Prevents host provider keys (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
 * `DEEPSEEK_API_KEY`) and unrelated secrets from leaking into third-party ACP CLIs
 * unless explicitly declared in that preset's own `passEnv` or `env`.
 */
const ALLOWED_HOST_ENV_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "COMSPEC",
  "WINDIR",
  "SYSTEMDRIVE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "LANG",
  "LC_ALL",
  "TZ",
  "NODE_ENV",
  "SSL_CERT_FILE",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "TERM",
  "COLORTERM",
]);

/**
 * Allowlists essential OS runtime env vars from `baseEnv`, explicitly passes through ONLY
 * host env names declared in `passEnv` (e.g. `["GEMINI_API_KEY"]`), and merges preset-specific
 * `extraEnv`, ALWAYS stripping MondChat/Jadekaninchen platform secrets.
 */
export function sanitizeChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
  passEnv: string[] = [],
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const passSet = new Set(
    passEnv.map((k) => String(k).trim().toUpperCase()).filter(Boolean),
  );
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (FORBIDDEN_ENV_KEYS.has(upper) || upper.startsWith("JK_SECRET_")) {
      continue;
    }
    if (!ALLOWED_HOST_ENV_KEYS.has(upper) && !passSet.has(upper)) {
      continue;
    }
    result[key] = value;
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    const upper = key.toUpperCase();
    if (FORBIDDEN_ENV_KEYS.has(upper) || upper.startsWith("JK_SECRET_")) {
      continue;
    }
    if (platform === "win32") {
      for (const existing of Object.keys(result)) {
        if (existing.toUpperCase() === upper) delete result[existing];
      }
    }
    result[key] = value;
  }
  return result;
}

export function withNodeRuntimeOnPath(
  env: Record<string, string>,
): Record<string, string> {
  const nodeDir = path.dirname(process.execPath);
  const pathKey =
    Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const current = env[pathKey] ?? "";
  const normalize = (dir: string) => dir.replace(/[\\/]+$/, "").toLowerCase();
  const dirs = current.split(path.delimiter).filter(Boolean);
  if (dirs.some((dir) => normalize(dir) === normalize(nodeDir))) return env;
  // Bundled Node is a fallback so system Node and user PATH keep precedence.
  return {
    ...env,
    [pathKey]: [current, nodeDir].filter(Boolean).join(path.delimiter),
  };
}

/**
 * Force-kills an entire process tree (cross-platform):
 * - Windows: `taskkill /PID <pid> /T /F`
 * - POSIX: `process.kill(-pid, 'SIGKILL')` (requires `detached: true` on spawn)
 */
export async function killProcessTree(pid: number | undefined): Promise<void> {
  if (!pid || pid <= 0) return;

  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      execFile(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 10_000 },
        () => resolve(),
      );
    });
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
  }
}

export function killProcessTreeSync(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 5_000,
        stdio: "ignore",
      });
    } catch {
      // already exited
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already exited
    }
  }
}

export interface StderrBuffer {
  lines(): string[];
}

/**
 * Independently drains child.stderr into a bounded line ring-buffer.
 * Prevents Windows pipe stalls and stdio pipe crashes when child processes log heavily to stderr.
 */
export function attachStderrDrainer(
  child: ChildProcess,
  maxLines = 100,
  onLine?: (line: string) => void,
): StderrBuffer {
  const ring: string[] = [];
  let remainder = "";

  const pushLine = (line: string) => {
    const trimmed = line.replace(/\r$/, "");
    if (!trimmed) return;
    ring.push(trimmed);
    if (ring.length > maxLines) {
      ring.splice(0, ring.length - maxLines);
    }
    onLine?.(trimmed);
  };

  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      remainder += chunk;
      let idx = remainder.indexOf("\n");
      while (idx >= 0) {
        pushLine(remainder.slice(0, idx));
        remainder = remainder.slice(idx + 1);
        idx = remainder.indexOf("\n");
      }
      if (remainder.length > 8192) {
        pushLine(remainder);
        remainder = "";
      }
    });
    child.stderr.on("end", () => {
      if (remainder.trim()) {
        pushLine(remainder);
        remainder = "";
      }
    });
    child.stderr.on("error", () => {
      // Ignore broken pipe errors during forced shutdown.
    });
  }

  return {
    lines: () => [...ring],
  };
}
