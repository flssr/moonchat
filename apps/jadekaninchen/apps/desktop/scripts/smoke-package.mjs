import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const DEFAULT_UNPACKED_DIR = path.join(
  WORKSPACE_ROOT,
  "release",
  "win-unpacked",
);

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

/** A console build opens a terminal window next to the app, and closing it kills the app. */
function assertGuiSubsystem(exePath) {
  const exe = fs.readFileSync(exePath);
  // PE header offset is at 0x3c; Subsystem is 68 bytes into the optional header.
  const subsystem = exe.readUInt16LE(exe.readUInt32LE(0x3c) + 24 + 68);
  if (subsystem !== 2) {
    throw new Error(
      `Packaged exe must use the Windows GUI subsystem (2), got ${subsystem}`,
    );
  }
}

/** Without the linked icon resource, Explorer and the taskbar fall back to the generic icon. */
function assertAppIcon(exePath, unpackedDir) {
  const png = fs.readFileSync(
    path.join(unpackedDir, "resources", "assets", "icon.png"),
  );
  if (!fs.readFileSync(exePath).includes(png)) {
    throw new Error("Packaged exe does not embed the app icon");
  }
}

function runSceneSmoke(exePath, outDir, scene) {
  const treePath = path.join(outDir, `${scene}-tree.json`);
  const res = spawnSync(exePath, ["--scene", scene, "--tree", treePath], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, JADEKANINCHEN_HOME: path.join(outDir, "ui-home") },
  });
  if (res.error) {
    throw new Error(`Failed to launch packaged exe: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(
      `Packaged exe --scene ${scene} --tree exited with ${res.status}: ${res.stderr || res.stdout}`,
    );
  }
  if (!fs.existsSync(treePath)) {
    throw new Error(`Packaged exe did not write tree JSON: ${treePath}`);
  }
  const raw = fs.readFileSync(treePath, "utf8");
  if (raw.trim().length === 0) {
    throw new Error(`Packaged exe wrote empty tree JSON: ${treePath}`);
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Packaged exe wrote invalid tree JSON object: ${treePath}`);
  }
  return { scene, bytes: Buffer.byteLength(raw, "utf8") };
}

function waitForReadyLine(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const signal = AbortSignal.timeout(timeoutMs);
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn(value);
    };
    const onAbort = () => {
      finish(
        reject,
        new Error(
          `Timed out waiting for JK_DAEMON_READY (stdout=${stdout.trim()}, stderr=${stderr.trim()})`,
        ),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith("JK_DAEMON_READY ")) {
          finish(resolve, JSON.parse(line.slice("JK_DAEMON_READY ".length)));
          return;
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.once("exit", (code, exitSignal) => {
      finish(
        reject,
        new Error(
          `Daemon exited before ready (code=${code}, signal=${exitSignal}, stderr=${stderr.trim()})`,
        ),
      );
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve, reject) => {
    let settled = false;
    const signal = AbortSignal.timeout(timeoutMs);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Daemon did not exit within shutdown timeout"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(code);
    });
  });
}

function spawnPackagedDaemon(unpackedDir, homeDir, token) {
  const nodeExe = path.join(unpackedDir, "resources", "node", "node.exe");
  const daemonCli = path.join(
    unpackedDir,
    "resources",
    "daemon",
    "dist",
    "cli.js",
  );
  return spawn(
    nodeExe,
    [
      daemonCli,
      "start",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--home",
      homeDir,
    ],
    {
      env: {
        ...process.env,
        JK_CONTROL_TOKEN: token,
        JK_OMIT_PID_TOKEN: "1",
        JK_EXIT_ON_STDIN_CLOSE: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
}

/**
 * Two daemons on one home dir would answer every message twice: a new one must replace a
 * leftover, and a daemon must exit once the shell holding its stdin is gone.
 */
async function runSingleDaemonSmoke(unpackedDir, outDir) {
  const homeDir = path.join(outDir, "single-daemon-home");
  fs.mkdirSync(homeDir, { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  const children = [];
  try {
    const leftover = spawnPackagedDaemon(unpackedDir, homeDir, token);
    children.push(leftover);
    await waitForReadyLine(leftover, 15_000);
    const next = spawnPackagedDaemon(unpackedDir, homeDir, token);
    children.push(next);
    await waitForReadyLine(next, 15_000);
    await waitForExit(leftover, 5000);
    next.stdin.end();
    const exitCode = await waitForExit(next, 8000);
    if (exitCode !== 0) {
      throw new Error(`Daemon exited non-zero after stdin close: ${exitCode}`);
    }
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
}

async function runDaemonSmoke(unpackedDir, outDir, expectedVersion) {
  const homeDir = path.join(outDir, "daemon-home");
  fs.mkdirSync(homeDir, { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  const child = spawnPackagedDaemon(unpackedDir, homeDir, token);

  try {
    const ready = await waitForReadyLine(child, 15_000);
    if (ready.version !== expectedVersion) {
      throw new Error(
        `Daemon version mismatch: got ${ready.version}, expected ${expectedVersion}`,
      );
    }
    const base = `http://${ready.host}:${ready.port}`;
    const healthRes = await fetch(`${base}/api/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!healthRes.ok) {
      throw new Error(`Daemon /api/health failed: HTTP ${healthRes.status}`);
    }
    const statusRes = await fetch(`${base}/api/status`, {
      headers: { "x-jk-token": token },
      signal: AbortSignal.timeout(5000),
    });
    if (!statusRes.ok) {
      throw new Error(`Daemon /api/status failed: HTTP ${statusRes.status}`);
    }
    const pidFile = path.join(homeDir, "daemon.pid");
    if (fs.existsSync(pidFile)) {
      const pidText = fs.readFileSync(pidFile, "utf8");
      if (pidText.includes(token)) {
        throw new Error("Control token leaked into daemon.pid");
      }
    }
    const shutdownRes = await fetch(`${base}/api/shutdown`, {
      method: "POST",
      headers: { "x-jk-token": token },
      signal: AbortSignal.timeout(5000),
    });
    if (!shutdownRes.ok) {
      throw new Error(
        `Daemon /api/shutdown failed: HTTP ${shutdownRes.status}`,
      );
    }
    const exitCode = await waitForExit(child, 5000);
    if (exitCode !== 0) {
      throw new Error(`Daemon exited non-zero after shutdown: ${exitCode}`);
    }
    return { port: ready.port, version: ready.version, exitCode };
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const unpackedDir = getArgValue(args, "--dir") || DEFAULT_UNPACKED_DIR;
  const exePath = path.join(unpackedDir, "Jadekaninchen.exe");
  const noticesPath = path.join(unpackedDir, "THIRD-PARTY-NOTICES.txt");
  const pkg = JSON.parse(
    fs.readFileSync(path.join(WORKSPACE_ROOT, "package.json"), "utf8"),
  );

  for (const required of [exePath, noticesPath]) {
    if (!fs.existsSync(required) || fs.statSync(required).size === 0) {
      throw new Error(`Missing or empty packaged artifact: ${required}`);
    }
  }

  assertGuiSubsystem(exePath);
  console.log("[smoke] Packaged exe opens no console window.");
  assertAppIcon(exePath, unpackedDir);
  console.log("[smoke] Packaged exe embeds the app icon.");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-pkg-smoke-"));
  try {
    const overview = runSceneSmoke(exePath, tmpDir, "overview");
    console.log(
      `[smoke] Scene ${overview.scene} OK (${overview.bytes} bytes tree JSON).`,
    );
    const daemon = await runDaemonSmoke(unpackedDir, tmpDir, pkg.version);
    console.log(
      `[smoke] Packaged daemon OK (v${daemon.version}, port=${daemon.port}, shutdown exit=${daemon.exitCode}).`,
    );
    await runSingleDaemonSmoke(unpackedDir, tmpDir);
    console.log(
      "[smoke] A new daemon replaces a leftover one and exits with its shell.",
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error(
      `[smoke] FAILED: ${err instanceof Error ? err.message : err}`,
    );
    process.exit(1);
  });
}
