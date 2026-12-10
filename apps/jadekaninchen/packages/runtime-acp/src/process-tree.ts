import { execFile, execFileSync, type ChildProcess } from 'node:child_process';

const FORBIDDEN_ENV_KEYS = new Set([
  'MONDCHAT_ACCOUNT_KEY',
  'JADEKANINCHEN_ACCOUNT_KEY',
  'ONEBOT_ACCESS_TOKEN',
]);

/**
 * Strips MondChat account keys and secret env vars before spawning an ACP agent process.
 */
export function sanitizeChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (FORBIDDEN_ENV_KEYS.has(upper) || upper.startsWith('JK_SECRET_')) {
      continue;
    }
    result[key] = value;
  }
  for (const [key, value] of Object.entries(extraEnv)) {
    const upper = key.toUpperCase();
    if (FORBIDDEN_ENV_KEYS.has(upper) || upper.startsWith('JK_SECRET_')) {
      continue;
    }
    result[key] = value;
  }
  return result;
}

/**
 * Force-kills an entire process tree (cross-platform):
 * - Windows: `taskkill /PID <pid> /T /F`
 * - POSIX: `process.kill(-pid, 'SIGKILL')` (requires `detached: true` on spawn)
 */
export async function killProcessTree(pid: number | undefined): Promise<void> {
  if (!pid || pid <= 0) return;

  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 10_000 },
        () => resolve(),
      );
    });
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already exited
    }
  }
}

export function killProcessTreeSync(pid: number | undefined): void {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5_000,
        stdio: 'ignore',
      });
    } catch {
      // already exited
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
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
  let remainder = '';

  const pushLine = (line: string) => {
    const trimmed = line.replace(/\r$/, '');
    if (!trimmed) return;
    ring.push(trimmed);
    if (ring.length > maxLines) {
      ring.splice(0, ring.length - maxLines);
    }
    onLine?.(trimmed);
  };

  if (child.stderr) {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      remainder += chunk;
      let idx = remainder.indexOf('\n');
      while (idx >= 0) {
        pushLine(remainder.slice(0, idx));
        remainder = remainder.slice(idx + 1);
        idx = remainder.indexOf('\n');
      }
      if (remainder.length > 8192) {
        pushLine(remainder);
        remainder = '';
      }
    });
    child.stderr.on('end', () => {
      if (remainder.trim()) {
        pushLine(remainder);
        remainder = '';
      }
    });
    child.stderr.on('error', () => {
      // Ignore broken pipe errors during forced shutdown.
    });
  }

  return {
    lines: () => [...ring],
  };
}
