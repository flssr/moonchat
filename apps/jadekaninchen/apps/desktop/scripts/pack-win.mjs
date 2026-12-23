import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareResources } from "./prepare-resources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const RELEASE_DIR = path.join(WORKSPACE_ROOT, "release");
const UNPACKED_DIR = path.join(RELEASE_DIR, "win-unpacked");
const ZIP_PATH = path.join(RELEASE_DIR, "Jadekaninchen-win.zip");
const RELEASE_BINARY = path.join(
  process.env.CARGO_TARGET_DIR
    ? path.resolve(WORKSPACE_ROOT, process.env.CARGO_TARGET_DIR)
    : path.join(WORKSPACE_ROOT, "target"),
  "release",
  "jadekaninchen.exe",
);
const DIR_ONLY = process.argv.includes("--dir");

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function resolveCargo() {
  if (process.env.CARGO) return process.env.CARGO;
  const exeName = process.platform === "win32" ? "cargo.exe" : "cargo";
  const finder = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(finder, ["cargo"], { encoding: "utf8" });
  if (!found.error && found.status === 0) {
    const candidate = (found.stdout ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && fs.existsSync(line));
    if (candidate) return candidate;
  }
  const fallback = path.join(os.homedir(), ".cargo", "bin", exeName);
  if (fs.existsSync(fallback)) return fallback;
  return "cargo";
}

function buildReleaseBinary() {
  const cargo = resolveCargo();
  console.log("[pack-win] Building release binary with cargo...");
  const res = spawnSync(
    cargo,
    [
      "build",
      "--release",
      "--manifest-path",
      path.join(WORKSPACE_ROOT, "Cargo.toml"),
    ],
    {
      cwd: WORKSPACE_ROOT,
      stdio: "inherit",
    },
  );
  if (res.error) {
    throw new Error(`Failed to run cargo (${cargo}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(
      `cargo build --release failed with exit code ${res.status ?? "null"}`,
    );
  }
  if (!fs.existsSync(RELEASE_BINARY)) {
    throw new Error(`Release binary missing after build: ${RELEASE_BINARY}`);
  }
}

function assembleUnpacked(stagedDir) {
  fs.rmSync(UNPACKED_DIR, { recursive: true, force: true });
  fs.mkdirSync(UNPACKED_DIR, { recursive: true });
  fs.copyFileSync(RELEASE_BINARY, path.join(UNPACKED_DIR, "Jadekaninchen.exe"));

  for (const sub of ["daemon", "proto", "assets", "node"]) {
    copyRecursive(
      path.join(stagedDir, sub),
      path.join(UNPACKED_DIR, "resources", sub),
    );
  }

  fs.copyFileSync(
    path.join(stagedDir, "THIRD-PARTY-NOTICES.txt"),
    path.join(UNPACKED_DIR, "THIRD-PARTY-NOTICES.txt"),
  );

  const cmdPath = path.join(UNPACKED_DIR, "Start Jadekaninchen.cmd");
  fs.writeFileSync(
    cmdPath,
    '@echo off\r\nstart "" "%~dp0Jadekaninchen.exe"\r\n',
    "utf8",
  );
  return UNPACKED_DIR;
}

function verifyPackagedResources() {
  const resDir = path.join(UNPACKED_DIR, "resources");
  const required = [
    path.join(UNPACKED_DIR, "Jadekaninchen.exe"),
    path.join(UNPACKED_DIR, "Start Jadekaninchen.cmd"),
    path.join(resDir, "daemon", "dist", "cli.js"),
    path.join(
      resDir,
      "daemon",
      "node_modules",
      "@jadekaninchen",
      "core",
      "dist",
      "index.js",
    ),
    path.join(resDir, "daemon", "node_modules", "protobufjs", "package.json"),
    path.join(resDir, "daemon", "node_modules", "ws", "package.json"),
    path.join(resDir, "node", "node.exe"),
    path.join(resDir, "proto", "ws.proto"),
    path.join(resDir, "assets", "icon.png"),
    path.join(UNPACKED_DIR, "THIRD-PARTY-NOTICES.txt"),
  ];
  for (const file of required) {
    if (!fs.existsSync(file)) {
      throw new Error(`Packaged resource missing: ${file}`);
    }
  }
}

function createZipArchive() {
  const probe = spawnSync("tar.exe", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) {
    // Fail loudly so a missing tar.exe can never silently pass packaging without a zip artifact.
    throw new Error(
      `tar.exe is required to build ${ZIP_PATH} (use --dir to assemble win-unpacked only)`,
    );
  }
  fs.rmSync(ZIP_PATH, { force: true });
  const entries = fs.readdirSync(UNPACKED_DIR);
  const res = spawnSync(
    "tar.exe",
    ["-a", "-c", "-f", ZIP_PATH, "-C", UNPACKED_DIR, ...entries],
    { stdio: "inherit" },
  );
  if (res.error) {
    throw new Error(`Failed to run tar.exe: ${res.error.message}`);
  }
  if (res.status !== 0 || !fs.existsSync(ZIP_PATH)) {
    throw new Error(`Failed to create zip archive: ${ZIP_PATH}`);
  }
  return ZIP_PATH;
}

function main() {
  const prep = prepareResources();
  console.log(
    `[pack-win] Staged v${prep.version} resources (${prep.runtimeDeps.length} runtime deps, node ${prep.nodeVersion}).`,
  );

  buildReleaseBinary();
  const unpackedDir = assembleUnpacked(prep.stagedDir);
  verifyPackagedResources();
  console.log(`[pack-win] win-unpacked assembled at: ${unpackedDir}`);

  if (!DIR_ONLY) {
    const zipPath = createZipArchive();
    console.log(`[pack-win] Zip archive created at: ${zipPath}`);
  }
}

main();
