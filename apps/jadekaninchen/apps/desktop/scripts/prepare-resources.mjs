import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateDesktopIcons } from "./generate-icons.mjs";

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
 * so the staged `daemon/node_modules` has ZERO pnpm symlinks and works with bundled Electron Node.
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

export function verifyVersionLockstep() {
  const rootPkg = readJson(path.join(WORKSPACE_ROOT, "package.json"));
  const expected = rootPkg.version;
  const targets = [
    "apps/daemon/package.json",
    "apps/desktop/package.json",
    "apps/web/package.json",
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
  return expected;
}

export function prepareResources() {
  const version = verifyVersionLockstep();
  const icons = generateDesktopIcons();

  const webDist = path.join(WORKSPACE_ROOT, "apps", "web", "dist");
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

  for (const requiredPath of [
    path.join(webDist, "index.html"),
    path.join(daemonDist, "cli.js"),
    wsProto,
  ]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(
        `Missing build artifact: ${requiredPath}. Run "pnpm run build" first.`,
      );
    }
  }

  fs.rmSync(STAGED_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGED_DIR, { recursive: true });

  // 1. Renderer SPA (`resources/web/`)
  copyFilteredDir(webDist, path.join(STAGED_DIR, "web"));

  // 2. Proto schema (`resources/proto/ws.proto`)
  fs.mkdirSync(path.join(STAGED_DIR, "proto"), { recursive: true });
  fs.copyFileSync(wsProto, path.join(STAGED_DIR, "proto", "ws.proto"));

  // 3. Runtime icon (`resources/assets/icon.png`)
  fs.mkdirSync(path.join(STAGED_DIR, "assets"), { recursive: true });
  fs.copyFileSync(icons.pngOut, path.join(STAGED_DIR, "assets", "icon.png"));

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

  return {
    version,
    stagedDir: STAGED_DIR,
    runtimeDeps: [...runtimeDeps.keys()].sort(),
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const res = prepareResources();
  console.log(
    `Prepared staged resources (v${res.version}) at ${res.stagedDir}\nRuntime deps bundled: ${res.runtimeDeps.join(", ")}`,
  );
}
