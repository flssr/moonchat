import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const DESKTOP_MANIFEST = path.join(DESKTOP_DIR, "Cargo.toml");
const DAEMON_CLI = path.join(
  WORKSPACE_ROOT,
  "apps",
  "daemon",
  "dist",
  "cli.js",
);
const TSC_BIN = path.join(
  WORKSPACE_ROOT,
  "node_modules",
  "typescript",
  "bin",
  "tsc",
);
const COPY_PERSONAS = path.join(
  WORKSPACE_ROOT,
  "packages",
  "companion",
  "scripts",
  "copy-personas.mjs",
);

const RUNE_REPO = "https://github.com/anomalyco/rune";
const RUNE_REV = "c43facd477adbae0c5ea95717e046e9df0780620";
const REQUIRED_DX_VERSION = "0.7.10";

const INSTALL_RUNE_CMD = `cargo install --git ${RUNE_REPO} --rev ${RUNE_REV} rune-cli --locked`;
const INSTALL_DX_CMD = `cargo install dioxus-cli --version ${REQUIRED_DX_VERSION} --locked`;

function printHelp() {
  console.log(`Jadekaninchen Rune hot-reload launcher

Usage:
  node apps/desktop/scripts/dev-hot.mjs [wrapper flags] [rune dev args...] [-- app args...]

Wrapper flags:
  --doctor          Run \`rune doctor\` against apps/desktop/Cargo.toml
  --build-headless  Rebuild TypeScript packages/daemon before starting \`rune dev\`
  --skip-headless   Skip auto-building missing apps/daemon/dist/cli.js
  -h, --help        Show this help

Common pnpm shortcuts (from apps/jadekaninchen):
  pnpm run dev          Auto mode (hot on macOS/Linux with dx, restart on Windows)
  pnpm run dev:hot      Explicit live function-body patching via dx (--mode hot)
  pnpm run dev:restart  Explicit watch-and-restart loop (--mode restart)
  pnpm run dev:doctor   Check rustc, cargo, dx, rune.toml, and Rune pins
  pnpm run dev:headless Watch-compile TypeScript daemon/packages in another terminal

One-time tool install:
  ${INSTALL_RUNE_CMD}
  ${INSTALL_DX_CMD}   (only needed for --mode hot)
`);
}

function resolveRuneCli() {
  if (process.env.RUNE_CLI && fs.existsSync(process.env.RUNE_CLI)) {
    return process.env.RUNE_CLI;
  }
  const exeName = process.platform === "win32" ? "rune.exe" : "rune";
  const candidates = [];
  if (process.env.CARGO_HOME) {
    candidates.push(path.join(process.env.CARGO_HOME, "bin", exeName));
  }
  candidates.push(path.join(os.homedir(), ".cargo", "bin", exeName));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const finder = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(finder, ["rune"], { encoding: "utf8" });
  if (!found.error && found.status === 0) {
    const match = (found.stdout ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (match) return match;
  }
  return null;
}

const APP_VALUE_FLAGS = new Set([
  "--scene",
  "--snap",
  "--snap-on-patch",
  "--tree",
  "--hot-control",
  "--script",
  "--strip",
  "--video",
  "--html",
  "--window",
]);

const APP_BOOL_FLAGS = new Set(["--trace", "--desktop"]);

function isAppValueFlag(arg) {
  if (APP_VALUE_FLAGS.has(arg)) return true;
  for (const flag of APP_VALUE_FLAGS) {
    if (arg.startsWith(`${flag}=`)) return true;
  }
  return false;
}

function parseWrapperArgs(argv) {
  let doctor = false;
  let buildHeadless = false;
  let skipHeadless = false;
  let help = false;
  let sawDoubleDash = false;
  const runeArgs = [];
  const appArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (sawDoubleDash) {
      appArgs.push(arg);
      continue;
    }
    if (arg === "--") {
      sawDoubleDash = true;
      continue;
    }
    if (arg === "--doctor") {
      doctor = true;
      continue;
    }
    if (arg === "--build-headless") {
      buildHeadless = true;
      continue;
    }
    if (arg === "--skip-headless") {
      skipHeadless = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    // pnpm strips the first `--`, so route known Rune app flags after `--` automatically.
    if (isAppValueFlag(arg)) {
      appArgs.push(arg);
      if (APP_VALUE_FLAGS.has(arg) && i + 1 < argv.length) {
        i += 1;
        appArgs.push(argv[i]);
      }
      continue;
    }
    if (APP_BOOL_FLAGS.has(arg)) {
      appArgs.push(arg);
      continue;
    }
    runeArgs.push(arg);
  }

  return { doctor, buildHeadless, skipHeadless, help, runeArgs, appArgs };
}

function extractTargetDir(runeArgs) {
  for (let i = 0; i < runeArgs.length; i += 1) {
    const arg = runeArgs[i];
    if (arg === "--target-dir" && i + 1 < runeArgs.length) {
      return runeArgs[i + 1];
    }
    if (arg.startsWith("--target-dir=")) {
      return arg.slice("--target-dir=".length);
    }
  }
  return process.env.RUNE_DEV_TARGET_DIR || null;
}

function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function runNodeStep(args, label) {
  const res = spawnSync(process.execPath, args, {
    cwd: WORKSPACE_ROOT,
    stdio: "inherit",
  });
  if (res.error) {
    console.error(`[dev-hot] Failed to run ${label}: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`[dev-hot] ${label} exited with code ${res.status ?? 1}.`);
    process.exit(res.status ?? 1);
  }
}

function ensureHeadlessBuilt(forceRebuild) {
  if (!forceRebuild && fs.existsSync(DAEMON_CLI)) {
    return;
  }
  if (!fs.existsSync(TSC_BIN)) {
    console.error(
      "[dev-hot] Missing TypeScript toolchain in apps/jadekaninchen/node_modules.",
    );
    console.error("Run `pnpm install` inside apps/jadekaninchen first.");
    process.exit(1);
  }
  const reason = forceRebuild
    ? "Rebuilding TypeScript headless stack..."
    : "apps/daemon/dist/cli.js is missing; building TypeScript headless stack once...";
  console.log(`[dev-hot] ${reason}`);
  runNodeStep(
    [
      TSC_BIN,
      "-b",
      "packages/core",
      "packages/companion",
      "packages/runtime-acp",
      "apps/daemon",
    ],
    "tsc -b",
  );
  runNodeStep([COPY_PERSONAS], "copy-personas.mjs");
}

function hasManifestFlag(args) {
  return args.some(
    (arg) => arg === "--manifest-path" || arg.startsWith("--manifest-path="),
  );
}

function isHeadlessSceneRun(appArgs) {
  return appArgs.some(
    (arg) =>
      arg === "--scene" ||
      arg.startsWith("--scene=") ||
      arg === "--snap" ||
      arg === "--tree" ||
      arg === "--snap-on-patch",
  );
}

function main() {
  const parsed = parseWrapperArgs(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    return;
  }

  const runeBin = resolveRuneCli();
  if (!runeBin) {
    console.error(
      "[dev-hot] `rune` CLI was not found on PATH or ~/.cargo/bin.",
    );
    console.error("Install the pinned revision once:");
    console.error(`  ${INSTALL_RUNE_CMD}`);
    console.error(
      `Optional (for --mode hot live fn-body patching): ${INSTALL_DX_CMD}`,
    );
    process.exit(1);
  }

  const subcommand = parsed.doctor ? "doctor" : "dev";
  const finalArgs = [subcommand];
  // Point explicitly at the desktop package manifest because apps/jadekaninchen/Cargo.toml is a virtual workspace.
  if (!hasManifestFlag(parsed.runeArgs)) {
    finalArgs.push("--manifest-path", DESKTOP_MANIFEST);
  }
  finalArgs.push(...parsed.runeArgs);
  if (parsed.appArgs.length > 0) {
    finalArgs.push("--", ...parsed.appArgs);
  }

  if (!parsed.doctor) {
    const headlessScene = isHeadlessSceneRun(parsed.appArgs);
    if (!parsed.skipHeadless && !headlessScene) {
      ensureHeadlessBuilt(parsed.buildHeadless);
    }

    const customTargetDir = extractTargetDir(parsed.runeArgs);
    if (
      customTargetDir &&
      !headlessScene &&
      !isPathInside(WORKSPACE_ROOT, customTargetDir)
    ) {
      // launcher_assets::find_dev_daemon_cli walks up from current_exe() to locate apps/daemon/dist/cli.js.
      console.warn(
        `[dev-hot] Warning: target dir (${customTargetDir}) is outside ${WORKSPACE_ROOT}; the shell may fail to discover apps/daemon/dist/cli.js.`,
      );
    }
  }

  const res = spawnSync(runeBin, finalArgs, {
    cwd: WORKSPACE_ROOT,
    stdio: "inherit",
  });
  if (res.error) {
    console.error(
      `[dev-hot] Failed to launch ${runeBin}: ${res.error.message}`,
    );
    process.exit(1);
  }
  process.exit(res.status ?? 0);
}

main();
