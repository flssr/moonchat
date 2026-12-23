import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateDesktopIcons } from "./generate-icons.mjs";
import { generateThirdPartyNotices } from "./generate-third-party-notices.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const MONOREPO_ROOT = path.resolve(WORKSPACE_ROOT, "../..");
const STAGED_DIR = path.join(DESKTOP_DIR, "staged-resources");

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function copyFilteredDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name === "test" ||
      entry.name.endsWith(".map") ||
      entry.name.endsWith(".tsbuildinfo")
    ) {
      continue;
    }
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyFilteredDir(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function copyRealDir(src, dst) {
  const realSrc = fs.realpathSync(src);
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(realSrc, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".bin") continue;
    const from = path.join(realSrc, entry.name);
    const to = path.join(dst, entry.name);
    const st = fs.statSync(from);
    if (st.isDirectory()) {
      copyRealDir(from, to);
    } else if (st.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

/**
 * Recursively collects real paths of all production third-party dependencies for the daemon
 * so the staged `daemon/node_modules` has ZERO pnpm symlinks and works with the bundled Node runtime.
 */
function collectRuntimeDeps(startDirs) {
  const visited = new Map(); // pkgName -> realPkgDir
  const queue = [...startDirs];

  while (queue.length > 0) {
    const dir = queue.shift();
    const pkgPath = path.join(dir, "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    const pkg = readJson(pkgPath);
    const deps = pkg.dependencies ?? {};
    const req = createRequire(pkgPath);

    for (const depName of Object.keys(deps)) {
      if (
        depName.startsWith("@jadekaninchen/") ||
        depName.startsWith("@types/")
      )
        continue;
      if (visited.has(depName)) continue;

      let resolvedPkgJson;
      try {
        resolvedPkgJson = req.resolve(`${depName}/package.json`);
      } catch {
        // Some packages don't export package.json; resolve main entry and walk up
        const mainEntry = req.resolve(depName);
        let cur = path.dirname(mainEntry);
        while (cur !== path.dirname(cur)) {
          const cand = path.join(cur, "package.json");
          if (fs.existsSync(cand)) {
            const p = readJson(cand);
            if (p.name === depName) {
              resolvedPkgJson = cand;
              break;
            }
          }
          cur = path.dirname(cur);
        }
      }
      if (!resolvedPkgJson) {
        throw new Error(
          `Unable to resolve runtime dependency "${depName}" from ${dir}`,
        );
      }
      const realDepDir = fs.realpathSync(path.dirname(resolvedPkgJson));
      visited.set(depName, realDepDir);
      queue.push(realDepDir);
    }
  }
  return visited;
}

function readCargoPackageVersion(cargoPath) {
  const lines = fs.readFileSync(cargoPath, "utf8").split(/\r?\n/);
  let inPackage = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) {
      inPackage = trimmed === "[package]";
      continue;
    }
    if (!inPackage) continue;
    const match = trimmed.match(/^version\s*=\s*"([^"]+)"/);
    if (match) return match[1];
  }
  throw new Error(`No [package] version found in ${cargoPath}`);
}

export function verifyVersionLockstep() {
  const rootPkg = readJson(path.join(WORKSPACE_ROOT, "package.json"));
  const expected = rootPkg.version;
  const targets = [
    "apps/daemon/package.json",
    "apps/desktop/package.json",
    "packages/core/package.json",
    "packages/companion/package.json",
    "packages/runtime-acp/package.json",
    "packages/runtime-direct-llm/package.json",
  ];
  for (const rel of targets) {
    const p = readJson(path.join(WORKSPACE_ROOT, rel));
    if (p.version !== expected) {
      throw new Error(
        `Version lockstep violation: ${rel} has version "${p.version}", expected "${expected}" (from root package.json)`,
      );
    }
  }
  const cargoVersion = readCargoPackageVersion(
    path.join(DESKTOP_DIR, "Cargo.toml"),
  );
  if (cargoVersion !== expected) {
    throw new Error(
      `Version lockstep violation: apps/desktop/Cargo.toml has version "${cargoVersion}", expected "${expected}" (from root package.json)`,
    );
  }
  return expected;
}

function verifyNodeExecutable(candidate, source) {
  if (!candidate || !fs.existsSync(candidate)) {
    throw new Error(`Node runtime not found from ${source}: ${candidate}`);
  }
  const stat = fs.statSync(candidate);
  if (!stat.isFile()) {
    throw new Error(`Node runtime is not a file from ${source}: ${candidate}`);
  }
  if (path.basename(candidate).toLowerCase() !== "node.exe") {
    throw new Error(
      `Node runtime must be node.exe from ${source}: ${candidate}`,
    );
  }
  const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
  const version = (probe.stdout ?? "").trim();
  const match = version.match(/^v(\d+)\.\d+\.\d+/);
  if (probe.error || probe.status !== 0 || !match) {
    throw new Error(
      `Node runtime failed verification from ${source}: ${candidate}${probe.error ? ` (${probe.error.message})` : ""}`,
    );
  }
  const major = Number.parseInt(match[1], 10);
  if (major < 22) {
    throw new Error(
      `Node runtime must be >= v22.0.0 (got ${version}) from ${source}: ${candidate}`,
    );
  }
  return { path: candidate, version };
}

export function resolveNodeExecutable() {
  const execPath = process.execPath;
  if (path.basename(execPath).toLowerCase() === "node.exe") {
    return verifyNodeExecutable(execPath, "process.execPath");
  }

  const envNode = process.env.JK_NODE_PATH;
  if (envNode) {
    return verifyNodeExecutable(path.resolve(envNode), "JK_NODE_PATH");
  }

  const finder = process.platform === "win32" ? "where" : "which";
  const found = spawnSync(finder, ["node"], { encoding: "utf8" });
  if (!found.error && found.status === 0) {
    for (const line of (found.stdout ?? "").split(/\r?\n/)) {
      const candidate = line.trim();
      if (!candidate || path.basename(candidate).toLowerCase() !== "node.exe") {
        continue;
      }
      if (fs.existsSync(candidate)) {
        return verifyNodeExecutable(candidate, `${finder} node`);
      }
    }
  }
  throw new Error(
    "Unable to locate node.exe: run with node.exe, set JK_NODE_PATH, or add node.exe to PATH.",
  );
}

export function prepareResources() {
  const version = verifyVersionLockstep();
  const icons = generateDesktopIcons();
  const nodeRuntime = resolveNodeExecutable();
  const nodeExecutable = nodeRuntime.path;

  const daemonDir = path.join(WORKSPACE_ROOT, "apps", "daemon");
  const daemonDist = path.join(daemonDir, "dist");
  const wsProto = path.join(
    MONOREPO_ROOT,
    "backend",
    "mondchat-common",
    "src",
    "main",
    "proto",
    "ws.proto",
  );

  for (const requiredPath of [path.join(daemonDist, "cli.js"), wsProto]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(
        `Missing build artifact: ${requiredPath}. Run "pnpm run build" first.`,
      );
    }
  }

  fs.rmSync(STAGED_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGED_DIR, { recursive: true });

  // 1. Proto schema (`resources/proto/ws.proto`)
  fs.mkdirSync(path.join(STAGED_DIR, "proto"), { recursive: true });
  fs.copyFileSync(wsProto, path.join(STAGED_DIR, "proto", "ws.proto"));

  // 2. Runtime icon (`resources/assets/icon.png`)
  fs.mkdirSync(path.join(STAGED_DIR, "assets"), { recursive: true });
  fs.copyFileSync(icons.pngOut, path.join(STAGED_DIR, "assets", "icon.png"));

  // 3. Bundled Node runtime (`resources/node/node.exe`)
  fs.mkdirSync(path.join(STAGED_DIR, "node"), { recursive: true });
  fs.copyFileSync(nodeExecutable, path.join(STAGED_DIR, "node", "node.exe"));

  // 4. Headless Daemon + workspace packages + dereferenced runtime node_modules (`resources/daemon/`)
  const stagedDaemon = path.join(STAGED_DIR, "daemon");
  fs.mkdirSync(stagedDaemon, { recursive: true });
  const daemonPkg = readJson(path.join(daemonDir, "package.json"));
  fs.writeFileSync(
    path.join(stagedDaemon, "package.json"),
    JSON.stringify({ ...daemonPkg, version }, null, 2) + "\n",
    "utf8",
  );
  copyFilteredDir(daemonDist, path.join(stagedDaemon, "dist"));

  const workspacePkgNames = [
    "core",
    "companion",
    "runtime-acp",
    "runtime-direct-llm",
  ];
  const workspaceDirs = [daemonDir];
  for (const name of workspacePkgNames) {
    const pkgDir = path.join(WORKSPACE_ROOT, "packages", name);
    workspaceDirs.push(pkgDir);
    const targetDir = path.join(
      stagedDaemon,
      "node_modules",
      "@jadekaninchen",
      name,
    );
    fs.mkdirSync(targetDir, { recursive: true });
    const pkgJson = readJson(path.join(pkgDir, "package.json"));
    fs.writeFileSync(
      path.join(targetDir, "package.json"),
      JSON.stringify({ ...pkgJson, version }, null, 2) + "\n",
      "utf8",
    );
    copyFilteredDir(path.join(pkgDir, "dist"), path.join(targetDir, "dist"));
    const personasDir = path.join(pkgDir, "personas");
    if (fs.existsSync(personasDir)) {
      copyFilteredDir(personasDir, path.join(targetDir, "personas"));
    }
  }

  const runtimeDeps = collectRuntimeDeps(workspaceDirs);
  for (const [depName, realDir] of runtimeDeps.entries()) {
    const targetDir = path.join(
      stagedDaemon,
      "node_modules",
      ...depName.split("/"),
    );
    copyRealDir(realDir, targetDir);
  }

  // 5. Third-party license notices generated from live staged node_modules + Cargo.lock + pinned Node MIT text.
  const notices = generateThirdPartyNotices({
    outPath: path.join(STAGED_DIR, "THIRD-PARTY-NOTICES.txt"),
    stagedDir: STAGED_DIR,
    nodeVersion: nodeRuntime.version,
    strictStaged: true,
  });

  return {
    version,
    stagedDir: STAGED_DIR,
    nodeExecutable,
    nodeVersion: nodeRuntime.version,
    noticesPath: notices.outPath,
    runtimeDeps: [...runtimeDeps.keys()].sort(),
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const res = prepareResources();
  console.log(
    `Prepared staged resources (v${res.version}) at ${res.stagedDir}\nNode runtime: ${res.nodeExecutable}\nRuntime deps bundled: ${res.runtimeDeps.join(", ")}`,
  );
}
