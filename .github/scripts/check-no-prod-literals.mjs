import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKIPPED_DIRS = new Set([
  ".git",
  ".gradle",
  ".dart_tool",
  ".idea",
  ".pnpm-store",
  ".thinkrail",
  ".vscode",
  "CA-docs",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "old_docs",
  "release",
  "staged-resources",
  "target",
]);

const SKIPPED_FILE_NAMES = new Set([
  ".DS_Store",
  "Cargo.lock",
  "pnpm-lock.yaml",
  "pubspec.lock",
  "THIRD-PARTY-NOTICES.txt",
]);

const BINARY_EXTENSIONS = new Set([
  ".bin",
  ".bmp",
  ".class",
  ".db",
  ".dll",
  ".dylib",
  ".exe",
  ".gif",
  ".ico",
  ".jar",
  ".jpeg",
  ".jpg",
  ".mp3",
  ".mp4",
  ".otf",
  ".pdf",
  ".png",
  ".so",
  ".sqlite",
  ".ttf",
  ".wav",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

// Exempt fixtures and the guard's own literal definitions/patterns.
const EXEMPT_FILES = new Set([
  "backend/mondchat-biz/src/test/java/im/mondchat/biz/BizConfigGuardTest.java",
  ".github/scripts/check-no-prod-literals.mjs",
  ".github/scripts/guardrails.test.mjs",
]);

const ALWAYS_FORBIDDEN_LITERALS = [
  "moonchat-flssr",
  "oss-cn-beijing.aliyuncs.com",
];

const SERVER_PRIVATE_LITERALS = ["/opt/mondchat", "/opt/1panel", "1Panel"];

const BRAND_FORBIDDEN_LITERALS = ["api.mondchat.com", "@mondchat.com"];

function toPosix(p) {
  return p.replaceAll("\\", "/");
}

function isSkippedPath(relPosix) {
  if (EXEMPT_FILES.has(relPosix)) return true;
  const segments = relPosix.split("/");
  if (segments.some((segment) => SKIPPED_DIRS.has(segment))) return true;
  const fileName = segments[segments.length - 1];
  if (SKIPPED_FILE_NAMES.has(fileName)) return true;
  const ext = path.extname(fileName).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

function isDockerfile(relPosix) {
  const fileName = relPosix.split("/").pop();
  return fileName === "Dockerfile";
}

function isPublicBrandAllowed(relPosix) {
  return (
    relPosix.startsWith("docs/") ||
    relPosix.startsWith("site/") ||
    relPosix.startsWith("skills/") ||
    /\.(md|markdown)$/i.test(relPosix)
  );
}

function isVersionContext(line, matchIndex) {
  const before = line.slice(0, matchIndex);
  if (/(?:^|[^A-Za-z])(?:module)?version\s*[:=]?\s*['"`]?\s*$/i.test(before)) {
    return true;
  }
  return /(?:^|[^A-Za-z0-9])v$/i.test(before);
}

function isExcludedIpv4(a, b, c) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function patternViolations(line, relPosix, lineNumber) {
  const violations = [];
  const location = `${relPosix}:${lineNumber}`;

  const ipv4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
  for (const match of line.matchAll(ipv4)) {
    const octets = match.slice(1, 5).map(Number);
    if (octets.some((octet) => octet > 255)) continue;
    if (isExcludedIpv4(octets[0], octets[1], octets[2])) continue;
    if (isVersionContext(line, match.index)) continue;
    violations.push(
      `${location}: forbidden public IPv4 address "${match[0]}". Keep production hosts in repository variables or secrets.`,
    );
  }

  if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(line)) {
    violations.push(
      `${location}: forbidden private key header (PEM PRIVATE KEY). Remove credentials from the repository.`,
    );
  }

  if (
    /(?<![A-Za-z0-9_])(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/.test(
      line,
    )
  ) {
    violations.push(
      `${location}: forbidden GitHub personal access token pattern. Remove credentials from the repository.`,
    );
  }

  if (/\bLTAI[0-9A-Za-z]{12,}\b/.test(line)) {
    violations.push(
      `${location}: forbidden Aliyun AccessKey ID pattern. Remove credentials from the repository.`,
    );
  }

  return violations;
}

export function checkNoProdLiterals(source, rawRelPath) {
  const relPosix = toPosix(rawRelPath);
  if (isSkippedPath(relPosix)) return [];
  const forbidden = [...ALWAYS_FORBIDDEN_LITERALS];
  if (!isDockerfile(relPosix)) {
    forbidden.push(...SERVER_PRIVATE_LITERALS);
  }
  if (!isPublicBrandAllowed(relPosix)) {
    forbidden.push(...BRAND_FORBIDDEN_LITERALS);
  }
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
    violations.push(...patternViolations(line, relPosix, i + 1));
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

function readTextFile(fullPath) {
  const buffer = fs.readFileSync(fullPath);
  if (buffer.includes(0)) return null;
  return buffer.toString("utf8");
}

export function runNoProdLiteralsCheck(root) {
  const files = [];
  walk(root, root, files);
  files.sort();

  const violations = [];
  for (const rel of files) {
    const source = readTextFile(path.join(root, rel));
    if (source === null) continue;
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
