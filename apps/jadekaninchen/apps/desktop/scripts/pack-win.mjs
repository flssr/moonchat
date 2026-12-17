import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareResources } from "./prepare-resources.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const RELEASE_DIR = path.join(WORKSPACE_ROOT, "release");
const DIR_ONLY = process.argv.includes("--dir");

function copyRecursive(src, dst) {
  const realSrc = fs.realpathSync(src);
  const stat = fs.statSync(realSrc);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(realSrc)) {
      copyRecursive(path.join(realSrc, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(realSrc, dst);
  }
}

function buildOfflineWinUnpacked(stagedDir, version) {
  const electronDist = fs.realpathSync(
    path.join(DESKTOP_DIR, "node_modules", "electron", "dist"),
  );
  const unpackedDir = path.join(RELEASE_DIR, "win-unpacked");
  fs.rmSync(unpackedDir, { recursive: true, force: true });
  copyRecursive(electronDist, unpackedDir);

  const oldExe = path.join(unpackedDir, "electron.exe");
  const newExe = path.join(unpackedDir, "Jadekaninchen.exe");
  if (fs.existsSync(oldExe)) {
    fs.renameSync(oldExe, newExe);
  }

  const defaultAsar = path.join(unpackedDir, "resources", "default_app.asar");
  if (fs.existsSync(defaultAsar)) {
    fs.rmSync(defaultAsar, { force: true });
  }

  const appDir = path.join(unpackedDir, "resources", "app");
  fs.mkdirSync(appDir, { recursive: true });
  const desktopPkg = JSON.parse(
    fs.readFileSync(path.join(DESKTOP_DIR, "package.json"), "utf8"),
  );
  fs.writeFileSync(
    path.join(appDir, "package.json"),
    JSON.stringify(
      {
        name: desktopPkg.name,
        productName: "Jadekaninchen",
        version,
        type: "module",
        main: "./dist/main.js",
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  const desktopDistSrc = path.join(DESKTOP_DIR, "dist");
  const desktopDistDst = path.join(appDir, "dist");
  fs.mkdirSync(desktopDistDst, { recursive: true });
  for (const entry of fs.readdirSync(desktopDistSrc, { withFileTypes: true })) {
    if (entry.name === "test" || entry.name.endsWith(".map")) continue;
    copyRecursive(
      path.join(desktopDistSrc, entry.name),
      path.join(desktopDistDst, entry.name),
    );
  }

  for (const sub of ["daemon", "web", "proto", "assets"]) {
    copyRecursive(
      path.join(stagedDir, sub),
      path.join(unpackedDir, "resources", sub),
    );
  }

  const cmdPath = path.join(unpackedDir, "Start Jadekaninchen.cmd");
  fs.writeFileSync(
    cmdPath,
    '@echo off\r\nstart "" "%~dp0Jadekaninchen.exe"\r\n',
    "utf8",
  );
  return unpackedDir;
}

function runElectronBuilder(dirOnly) {
  const builderCliJs = path.join(
    DESKTOP_DIR,
    "node_modules",
    "electron-builder",
    "cli.js",
  );
  const electronDist = fs.realpathSync(
    path.join(DESKTOP_DIR, "node_modules", "electron", "dist"),
  );

  const args = [
    builderCliJs,
    "--win",
    ...(dirOnly ? ["--dir"] : []),
    "--config",
    "electron-builder.yml",
    `-c.electronDist=${electronDist}`,
  ];

  console.log(
    `[pack-win] Running electron-builder (${dirOnly ? "dir" : "nsis+dir"})...`,
  );
  return spawnSync(process.execPath, args, {
    cwd: DESKTOP_DIR,
    stdio: "inherit",
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
    },
  });
}

function writeLauncherCmd() {
  const unpackedDir = path.join(RELEASE_DIR, "win-unpacked");
  if (fs.existsSync(unpackedDir)) {
    const cmdPath = path.join(unpackedDir, "Start Jadekaninchen.cmd");
    fs.writeFileSync(
      cmdPath,
      '@echo off\r\nstart "" "%~dp0Jadekaninchen.exe"\r\n',
      "utf8",
    );
  }
}

function verifyPackagedResources() {
  const resDir = path.join(RELEASE_DIR, "win-unpacked", "resources");
  const required = [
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
    path.join(resDir, "web", "index.html"),
    path.join(resDir, "proto", "ws.proto"),
    path.join(resDir, "assets", "icon.png"),
  ];
  for (const file of required) {
    if (!fs.existsSync(file)) {
      throw new Error(`Packaged resource missing: ${file}`);
    }
  }
}

function main() {
  const prep = prepareResources();
  console.log(
    `[pack-win] Staged v${prep.version} resources (${prep.runtimeDeps.length} runtime deps).`,
  );

  const res = runElectronBuilder(DIR_ONLY);

  if (res.status === 0) {
    writeLauncherCmd();
    verifyPackagedResources();
    console.log(
      `[pack-win] electron-builder succeeded! Artifacts in: ${RELEASE_DIR}`,
    );
    return;
  }

  if (!DIR_ONLY) {
    console.warn(
      `[pack-win] NSIS packaging exited with code ${res.status ?? "null"}. Trying dir-only electron-builder before offline fallback...`,
    );
    const dirRes = runElectronBuilder(true);
    if (dirRes.status === 0) {
      writeLauncherCmd();
      verifyPackagedResources();
      console.log(
        `[pack-win] win-unpacked built via electron-builder at: ${path.join(RELEASE_DIR, "win-unpacked")}`,
      );
      return;
    }
  }

  console.warn(
    `[pack-win] electron-builder failed (code=${res.status ?? "null"}). Falling back to offline win-unpacked assembly...`,
  );
  const unpackedDir = buildOfflineWinUnpacked(prep.stagedDir, prep.version);
  verifyPackagedResources();
  console.log(`[pack-win] Offline win-unpacked assembled at: ${unpackedDir}`);
}

main();
