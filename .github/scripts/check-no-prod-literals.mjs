import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKIPPED_DIRS = new Set([
  ".git",
  ".dart_tool",
  "build",
  "dist",
  "node_modules",
  "release",
  "staged-resources",
  "target",
]);

const SKIPPED_FILE_NAMES = new Set([
  "Cargo.lock",
  "pnpm-lock.yaml",
  "pubspec.lock",
  "THIRD-PARTY-NOTICES.txt",
]);

// This test is the backend's own forbidden-literal guard, so it must contain the literals.
const EXEMPT_FILES = new Set([
  "backend/mondchat-biz/src/test/java/im/mondchat/biz/BizConfigGuardTest.java",
]);

const BASE_FORBIDDEN_LITERALS = [
  "moonchat-flssr",
  "api.mondchat.com",
  "@mondchat.com",
  "oss-cn-beijing.aliyuncs.com",
];

const WORKFLOW_INFRA_FORBIDDEN_LITERALS = [
  "/opt/mondchat",
  "/opt/1panel",
  "1Panel",
];

const SCAN_ROOTS = [
  "backend",
  "desktop",
  "apps",
  "infra",
  ".env.example",
  ".github/workflows",
];

function toPosix(p) {
  return p.replaceAll("\\", "/");
}

function isSkippedPath(relPosix) {
  if (EXEMPT_FILES.has(relPosix)) return true;
  if (relPosix === "site" || relPosix.startsWith("site/")) return true;
  if (
    relPosix === "installer/setup.iss" ||
    relPosix.endsWith("/installer/setup.iss")
  ) {
    return true;
  }
  const segments = relPosix.split("/");
  if (segments.some((segment) => SKIPPED_DIRS.has(segment))) return true;
  return SKIPPED_FILE_NAMES.has(segments[segments.length - 1]);
}

function forbidsPrivateServerDetails(relPosix) {
  return (
    relPosix.startsWith(".github/workflows/") || relPosix.startsWith("infra/")
  );
}

export function checkNoProdLiterals(source, rawRelPath) {
  const relPosix = toPosix(rawRelPath);
  if (isSkippedPath(relPosix)) return [];
  const forbidden = forbidsPrivateServerDetails(relPosix)
    ? [...BASE_FORBIDDEN_LITERALS, ...WORKFLOW_INFRA_FORBIDDEN_LITERALS]
    : BASE_FORBIDDEN_LITERALS;
  const violations = [];
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const literal of forbidden) {
      if (line.includes(literal)) {
        violations.push(
          `${relPosix}:${i + 1}: forbidden production/private literal "${literal}". Keep environment-specific values in secrets or repository variables.`,
        );
      }
    }
  }
  return violations;
}

function walk(target, root, files) {
  if (!fs.existsSync(target)) return;
  if (fs.statSync(target).isFile()) {
    const rel = toPosix(path.relative(root, target));
    if (!isSkippedPath(rel)) files.push(rel);
    return;
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) {
      walk(full, root, files);
    } else if (entry.isFile()) {
      const rel = toPosix(path.relative(root, full));
      if (!isSkippedPath(rel)) files.push(rel);
    }
  }
}

export function runNoProdLiteralsCheck(root) {
  const files = [];
  for (const scanRoot of SCAN_ROOTS) {
    walk(path.join(root, scanRoot), root, files);
  }
  files.sort();

  const violations = [];
  for (const rel of files) {
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    violations.push(...checkNoProdLiterals(source, rel));
  }
  return { checkedFiles: files.length, violations };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const { checkedFiles, violations } = runNoProdLiteralsCheck(root);
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    console.error(
      `prod literal check failed (${violations.length} violation(s))`,
    );
    process.exit(1);
  }
  console.log(`prod literal check passed (${checkedFiles} files scanned)`);
}
