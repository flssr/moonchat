import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopControlClient } from './control-client.js';

export interface DaemonLauncherOptions {
  host?: string;
  port?: number;
  homeDir?: string;
  daemonCliPath?: string;
  nodeExecPath?: string;
}

function resolveDefaultHomeDir(override?: string): string {
  if (override?.trim()) return path.resolve(override.trim());
  if (process.env.JADEKANINCHEN_HOME?.trim()) return path.resolve(process.env.JADEKANINCHEN_HOME.trim());
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Jadekaninchen');
  }
  return path.join(os.homedir(), '.jadekaninchen');
}

function readControlTokenFromPidFile(homeDir: string): string {
  const pidFile = path.join(homeDir, 'daemon.pid');
  if (!fs.existsSync(pidFile)) return '';
  try {
    const info = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { token?: string };
    return typeof info.token === 'string' ? info.token : '';
  } catch {
    return '';
  }
}

export function buildDaemonSpawnEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...baseEnv,
    // Crucial in Electron main process: forces Electron's `process.execPath` to run as headless Node.js
    // instead of spawning a duplicate Electron GUI app instance!
    ELECTRON_RUN_AS_NODE: '1',
  };
}

/**
 * Ensures the headless daemon is reachable on `127.0.0.1`:
 * - If a headless daemon is already running, attaches to it without spawning a duplicate.
 * - Otherwise spawns the sibling headless daemon CLI using `ELECTRON_RUN_AS_NODE=1` and waits for `/api/health`.
 */
export class DaemonLauncher {
  private readonly host: string;
  private readonly port: number;
  private readonly homeDir: string;
  private readonly daemonCliPath: string;
  private readonly nodeExecPath: string;
  private spawnedChild: ChildProcess | null = null;

  constructor(options: DaemonLauncherOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 17890;
    this.homeDir = resolveDefaultHomeDir(options.homeDir);
    this.daemonCliPath =
      options.daemonCliPath ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../daemon/dist/cli.js');
    this.nodeExecPath = options.nodeExecPath ?? process.execPath;
  }

  get controlUrl(): string {
    return `http://${this.host}:${this.port}`;
  }

  async ensureRunning(): Promise<{ client: DesktopControlClient; spawnedByDesktop: boolean }> {
    const existingToken = readControlTokenFromPidFile(this.homeDir);
    const probeClient = new DesktopControlClient({
      baseUrl: this.controlUrl,
      controlToken: existingToken,
    });
    try {
      await probeClient.health();
      return { client: probeClient, spawnedByDesktop: false };
    } catch {
      // Not yet running -> spawn headless daemon if CLI exists
    }

    if (!fs.existsSync(this.daemonCliPath)) {
      throw new Error(
        `Daemon CLI not found at ${this.daemonCliPath}. Build workspace first (pnpm run build) or start headless daemon manually.`,
      );
    }

    const args = [
      this.daemonCliPath,
      'start',
      '--host',
      this.host,
      '--port',
      String(this.port),
      '--home',
      this.homeDir,
    ];

    const child = spawn(this.nodeExecPath, args, {
      env: buildDaemonSpawnEnv(process.env),
      stdio: 'ignore',
      windowsHide: true,
    });
    this.spawnedChild = child;

    let earlyFailure: Error | null = null;
    child.once('error', (err) => {
      earlyFailure = new Error(`Failed to spawn headless daemon: ${err.message}`);
    });
    child.once('exit', (code, signal) => {
      earlyFailure = new Error(
        `Headless daemon exited before becoming healthy (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
    });

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (earlyFailure) {
        this.spawnedChild = null;
        throw earlyFailure;
      }
      try {
        await probeClient.health();
        const token = readControlTokenFromPidFile(this.homeDir);
        const authedClient = new DesktopControlClient({
          baseUrl: this.controlUrl,
          controlToken: token,
        });
        return { client: authedClient, spawnedByDesktop: true };
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    await this.stopIfOwned();
    throw new Error(`Headless daemon did not become healthy at ${this.controlUrl} within 10s`);
  }

  async stopIfOwned(): Promise<void> {
    if (!this.spawnedChild) return;
    const token = readControlTokenFromPidFile(this.homeDir);
    const client = new DesktopControlClient({ baseUrl: this.controlUrl, controlToken: token });
    try {
      await client.shutdownDaemon();
    } catch {
      this.spawnedChild.kill();
    }
    this.spawnedChild = null;
  }
}
