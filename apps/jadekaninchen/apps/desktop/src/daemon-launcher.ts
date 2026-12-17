import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopControlClient } from "./control-client.js";

export interface DaemonLauncherOptions {
  host?: string;
  /** Port to bind or attach to. Default `0` = OS-assigned ephemeral random port on loopback. */
  port?: number;
  homeDir?: string;
  daemonCliPath?: string;
  nodeExecPath?: string;
  wsProtoPath?: string;
  webDistDir?: string;
  expectedVersion?: string;
  startupTimeoutMs?: number;
  onUnexpectedExit?: (info: {
    pid: number | null;
    code: number | null;
    signal: NodeJS.Signals | null;
    stderrTail: string[];
  }) => void;
}

export class DaemonVersionMismatchError extends Error {
  readonly phase = "version-lockstep" as const;
  readonly shellVersion: string;
  readonly daemonVersion: string;

  constructor(shellVersion: string, daemonVersion: string) {
    super(
      `Version lockstep check failed: desktop shell (${shellVersion}) does not match daemon (${daemonVersion}). Startup refused; please reinstall or update the full package.`,
    );
    this.name = "DaemonVersionMismatchError";
    this.shellVersion = shellVersion;
    this.daemonVersion = daemonVersion;
  }
}

export class DaemonLaunchError extends Error {
  readonly phase = "daemon-start" as const;
  readonly stderrTail: string[];

  constructor(message: string, stderrTail: string[] = []) {
    super(message);
    this.name = "DaemonLaunchError";
    this.stderrTail = stderrTail;
  }
}

export function verifyVersionLockstep(
  shellVersion: string,
  daemonVersion: string | undefined,
): void {
  const expected = shellVersion.trim();
  const actual = (daemonVersion ?? "").trim();
  if (!expected) return;
  if (!actual || actual !== expected) {
    throw new DaemonVersionMismatchError(expected, actual || "unknown");
  }
}

function resolveDefaultHomeDir(override?: string): string {
  if (override?.trim()) return path.resolve(override.trim());
  if (process.env.JADEKANINCHEN_HOME?.trim())
    return path.resolve(process.env.JADEKANINCHEN_HOME.trim());
  if (process.platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, "Jadekaninchen");
  }
  return path.join(os.homedir(), ".jadekaninchen");
}

function readControlTokenFromPidFile(homeDir: string): string {
  const pidFile = path.join(homeDir, "daemon.pid");
  if (!fs.existsSync(pidFile)) return "";
  try {
    const info = JSON.parse(fs.readFileSync(pidFile, "utf8")) as {
      token?: string;
    };
    return typeof info.token === "string" ? info.token : "";
  } catch {
    return "";
  }
}

export function buildDaemonSpawnEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extra?: {
    wsProtoPath?: string;
    webDistDir?: string;
    controlToken?: string;
    omitTokenFromPidFile?: boolean;
  },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    // Crucial in Electron main process: forces Electron's `process.execPath` to run as headless Node.js
    // instead of spawning a duplicate Electron GUI app instance!
    ELECTRON_RUN_AS_NODE: "1",
  };
  if (extra?.wsProtoPath) {
    env.MONDCHAT_WS_PROTO_PATH = extra.wsProtoPath;
  }
  if (extra?.webDistDir) {
    env.JK_WEB_DIST_DIR = extra.webDistDir;
  }
  if (extra?.controlToken) {
    env.JK_CONTROL_TOKEN = extra.controlToken;
  }
  if (extra?.omitTokenFromPidFile) {
    env.JK_OMIT_PID_TOKEN = "1";
  }
  return env;
}

/**
 * Kills an entire process tree so the daemon and any ACP child processes never become orphans.
 * - Windows: `taskkill /PID <pid> /T /F`
 * - POSIX: `process.kill(-pid, 'SIGKILL')` (with fallback to `process.kill(pid, 'SIGKILL')`)
 */
export async function killDaemonProcessTree(
  pid: number | undefined,
): Promise<void> {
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

export function killDaemonProcessTreeSync(pid: number | undefined): void {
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

function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once("exit", onExit);
  });
}

export interface EnsureRunningResult {
  client: DesktopControlClient;
  spawnedByDesktop: boolean;
  controlUrl: string;
  controlToken: string;
  daemonVersion: string;
}

/**
 * Ensures the managed headless daemon is reachable on `127.0.0.1`:
 * - Default mode (`port === 0`): spawns a dedicated daemon on an OS-assigned ephemeral loopback port
 *   with a fresh 256-bit in-memory token (never written to `daemon.pid`, never passed to renderer).
 * - Explicit port mode (`port > 0`, e.g. dev/debug): attaches if already running, otherwise spawns on that port.
 * - Verifies exact version lockstep (`daemon.version === expectedVersion`).
 * - On shutdown, requests graceful `/api/shutdown` first and force-kills the whole process tree if needed.
 */
export class DaemonLauncher {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly homeDir: string;
  private readonly daemonCliPath: string;
  private readonly nodeExecPath: string;
  private readonly wsProtoPath?: string;
  private readonly webDistDir?: string;
  private readonly expectedVersion?: string;
  private readonly startupTimeoutMs: number;
  private readonly onUnexpectedExit?: DaemonLauncherOptions["onUnexpectedExit"];
  private spawnedChild: ChildProcess | null = null;
  private intentionalStop = false;
  private activeUrl: string;
  private activeToken = "";
  private lastStderrTail: string[] = [];

  constructor(options: DaemonLauncherOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 0;
    this.homeDir = resolveDefaultHomeDir(options.homeDir);
    this.daemonCliPath =
      options.daemonCliPath ??
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../daemon/dist/cli.js",
      );
    this.nodeExecPath = options.nodeExecPath ?? process.execPath;
    this.wsProtoPath = options.wsProtoPath;
    this.webDistDir = options.webDistDir;
    this.expectedVersion = options.expectedVersion;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 12_000;
    this.onUnexpectedExit = options.onUnexpectedExit;
    this.activeUrl = `http://${this.host}:${this.requestedPort}`;
  }

  get controlUrl(): string {
    return this.activeUrl;
  }

  get controlToken(): string {
    return this.activeToken;
  }

  get dataDir(): string {
    return this.homeDir;
  }

  get logFilePath(): string {
    return path.join(this.homeDir, "daemon.log");
  }

  get ownedPid(): number | null {
    return this.spawnedChild?.pid ?? null;
  }

  get stderrTail(): string[] {
    return [...this.lastStderrTail];
  }

  async ensureRunning(): Promise<EnsureRunningResult> {
    // Only probe an existing external daemon when an explicit fixed port (> 0) was requested.
    if (this.requestedPort > 0) {
      const fixedUrl = `http://${this.host}:${this.requestedPort}`;
      const existingToken = readControlTokenFromPidFile(this.homeDir);
      const probeClient = new DesktopControlClient({
        baseUrl: fixedUrl,
        controlToken: existingToken,
      });
      try {
        const health = await probeClient.health();
        if (this.expectedVersion) {
          verifyVersionLockstep(this.expectedVersion, health.version);
        }
        this.activeUrl = fixedUrl;
        this.activeToken = existingToken;
        return {
          client: probeClient,
          spawnedByDesktop: false,
          controlUrl: fixedUrl,
          controlToken: existingToken,
          daemonVersion: health.version ?? "",
        };
      } catch (err) {
        if (err instanceof DaemonVersionMismatchError) {
          throw err;
        }
        // Not yet running -> spawn bundled headless daemon
      }
    }

    if (!fs.existsSync(this.daemonCliPath)) {
      throw new DaemonLaunchError(
        `Daemon entry script not found: ${this.daemonCliPath}`,
      );
    }

    const ephemeralToken = randomBytes(32).toString("hex");
    const args = [
      this.daemonCliPath,
      "start",
      "--host",
      this.host,
      "--port",
      String(this.requestedPort),
      "--home",
      this.homeDir,
    ];

    this.intentionalStop = false;
    this.lastStderrTail = [];
    const child = spawn(this.nodeExecPath, args, {
      env: buildDaemonSpawnEnv(process.env, {
        wsProtoPath: this.wsProtoPath,
        webDistDir: this.webDistDir,
        controlToken: ephemeralToken,
        omitTokenFromPidFile: true,
      }),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.spawnedChild = child;

    let readyPort: number | null =
      this.requestedPort > 0 ? this.requestedPort : null;
    let readyVersion: string | undefined;
    let stdoutBuf = "";
    if (child.stdout) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdoutBuf += chunk;
        let idx = stdoutBuf.indexOf("\n");
        while (idx >= 0) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (line.startsWith("JK_DAEMON_READY ")) {
            try {
              const info = JSON.parse(
                line.slice("JK_DAEMON_READY ".length),
              ) as {
                port?: number;
                version?: string;
              };
              if (typeof info.port === "number" && info.port > 0) {
                readyPort = info.port;
              }
              if (typeof info.version === "string") {
                readyVersion = info.version;
              }
            } catch {
              // ignore malformed handshake line
            }
          }
          idx = stdoutBuf.indexOf("\n");
        }
      });
      child.stdout.on("error", () => {
        // ignore broken pipe
      });
    }

    const stderrTail: string[] = [];
    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        for (const rawLine of chunk.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          stderrTail.push(line);
          if (stderrTail.length > 30) stderrTail.shift();
          this.lastStderrTail = [...stderrTail];
        }
      });
      child.stderr.on("error", () => {
        // ignore broken pipe during shutdown
      });
    }

    let startupDone = false;
    let earlyFailure: Error | null = null;
    child.once("error", (err) => {
      earlyFailure = new DaemonLaunchError(
        `Failed to start daemon: ${err.message}`,
        [...stderrTail],
      );
    });
    child.once("exit", (code, signal) => {
      if (!startupDone) {
        const detail =
          stderrTail.length > 0 ? `\n${stderrTail.slice(-5).join("\n")}` : "";
        earlyFailure = new DaemonLaunchError(
          `Daemon exited before becoming ready (code=${code ?? "null"}, signal=${signal ?? "null"})${detail}`,
          [...stderrTail],
        );
        return;
      }
      if (!this.intentionalStop) {
        const pid = child.pid ?? null;
        if (this.spawnedChild === child) {
          this.spawnedChild = null;
        }
        this.onUnexpectedExit?.({
          pid,
          code,
          signal,
          stderrTail: [...stderrTail],
        });
      }
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (earlyFailure) {
        this.spawnedChild = null;
        throw earlyFailure;
      }
      if (readyPort && readyPort > 0) {
        const url = `http://${this.host}:${readyPort}`;
        const authedClient = new DesktopControlClient({
          baseUrl: url,
          controlToken: ephemeralToken,
        });
        try {
          const health = await authedClient.health();
          const daemonVersion = health.version ?? readyVersion ?? "";
          if (this.expectedVersion) {
            verifyVersionLockstep(this.expectedVersion, daemonVersion);
          }
          startupDone = true;
          this.activeUrl = url;
          this.activeToken = ephemeralToken;
          return {
            client: authedClient,
            spawnedByDesktop: true,
            controlUrl: url,
            controlToken: ephemeralToken,
            daemonVersion,
          };
        } catch (err) {
          if (err instanceof DaemonVersionMismatchError) {
            await this.stopIfOwned();
            throw err;
          }
          // Not ready yet, keep polling until deadline
        }
      }
      await new Promise((r) => setTimeout(r, 120));
    }

    const tailInfo =
      stderrTail.length > 0 ? `\n${stderrTail.slice(-5).join("\n")}` : "";
    await this.stopIfOwned();
    throw new DaemonLaunchError(
      `Daemon did not pass health check within ${Math.round(this.startupTimeoutMs / 1000)}s${tailInfo}`,
      [...stderrTail],
    );
  }

  async stopIfOwned(): Promise<void> {
    const child = this.spawnedChild;
    if (!child) return;
    this.intentionalStop = true;
    this.spawnedChild = null;

    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }

    if (this.activeUrl && this.activeToken) {
      const client = new DesktopControlClient({
        baseUrl: this.activeUrl,
        controlToken: this.activeToken,
      });
      try {
        await client.shutdownDaemon();
        const exited = await waitForChildExit(child, 3_000);
        if (exited) return;
      } catch {
        // Fall through to force-kill entire process tree
      }
    }

    await killDaemonProcessTree(child.pid);
  }

  stopIfOwnedSync(): void {
    const child = this.spawnedChild;
    if (!child) return;
    this.intentionalStop = true;
    this.spawnedChild = null;
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    killDaemonProcessTreeSync(child.pid);
  }
}
