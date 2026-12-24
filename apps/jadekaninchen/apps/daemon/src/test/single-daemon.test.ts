import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../cli.js",
);

interface RunningDaemon {
  child: ChildProcess;
  exited: Promise<unknown>;
  stderr: () => string;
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
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  return { child, exited: once(child, "exit"), stderr: () => stderr };
}

async function waitUntilReady(daemon: RunningDaemon): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let stdout = "";
    daemon.child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (/JK_DAEMON_READY|daemon running/.test(stdout)) resolve();
    });
    void daemon.exited.then(() =>
      reject(new Error(`daemon exited before ready: ${daemon.stderr()}`)),
    );
  });
}

function pidInFile(home: string): number {
  return (
    JSON.parse(fs.readFileSync(path.join(home, "daemon.pid"), "utf8")) as {
      pid: number;
    }
  ).pid;
}

async function withHome(
  run: (home: string, track: (d: RunningDaemon) => RunningDaemon) => unknown,
): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jadekaninchen-single-"));
  const started: RunningDaemon[] = [];
  try {
    await run(home, (d) => {
      started.push(d);
      return d;
    });
  } finally {
    for (const d of started) {
      if (d.child.exitCode === null && d.child.signalCode === null) {
        d.child.kill("SIGKILL");
      }
      await d.exited;
    }
    fs.rmSync(home, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
  }
}

describe("One daemon per home directory", { timeout: 60_000 }, () => {
  it("exits when the desktop shell that holds its stdin goes away", async () => {
    await withHome(async (home, track) => {
      const daemon = track(startDaemon(home, true));
      await waitUntilReady(daemon);
      // A crashed shell takes every pipe end with it.
      daemon.child.stdout?.destroy();
      daemon.child.stderr?.destroy();
      daemon.child.stdin?.destroy();
      await daemon.exited;
      assert.equal(daemon.child.exitCode, 0);
      assert.equal(fs.existsSync(path.join(home, "daemon.pid")), false);
    });
  });

  it("replaces a leftover desktop-managed daemon", async () => {
    await withHome(async (home, track) => {
      const leftover = track(startDaemon(home, true));
      await waitUntilReady(leftover);
      const next = track(startDaemon(home, true));
      await waitUntilReady(next);
      await leftover.exited;
      assert.equal(pidInFile(home), next.child.pid);
      assert.equal(next.child.exitCode, null);
    });
  });

  it("refuses to start next to a daemon started from the command line", async () => {
    await withHome(async (home, track) => {
      const first = track(startDaemon(home, false));
      await waitUntilReady(first);
      const second = track(startDaemon(home, true));
      await second.exited;
      assert.equal(second.child.exitCode, 1);
      assert.match(second.stderr(), /already uses this data directory/);
      assert.equal(first.child.exitCode, null);
      assert.equal(pidInFile(home), first.child.pid);
    });
  });
});
