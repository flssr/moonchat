import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const MONOREPO_ROOT = path.resolve(WORKSPACE_ROOT, "../..");
const DEFAULT_OUT_PATH = path.join(MONOREPO_ROOT, "THIRD-PARTY-NOTICES.txt");
const NODE_LICENSE_PATH = path.join(__dirname, "node-license.txt");
const PNPM_LOCK_PATH = path.join(WORKSPACE_ROOT, "pnpm-lock.yaml");
const CARGO_LOCK_PATH = path.join(WORKSPACE_ROOT, "Cargo.lock");
const RUNE_REV = "c43facd477adbae0c5ea95717e046e9df0780620";
const RUNE_REPO = "https://github.com/anomalyco/rune";
const NODE_SOURCE_URL = "https://github.com/nodejs/node/blob/v22.x/LICENSE";
const NODE_MAJOR_LABEL = "Node.js 22.x LTS";

const RUNE_MIT_NOTICE = `MIT License

Copyright (c) 2026 Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// Pinned npm runtime license baseline verified from staged package.json files
// so repo-only --check catches license-string tampering without node_modules.
// Live staged package.json always takes precedence when --staged-dir is passed.
export const VERIFIED_NPM_LICENSES = Object.freeze({
  "@protobufjs/aspromise@1.1.2": "BSD-3-Clause",
  "@protobufjs/base64@1.1.2": "BSD-3-Clause",
  "@protobufjs/codegen@2.0.5": "BSD-3-Clause",
  "@protobufjs/eventemitter@1.1.1": "BSD-3-Clause",
  "@protobufjs/fetch@1.1.1": "BSD-3-Clause",
  "@protobufjs/float@1.0.2": "BSD-3-Clause",
  "@protobufjs/path@1.1.2": "BSD-3-Clause",
  "@protobufjs/pool@1.1.0": "BSD-3-Clause",
  "@protobufjs/utf8@1.1.2": "BSD-3-Clause",
  "long@5.3.2": "Apache-2.0",
  "protobufjs@7.6.6": "BSD-3-Clause",
  "ws@8.23.2": "MIT",
});
const SECTION_NPM_START = "<!-- BEGIN NPM RUNTIME DEPS -->";
const SECTION_NPM_END = "<!-- END NPM RUNTIME DEPS -->";
const SECTION_RUST_START = "<!-- BEGIN RUST CRATES -->";
const SECTION_RUST_END = "<!-- END RUST CRATES -->";

function normalizeLf(text) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function unquoteYamlKey(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Parses `pnpm-lock.yaml` (lockfileVersion 9) to compute the exact sorted list
 * of transitive production npm dependencies reachable from daemon + packages/*.
 */
export function parsePnpmRuntimeDeps(lockText) {
  const lines = normalizeLf(lockText).split("\n");
  const importerRoots = [];
  const snapDeps = new Map();

  let section = "";
  let curImporter = "";
  let importerInDeps = false;
  let curSnap = "";
  let snapInDeps = false;

  for (const line of lines) {
    if (/^[a-zA-Z]+:/.test(line)) {
      section = line.slice(0, line.indexOf(":"));
      curImporter = "";
      importerInDeps = false;
      curSnap = "";
      snapInDeps = false;
      continue;
    }

    if (section === "importers") {
      const impMatch = line.match(/^  (\S[^:]*):(?:\s*\{\})?$/);
      if (impMatch) {
        curImporter = unquoteYamlKey(impMatch[1]);
        importerInDeps = false;
        continue;
      }
      if (/^    dependencies:\s*$/.test(line)) {
        importerInDeps = true;
        continue;
      }
      if (/^    \S/.test(line)) {
        importerInDeps = false;
        continue;
      }
      if (importerInDeps && curImporter !== "" && curImporter !== ".") {
        // Parse `      <pkg>:\n        specifier: ...\n        version: ...`
        const depNameMatch = line.match(/^      (.+):\s*$/);
        if (depNameMatch) {
          const name = unquoteYamlKey(depNameMatch[1]);
          snapDeps.set(`__pending:${curImporter}`, name);
          continue;
        }
        const verMatch = line.match(/^        version:\s*(.+)$/);
        if (verMatch) {
          const name = snapDeps.get(`__pending:${curImporter}`);
          const version = unquoteYamlKey(verMatch[1]);
          if (
            name &&
            !name.startsWith("@jadekaninchen/") &&
            !name.startsWith("@types/") &&
            !version.startsWith("link:")
          ) {
            importerRoots.push(`${name}@${version}`);
          }
          snapDeps.delete(`__pending:${curImporter}`);
        }
      }
      continue;
    }

    if (section === "snapshots") {
      const snapMatch = line.match(/^  (.+?):(?:\s*\{\})?$/);
      if (snapMatch && !line.startsWith("    ")) {
        curSnap = unquoteYamlKey(snapMatch[1]);
        snapInDeps = false;
        if (!snapDeps.has(curSnap)) snapDeps.set(curSnap, []);
        continue;
      }
      if (/^    dependencies:\s*$/.test(line)) {
        snapInDeps = true;
        continue;
      }
      if (/^    \S/.test(line)) {
        snapInDeps = false;
        continue;
      }
      if (snapInDeps && curSnap) {
        const depMatch = line.match(/^      (.+?):\s*(.+)$/);
        if (depMatch) {
          const name = unquoteYamlKey(depMatch[1]);
          const ver = unquoteYamlKey(depMatch[2]);
          if (!name.startsWith("@types/")) {
            snapDeps.get(curSnap).push(`${name}@${ver}`);
          }
        }
      }
    }
  }

  // BFS from production importer roots so dev-only tools never enter notices.
  const visited = new Set();
  const queue = [...importerRoots];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    const children = snapDeps.get(id) ?? [];
    for (const child of children) {
      if (!visited.has(child)) queue.push(child);
    }
  }

  return [...visited]
    .sort((a, b) => a.localeCompare(b))
    .map((id) => {
      const at = id.lastIndexOf("@");
      const name = id.slice(0, at);
      const rawVer = id.slice(at + 1);
      // Strip pnpm peer-dep suffixes like `1.2.3(foo@4.5.6)` if present.
      const version = rawVer.split("(")[0];
      return { id: `${name}@${version}`, name, version };
    });
}

/**
 * Parses `Cargo.lock` into external and local package lists.
 */
export function parseCargoLock(lockText) {
  const normalized = normalizeLf(lockText);
  const blocks = normalized.split("\n[[package]]\n").slice(1);
  const packages = [];
  for (const block of blocks) {
    const nameMatch = /^name = "([^"]+)"/m.exec(block);
    const verMatch = /^version = "([^"]+)"/m.exec(block);
    if (!nameMatch || !verMatch) continue;
    const srcMatch = /^source = "([^"]+)"/m.exec(block);
    packages.push({
      name: nameMatch[1],
      version: verMatch[1],
      source: srcMatch ? srcMatch[1] : null,
    });
  }
  const external = packages
    .filter((pkg) => pkg.source !== null)
    .sort((a, b) => {
      const byName = a.name.localeCompare(b.name);
      if (byName !== 0) return byName;
      return a.version.localeCompare(b.version);
    });
  const local = packages.filter((pkg) => pkg.source === null);
  return { total: packages.length, external, local };
}

function readPackageLicenseField(pkgJson) {
  if (typeof pkgJson.license === "string" && pkgJson.license.trim()) {
    return pkgJson.license.trim();
  }
  if (
    pkgJson.license &&
    typeof pkgJson.license === "object" &&
    typeof pkgJson.license.type === "string" &&
    pkgJson.license.type.trim()
  ) {
    return pkgJson.license.type.trim();
  }
  if (Array.isArray(pkgJson.licenses) && pkgJson.licenses.length > 0) {
    const types = pkgJson.licenses
      .map((item) => (item && typeof item.type === "string" ? item.type : ""))
      .filter(Boolean);
    if (types.length > 0) return types.join(" OR ");
  }
  return null;
}

function parseExistingLicenseMap(
  text,
  startMarker,
  endMarker,
  { includeUnverified = false } = {},
) {
  const map = new Map();
  const seen = new Set();
  const normalized = normalizeLf(text);
  const start = normalized.indexOf(startMarker);
  const end = normalized.indexOf(endMarker);
  if (start === -1 || end === -1 || end <= start) return map;
  const body = normalized.slice(start + startMarker.length, end);
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const sep = line.indexOf(" | ");
    if (sep === -1) continue;
    const key = line.slice(2, sep).trim();
    const rest = line.slice(sep + 3).trim();
    const lic = rest.split(" | ")[0].trim();
    if (key && lic) {
      if (seen.has(key)) {
        throw new Error(
          `THIRD-PARTY-NOTICES contains duplicate entry for ${key}`,
        );
      }
      seen.add(key);
      if (includeUnverified || lic !== "UNVERIFIED") {
        map.set(key, lic);
      }
    }
  }
  return map;
}

function cargoCacheRoots() {
  const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), ".cargo");
  const registryRoot = path.join(cargoHome, "registry", "src");
  const registryDirs = fs.existsSync(registryRoot)
    ? fs
        .readdirSync(registryRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(registryRoot, d.name))
    : [];
  const gitRoot = path.join(cargoHome, "git", "checkouts");
  const runeDirs = [];
  if (fs.existsSync(gitRoot)) {
    for (const entry of fs.readdirSync(gitRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("rune-")) continue;
      const checkoutBase = path.join(gitRoot, entry.name);
      for (const rev of fs.readdirSync(checkoutBase, { withFileTypes: true })) {
        if (rev.isDirectory()) runeDirs.push(path.join(checkoutBase, rev.name));
      }
    }
  }
  return { registryDirs, runeDirs };
}

function readCargoPackageField(tomlText, key) {
  const normalized = normalizeLf(tomlText);
  const pkgIdx = normalized.indexOf("[package]");
  if (pkgIdx === -1) return null;
  const after = normalized.slice(pkgIdx + "[package]".length);
  const nextSection = after.search(/\n\[/);
  const body = nextSection === -1 ? after : after.slice(0, nextSection);
  const strMatch = body.match(new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, "m"));
  if (strMatch) return strMatch[1];
  const wsMatch = body.match(
    new RegExp(`^${key}\\.workspace\\s*=\\s*true`, "m"),
  );
  if (wsMatch) return "__WORKSPACE__";
  return null;
}

function lookupCrateLicense(pkg, cache) {
  let manifestPath = null;
  let workspaceLicense = null;
  if (pkg.source && pkg.source.includes("anomalyco/rune")) {
    for (const runeRoot of cache.runeDirs) {
      for (const sub of ["crates", "themes"]) {
        const cand = path.join(runeRoot, sub, pkg.name, "Cargo.toml");
        if (fs.existsSync(cand)) {
          manifestPath = cand;
          const wsToml = path.join(runeRoot, "Cargo.toml");
          if (fs.existsSync(wsToml)) {
            const wsText = normalizeLf(fs.readFileSync(wsToml, "utf8"));
            const m = wsText.match(
              /\[workspace\.package\][\s\S]*?^license\s*=\s*"([^"]+)"/m,
            );
            if (m) workspaceLicense = m[1];
          }
          break;
        }
      }
      if (manifestPath) break;
    }
  } else {
    for (const regDir of cache.registryDirs) {
      const cand = path.join(
        regDir,
        `${pkg.name}-${pkg.version}`,
        "Cargo.toml",
      );
      if (fs.existsSync(cand)) {
        manifestPath = cand;
        break;
      }
    }
  }
  if (!manifestPath) return null;
  const toml = fs.readFileSync(manifestPath, "utf8");
  const lic = readCargoPackageField(toml, "license");
  if (lic === "__WORKSPACE__") return workspaceLicense || "MIT";
  if (lic) return lic;
  const licFile = readCargoPackageField(toml, "license-file");
  return licFile ? `file:${licFile}` : null;
}

function formatSourceTag(source) {
  if (!source) return "workspace";
  if (source.includes("crates.io-index")) return "crates.io";
  if (source.includes("anomalyco/rune"))
    return `git:anomalyco/rune@${RUNE_REV.slice(0, 7)}`;
  return source;
}

function resolveNpmLicenses(npmDeps, stagedDir, existingMap, strictStaged) {
  const rows = [];
  for (const dep of npmDeps) {
    let license = null;
    if (stagedDir) {
      const pkgPath = path.join(
        stagedDir,
        "daemon",
        "node_modules",
        ...dep.name.split("/"),
        "package.json",
      );
      if (!fs.existsSync(pkgPath)) {
        if (strictStaged) {
          throw new Error(
            `Staged npm runtime dependency missing for notices: ${pkgPath}`,
          );
        }
      } else {
        const pkgJson = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkgJson.version !== dep.version && strictStaged) {
          throw new Error(
            `Staged npm dependency version mismatch for ${dep.name}: got ${pkgJson.version}, lockfile has ${dep.version}`,
          );
        }
        license = readPackageLicenseField(pkgJson);
        if (!license && strictStaged) {
          throw new Error(
            `Staged npm dependency "${dep.id}" is missing a license field in ${pkgPath}`,
          );
        }
      }
    }
    if (!license) {
      license = existingMap.get(dep.id) ?? "UNVERIFIED";
    }
    rows.push({ ...dep, license });
  }
  return rows;
}

export function buildNoticesContent({
  nodeLicenseText,
  nodeVersionLabel,
  npmRows,
  rustRows,
  cargoTotal,
}) {
  const lines = [
    "THIRD-PARTY NOTICES",
    "===================",
    "",
    "This file lists third-party software bundled with or statically linked into",
    "Jadekaninchen (MoonChat Rune desktop client). Generated by:",
    "  node apps/jadekaninchen/apps/desktop/scripts/generate-third-party-notices.mjs --write",
    "",
    `Summary: Node.js=${nodeVersionLabel}; npmRuntimePackages=${npmRows.length}; rustExternalCrates=${rustRows.length}; cargoLockPackages=${cargoTotal}`,
    "",
    "--------------------------------------------------------------------------------",
    `1. Bundled Node.js Runtime (${nodeVersionLabel})`,
    "--------------------------------------------------------------------------------",
    "",
    `Source: ${NODE_SOURCE_URL}`,
    "License: MIT (bundled Node.js binaries also include third-party components",
    "such as V8, libuv, OpenSSL, zlib, and llhttp documented in upstream LICENSE).",
    "",
    normalizeLf(nodeLicenseText).trimEnd(),
    "",
    "--------------------------------------------------------------------------------",
    "2. Bundled Daemon Runtime npm Dependencies",
    "--------------------------------------------------------------------------------",
    "",
    "Derived from apps/jadekaninchen/pnpm-lock.yaml (production graph of daemon and",
    "workspace packages, excluding @jadekaninchen/* and @types/*).",
    "",
    SECTION_NPM_START,
  ];

  for (const row of npmRows) {
    lines.push(`- ${row.id} | ${row.license}`);
  }

  lines.push(
    SECTION_NPM_END,
    "",
    "--------------------------------------------------------------------------------",
    "3. Pinned Rune UI Framework & Bundled Upstream Assets",
    "--------------------------------------------------------------------------------",
    "",
    `Source: ${RUNE_REPO} (rev ${RUNE_REV})`,
    "License: MIT (workspace default); compound notices for rune-svg (MIT AND",
    "BSD-3-Clause) and rune-text-fonts (MIT AND OFL-1.1) are listed below.",
    "",
    RUNE_MIT_NOTICE,
    "",
    "Upstream notices from rune crate manifests, asset license files, and THIRD_PARTY_NOTICES.md:",
    "- rune-svg (`crates/rune-svg/LICENSE-BSD-3-CLAUSE`): derived from Skia / tiny-skia-path (BSD-3-Clause).",
    "- rune-text-fonts (`crates/rune-text-fonts/assets/{Inter,IBMPlexMono}-LICENSE.txt`): Inter & IBM Plex Mono fonts (SIL Open Font License 1.1).",
    "- Chromium Windows cursor bitmaps (`crates/rune-el/src/input/cursor/*.png`, in `THIRD_PARTY_NOTICES.md`): BSD-3-Clause.",
    "- rune-win32 bindings (`crates/rune-win32/LICENSE-MIT`, in `THIRD_PARTY_NOTICES.md`): derived from Microsoft windows-rs (MIT License).",
    "",
    "--------------------------------------------------------------------------------",
    `4. Rust Crates (Cargo.lock: ${rustRows.length} external / ${cargoTotal} total)`,
    "--------------------------------------------------------------------------------",
    "",
    "Derived from apps/jadekaninchen/Cargo.lock. Platform-optional crates not cached",
    "on the generating host retain their prior verified license or are marked",
    "'not-cached-on-host' until generated on a matching target.",
    "",
    SECTION_RUST_START,
  );

  for (const row of rustRows) {
    lines.push(`- ${row.key} | ${row.license} | ${row.sourceTag}`);
  }

  lines.push(SECTION_RUST_END, "");
  return lines.join("\n");
}

function resolveRustRows(cargoExternal, existingMap, cache) {
  return cargoExternal.map((pkg) => {
    const key = `${pkg.name} ${pkg.version}`;
    const detected = lookupCrateLicense(pkg, cache);
    const license = detected ?? existingMap.get(key) ?? "not-cached-on-host";
    return {
      key,
      name: pkg.name,
      version: pkg.version,
      license,
      sourceTag: formatSourceTag(pkg.source),
    };
  });
}

export function verifyNoticesFile({
  noticesPath,
  nodeLicenseText,
  npmDeps,
  cargoLock,
  expectedNodeVersion = null,
  stagedDir = null,
  cargoCache = null,
  expectedNpmLicenses = VERIFIED_NPM_LICENSES,
}) {
  if (!fs.existsSync(noticesPath)) {
    throw new Error(`THIRD-PARTY-NOTICES file is missing: ${noticesPath}`);
  }
  const content = normalizeLf(fs.readFileSync(noticesPath, "utf8"));
  if (content.trim().length === 0) {
    throw new Error(`THIRD-PARTY-NOTICES file is empty: ${noticesPath}`);
  }

  const trimmedNodeLic = normalizeLf(nodeLicenseText).trim();
  if (!content.includes(trimmedNodeLic)) {
    throw new Error(
      `THIRD-PARTY-NOTICES is missing the verbatim pinned Node.js MIT license text: ${noticesPath}`,
    );
  }

  if (expectedNodeVersion) {
    const marker = `Node.js=${expectedNodeVersion}`;
    if (!content.includes(marker)) {
      throw new Error(
        `THIRD-PARTY-NOTICES is missing bundled Node version marker (${marker}): ${noticesPath}`,
      );
    }
  }

  const expectedSummary = `npmRuntimePackages=${npmDeps.length}; rustExternalCrates=${cargoLock.external.length}; cargoLockPackages=${cargoLock.total}`;
  if (!content.includes(expectedSummary)) {
    throw new Error(
      `THIRD-PARTY-NOTICES summary mismatch in ${noticesPath}: expected "${expectedSummary}"`,
    );
  }

  // Keep UNVERIFIED entries when verifying so they hit the explicit unverified error.
  const npmMap = parseExistingLicenseMap(
    content,
    SECTION_NPM_START,
    SECTION_NPM_END,
    { includeUnverified: true },
  );
  const expectedNpmIds = new Set(npmDeps.map((d) => d.id));
  const missingNpm = [...expectedNpmIds].filter((id) => !npmMap.has(id));
  const extraNpm = [...npmMap.keys()].filter((id) => !expectedNpmIds.has(id));
  if (missingNpm.length > 0 || extraNpm.length > 0) {
    throw new Error(
      `THIRD-PARTY-NOTICES npm section out of date (missing: ${missingNpm.join(", ") || "none"}; extra: ${extraNpm.join(", ") || "none"})`,
    );
  }
  const unverifiedNpm = [...npmMap.entries()]
    .filter(([, lic]) => lic === "UNVERIFIED")
    .map(([id]) => id);
  if (unverifiedNpm.length > 0) {
    throw new Error(
      `THIRD-PARTY-NOTICES has unverified npm licenses: ${unverifiedNpm.join(", ")}`,
    );
  }

  if (stagedDir) {
    const stagedRows = resolveNpmLicenses(npmDeps, stagedDir, npmMap, true);
    for (const row of stagedRows) {
      const recorded = npmMap.get(row.id);
      if (recorded !== row.license) {
        throw new Error(
          `THIRD-PARTY-NOTICES license mismatch for ${row.id}: notices="${recorded}", staged package.json="${row.license}"`,
        );
      }
    }
  } else if (expectedNpmLicenses) {
    for (const dep of npmDeps) {
      const recorded = npmMap.get(dep.id);
      if (!Object.hasOwn(expectedNpmLicenses, dep.id)) {
        throw new Error(
          `THIRD-PARTY-NOTICES npm license has no verified baseline for ${dep.id} (update VERIFIED_NPM_LICENSES after checking staged package.json)`,
        );
      }
      const expected = expectedNpmLicenses[dep.id];
      if (recorded !== expected) {
        throw new Error(
          `THIRD-PARTY-NOTICES npm license mismatch for ${dep.id}: notices="${recorded}", expected="${expected}"`,
        );
      }
    }
  }

  const rustMap = parseExistingLicenseMap(
    content,
    SECTION_RUST_START,
    SECTION_RUST_END,
    { includeUnverified: true },
  );
  const expectedRustKeys = new Set(
    cargoLock.external.map((p) => `${p.name} ${p.version}`),
  );
  const missingRust = [...expectedRustKeys].filter((k) => !rustMap.has(k));
  const extraRust = [...rustMap.keys()].filter((k) => !expectedRustKeys.has(k));
  if (missingRust.length > 0 || extraRust.length > 0) {
    throw new Error(
      `THIRD-PARTY-NOTICES Rust section out of date (missing: ${missingRust.join(", ") || "none"}; extra: ${extraRust.join(", ") || "none"})`,
    );
  }
  const unverifiedRust = [...rustMap.entries()]
    .filter(([, lic]) => lic === "UNVERIFIED")
    .map(([key]) => key);
  if (unverifiedRust.length > 0) {
    throw new Error(
      `THIRD-PARTY-NOTICES has unverified Rust licenses: ${unverifiedRust.join(", ")}`,
    );
  }

  const cache = cargoCache ?? cargoCacheRoots();
  for (const pkg of cargoLock.external) {
    const key = `${pkg.name} ${pkg.version}`;
    const detected = lookupCrateLicense(pkg, cache);
    // Skip uncached optional target crates so non-matching hosts do not false-fail.
    if (detected === null) continue;
    const recorded = rustMap.get(key);
    if (recorded !== detected) {
      throw new Error(
        `THIRD-PARTY-NOTICES Rust license mismatch for ${key}: notices="${recorded}", Cargo.toml="${detected}"`,
      );
    }
  }

  return {
    npmCount: npmMap.size,
    rustExternalCount: rustMap.size,
    cargoTotalCount: cargoLock.total,
    notCachedCount: [...rustMap.values()].filter(
      (v) => v === "not-cached-on-host",
    ).length,
  };
}

export function generateThirdPartyNotices({
  outPath = DEFAULT_OUT_PATH,
  stagedDir = null,
  nodeVersion = null,
  strictStaged = false,
} = {}) {
  const nodeLicenseText = fs.readFileSync(NODE_LICENSE_PATH, "utf8");
  const npmDeps = parsePnpmRuntimeDeps(fs.readFileSync(PNPM_LOCK_PATH, "utf8"));
  const cargoLock = parseCargoLock(fs.readFileSync(CARGO_LOCK_PATH, "utf8"));

  const existingText = fs.existsSync(DEFAULT_OUT_PATH)
    ? fs.readFileSync(DEFAULT_OUT_PATH, "utf8")
    : "";
  const existingNpmMap = parseExistingLicenseMap(
    existingText,
    SECTION_NPM_START,
    SECTION_NPM_END,
  );
  const existingRustMap = parseExistingLicenseMap(
    existingText,
    SECTION_RUST_START,
    SECTION_RUST_END,
  );

  const npmRows = resolveNpmLicenses(
    npmDeps,
    stagedDir,
    existingNpmMap,
    strictStaged,
  );
  const rustRows = resolveRustRows(
    cargoLock.external,
    existingRustMap,
    cargoCacheRoots(),
  );
  const nodeVersionLabel = nodeVersion
    ? `${nodeVersion} (${NODE_MAJOR_LABEL})`
    : NODE_MAJOR_LABEL;

  const content = buildNoticesContent({
    nodeLicenseText,
    nodeVersionLabel,
    npmRows,
    rustRows,
    cargoTotal: cargoLock.total,
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, content, "utf8");

  return {
    outPath,
    nodeVersionLabel,
    npmCount: npmRows.length,
    npmUnverifiedCount: npmRows.filter((r) => r.license === "UNVERIFIED")
      .length,
    rustExternalCount: rustRows.length,
    cargoTotalCount: cargoLock.total,
    rustNotCachedCount: rustRows.filter(
      (r) => r.license === "not-cached-on-host",
    ).length,
  };
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function main() {
  const args = process.argv.slice(2);
  const writeMode = args.includes("--write");
  const checkMode = args.includes("--check");
  const outPath = getArgValue(args, "--out") || DEFAULT_OUT_PATH;
  const stagedDir = getArgValue(args, "--staged-dir");
  const packagedPath = getArgValue(args, "--packaged");
  const nodeVersion = getArgValue(args, "--node-version");

  if (!writeMode && !checkMode) {
    throw new Error(
      "Usage: generate-third-party-notices.mjs (--write | --check) [--out <path>] [--staged-dir <dir>] [--packaged <path>] [--node-version <vX.Y.Z>]",
    );
  }

  if (writeMode) {
    const stats = generateThirdPartyNotices({
      outPath,
      stagedDir,
      nodeVersion,
      strictStaged: Boolean(stagedDir),
    });
    console.log(
      `[notices] Wrote ${stats.outPath} (node=${stats.nodeVersionLabel}, npm=${stats.npmCount}, unverifiedNpm=${stats.npmUnverifiedCount}, rustExternal=${stats.rustExternalCount}, cargoTotal=${stats.cargoTotalCount}, notCachedRust=${stats.rustNotCachedCount})`,
    );
  }

  if (checkMode) {
    const nodeLicenseText = fs.readFileSync(NODE_LICENSE_PATH, "utf8");
    const npmDeps = parsePnpmRuntimeDeps(
      fs.readFileSync(PNPM_LOCK_PATH, "utf8"),
    );
    const cargoLock = parseCargoLock(fs.readFileSync(CARGO_LOCK_PATH, "utf8"));

    const cargoCache = cargoCacheRoots();
    const repoStats = verifyNoticesFile({
      noticesPath: outPath,
      nodeLicenseText,
      npmDeps,
      cargoLock,
      stagedDir,
      cargoCache,
    });
    console.log(
      `[notices] Verified ${outPath} (npm=${repoStats.npmCount}, rustExternal=${repoStats.rustExternalCount}/${repoStats.cargoTotalCount}, notCachedRust=${repoStats.notCachedCount})`,
    );

    if (packagedPath) {
      const pkgStats = verifyNoticesFile({
        noticesPath: packagedPath,
        nodeLicenseText,
        npmDeps,
        cargoLock,
        expectedNodeVersion: nodeVersion,
        stagedDir,
        cargoCache,
      });
      console.log(
        `[notices] Verified packaged ${packagedPath} (npm=${pkgStats.npmCount}, rustExternal=${pkgStats.rustExternalCount}/${pkgStats.cargoTotalCount}, notCachedRust=${pkgStats.notCachedCount})`,
      );
    }
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
