import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../cli.js",
);
const READY_PATTERN = /JK_DAEMON_READY|daemon running/;
const READY_TIMEOUT_MS = 30_000;
const EXIT_TIMEOUT_MS = 10_000;
const CLEANUP_EXIT_TIMEOUT_MS = 5_000;

interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface RunningDaemon {
  child: ChildProcess;
  exited: Promise<ExitResult>;
  stdout: () => string;
  stderr: () => string;
  spawnError: () => Error | null;
}

function tail(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "<empty>";
  return trimmed.length > 1_000 ? trimmed.slice(-1_000) : trimmed;
}

function startDaemon(home: string, managedByDesktop: boolean): RunningDaemon {
  const child = spawn(
    process.execPath,
    [CLI_PATH, "start", "--port", "0", "--home", home],
    {
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        ...(managedByDesktop
          ? {
              JK_CONTROL_TOKEN: "test-token",
              JK_OMIT_PID_TOKEN: "1",
              JK_EXIT_ON_STDIN_CLOSE: "1",
            }
          : {}),
      },
    },
  );
  let stdout = "";
  let stderr = "";
  let spawnError: Error | null = null;
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const exited = new Promise<ExitResult>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (err) => {
      spawnError = err;
      resolve({ code: null, signal: null });
    });
  });
  return {
    child,
    exited,
    stdout: () => stdout,
    stderr: () => stderr,
    spawnError: () => spawnError,
  };
}

function checkSpawnError(daemon: RunningDaemon, label: string): void {
  const err = daemon.spawnError();
  if (err) {
    throw new Error(`${label} failed to spawn: ${err.message}`);
  }
}

async function waitUntilReady(
  daemon: RunningDaemon,
  label: string,
  timeoutMs = READY_TIMEOUT_MS,
): Promise<void> {
  if (READY_PATTERN.test(daemon.stdout())) return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      daemon.child.stdout?.off("data", onData);
      if (error) reject(error);
      else resolve();
    };
    const onData = () => {
      if (READY_PATTERN.test(daemon.stdout())) finish();
    };
    const timer = setTimeout(() => {
      finish(
        new Error(
          `${label} was not ready within ${timeoutMs}ms; stdout=${tail(daemon.stdout())} stderr=${tail(daemon.stderr())}`,
        ),
      );
    }, timeoutMs);
    daemon.child.stdout?.on("data", onData);
    void daemon.exited.then(() => {
      const err = daemon.spawnError();
      finish(
        new Error(
          `${label} exited before ready${err ? ` (${err.message})` : ""}; stdout=${tail(daemon.stdout())} stderr=${tail(daemon.stderr())}`,
        ),
      );
    });
  });
}

function waitForExit(
  daemon: RunningDaemon,
  label: string,
  timeoutMs = EXIT_TIMEOUT_MS,
): Promise<ExitResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `${label} did not exit within ${timeoutMs}ms; stdout=${tail(daemon.stdout())} stderr=${tail(daemon.stderr())}`,
        ),
      );
    }, timeoutMs);
    void daemon.exited.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function pidInFile(home: string): number {
  return (
    JSON.parse(fs.readFileSync(path.join(home, "daemon.pid"), "utf8")) as {
      pid: number;
    }
  ).pid;
}

function forceKillTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const result = spawnSync(
      "taskkill",
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore", timeout: 5_000 },
    );
    if (result.status === 0) return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited.
  }
}

function destroyStreams(daemon: RunningDaemon): void {
  daemon.child.stdin?.destroy();
  daemon.child.stdout?.destroy();
  daemon.child.stderr?.destroy();
}

async function waitForExitWithin(
  daemon: RunningDaemon,
  timeoutMs: number,
): Promise<boolean> {
  if (daemon.child.exitCode !== null || daemon.child.signalCode !== null) {
    return true;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      daemon.exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function stopDaemon(daemon: RunningDaemon): Promise<void> {
  const label = `daemon PID ${daemon.child.pid ?? "unknown"}`;
  if (daemon.child.exitCode === null && daemon.child.signalCode === null) {
    forceKillTree(daemon.child);
    let exited = await waitForExitWithin(daemon, CLEANUP_EXIT_TIMEOUT_MS);
    if (!exited) {
      try {
        daemon.child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
      exited = await waitForExitWithin(daemon, 1_000);
    }
    if (!exited) {
      destroyStreams(daemon);
      daemon.child.unref();
      throw new Error(
        `${label} did not exit during cleanup; stdout=${tail(daemon.stdout())} stderr=${tail(daemon.stderr())}`,
      );
    }
  }
  destroyStreams(daemon);
  daemon.child.unref();
}

async function withHome(
  run: (home: string, track: (d: RunningDaemon) => RunningDaemon) => unknown,
): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jadekaninchen-single-"));
  const started: RunningDaemon[] = [];
  let failure: unknown;
  try {
    await run(home, (d) => {
      started.push(d);
      return d;
    });
  } catch (err) {
    failure = err;
  }
  const cleanupErrors: unknown[] = [];
  for (const d of started) {
    try {
      await stopDaemon(d);
    } catch (err) {
      cleanupErrors.push(err);
    }
  }
  try {
    fs.rmSync(home, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
  } catch (err) {
    cleanupErrors.push(err);
  }
  if (failure !== undefined) throw failure;
  if (cleanupErrors.length > 0) throw cleanupErrors[0];
}

describe("One daemon per home directory", { timeout: 60_000 }, () => {
  it("exits when the desktop shell that holds its stdin goes away", async () => {
    await withHome(async (home, track) => {
      const daemon = track(startDaemon(home, true));
      await waitUntilReady(daemon, "daemon");
      // A crashed shell takes every pipe end with it.
      daemon.child.stdout?.destroy();
      daemon.child.stderr?.destroy();
      daemon.child.stdin?.destroy();
      const result = await waitForExit(daemon, "daemon");
      assert.equal(result.code, 0);
      assert.equal(fs.existsSync(path.join(home, "daemon.pid")), false);
    });
  });

  it("replaces a leftover desktop-managed daemon", async () => {
    await withHome(async (home, track) => {
      const leftover = track(startDaemon(home, true));
      await waitUntilReady(leftover, "leftover daemon");
      const next = track(startDaemon(home, true));
      await waitUntilReady(next, "replacement daemon");
      await waitForExit(leftover, "replaced daemon");
      assert.equal(pidInFile(home), next.child.pid);
      assert.equal(next.child.exitCode, null);
    });
  });

  it("refuses to start next to a daemon started from the command line", async () => {
    await withHome(async (home, track) => {
      const first = track(startDaemon(home, false));
      await waitUntilReady(first, "command-line daemon");
      const second = track(startDaemon(home, true));
      const result = await waitForExit(second, "rejected daemon");
      assert.equal(result.code, 1);
      assert.match(second.stderr(), /already uses this data directory/);
      assert.equal(first.child.exitCode, null);
      assert.equal(pidInFile(home), first.child.pid);
    });
  });
});
