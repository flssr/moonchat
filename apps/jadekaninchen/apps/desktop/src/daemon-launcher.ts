import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DesktopControlClient } from './control-client.js';

export interface DaemonLauncherOptions {
  host?: string;
  port?: number;
  homeDir?: string;
  daemonCliPath?: string;
}

/**
 * Ensures the headless daemon is reachable on `127.0.0.1`:
 * - If a headless daemon is already running, attaches to it without spawning a duplicate.
 * - Otherwise spawns the sibling headless daemon CLI in the background and waits for `/api/health`.
 */
export class DaemonLauncher {
  private readonly host: string;
  private readonly port: number;
  private readonly homeDir?: string;
  private readonly daemonCliPath: string;
  private spawnedChild: ChildProcess | null = null;

  constructor(options: DaemonLauncherOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 17890;
    this.homeDir = options.homeDir;
    this.daemonCliPath =
      options.daemonCliPath ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../daemon/dist/cli.js');
  }

  get controlUrl(): string {
    return `http://${this.host}:${this.port}`;
  }

  async ensureRunning(): Promise<{ client: DesktopControlClient; spawnedByDesktop: boolean }> {
    const client = new DesktopControlClient({ baseUrl: this.controlUrl });
    try {
      await client.health();
      return { client, spawnedByDesktop: false };
    } catch {
      // Not yet running -> spawn headless daemon if CLI exists
    }

    if (!fs.existsSync(this.daemonCliPath)) {
      throw new Error(
        `Daemon CLI not found at ${this.daemonCliPath}. Build workspace first (pnpm run build) or start headless daemon manually.`,
      );
    }

    const args = [this.daemonCliPath, 'start', '--host', this.host, '--port', String(this.port)];
    if (this.homeDir) {
      args.push('--home', this.homeDir);
    }

    const child = spawn(process.execPath, args, {
      stdio: 'ignore',
      windowsHide: true,
    });
    this.spawnedChild = child;

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        await client.health();
        return { client, spawnedByDesktop: true };
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    throw new Error(`Headless daemon did not become healthy at ${this.controlUrl} within 10s`);
  }

  async stopIfOwned(): Promise<void> {
    if (!this.spawnedChild) return;
    const client = new DesktopControlClient({ baseUrl: this.controlUrl });
    try {
      await client.shutdownDaemon();
    } catch {
      this.spawnedChild.kill();
    }
    this.spawnedChild = null;
  }
}
