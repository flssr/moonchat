import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const targets = ["desktop/lib", "desktop/test"];
const generatedProtoDir = path.join(
  root,
  "desktop",
  "lib",
  "dispatch",
  "proto",
);
const writeMode = process.argv.includes("--write");
// Keep each invocation well below Windows' 8,191-character command-line limit.
const BATCH_SIZE = 40;

function isGeneratedDart(name) {
  return /\.(?:pb|pbenum|pbjson|pbserver|g|freezed)\.dart$/.test(name);
}

function collectDartFiles(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === generatedProtoDir) continue;
      collectDartFiles(full, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".dart") &&
      !isGeneratedDart(entry.name)
    ) {
      out.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
}

// Resolve dart.exe directly on Windows so spawnSync runs with shell: false (no DEP0190 or arg splitting).
function resolveDartExecutable() {
  if (process.platform !== "win32") return "dart";
  const candidates = [];
  for (const rawDir of (process.env.PATH ?? "").split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    candidates.push(path.join(dir, "dart.exe"));
    if (fs.existsSync(path.join(dir, "dart.bat"))) {
      candidates.push(path.join(dir, "cache", "dart-sdk", "bin", "dart.exe"));
    }
  }
  if (process.env.DART_SDK) {
    candidates.push(path.join(process.env.DART_SDK, "bin", "dart.exe"));
  }
  if (process.env.FLUTTER_ROOT) {
    candidates.push(
      path.join(
        process.env.FLUTTER_ROOT,
        "bin",
        "cache",
        "dart-sdk",
        "bin",
        "dart.exe",
      ),
    );
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  console.error(
    "Could not locate dart.exe on PATH, DART_SDK, or FLUTTER_ROOT.",
  );
  process.exit(1);
}

const files = [];
for (const rel of targets) {
  collectDartFiles(path.join(root, rel), files);
}
files.sort();

if (files.length === 0) {
  console.log("dart format check passed (0 handwritten Dart files)");
  process.exit(0);
}

const dartBin = resolveDartExecutable();
const baseArgs = writeMode
  ? ["format"]
  : ["format", "--output=none", "--set-exit-if-changed"];
let exitCode = 0;

for (let i = 0; i < files.length; i += BATCH_SIZE) {
  const batch = files.slice(i, i + BATCH_SIZE);
  const result = spawnSync(dartBin, [...baseArgs, ...batch], {
    cwd: root,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }
  if ((result.status ?? 1) !== 0) {
    exitCode = result.status ?? 1;
  }
}

process.exit(exitCode);
