import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsSource } from "./js-lexer.mjs";

const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "release",
  "coverage",
  "staged-resources",
]);

const JS_TS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

function toPosix(p) {
  return p.replaceAll("\\", "/");
}

function isTestFile(relPosix) {
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(relPosix) ||
    /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(relPosix)
  );
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

export function checkSourceBoundaries(source, rawRelPath) {
  const relPosix = toPosix(rawRelPath);
  const violations = [];
  const isJsx = /\.[jt]sx$/.test(relPosix);
  const { code, comments } = scanJsSource(source, { isJsx });

  for (const comment of comments) {
    if (
      /@ts-ignore\b/.test(comment.text) ||
      /@ts-nocheck\b/.test(comment.text)
    ) {
      violations.push(
        `${relPosix}:${comment.line}: forbidden TypeScript suppression (@ts-ignore / @ts-nocheck). Fix the underlying type instead.`,
      );
    }
    const biomeMatch = comment.text.match(
      /\bbiome-ignore(?:-all|-start)?\b(.*)$/s,
    );
    if (biomeMatch) {
      const tail = biomeMatch[1].replace(/\*\/$/, "").trim();
      const hasReason = /^[^\s:]+:\s*\S.{4,}/.test(tail);
      if (!hasReason) {
        violations.push(
          `${relPosix}:${comment.line}: biome-ignore requires a rule name and concrete justification (e.g. "biome-ignore <rule>: <why>").`,
        );
      }
    }
  }

  if (!isTestFile(relPosix)) {
    EMPTY_CATCH_RE.lastIndex = 0;
    for (const match of code.matchAll(EMPTY_CATCH_RE)) {
      const braceStart = match.index + match[0].indexOf("{");
      const braceEnd = match.index + match[0].length - 1;
      const catchLine = lineNumberAt(code, match.index);
      const hasCommentInside = comments.some(
        (c) => c.start > braceStart && c.end <= braceEnd,
      );
      if (!hasCommentInside) {
        violations.push(
          `${relPosix}:${catchLine}: empty catch block swallows errors silently. Log, rethrow, or handle explicitly.`,
        );
      }
    }
  }

  return violations;
}

function walk(dir, root, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, root, out);
    } else if (entry.isFile() && JS_TS_EXT_RE.test(entry.name)) {
      out.push(toPosix(path.relative(root, full)));
    }
  }
}

export function runBoundaryCheck(root) {
  const files = [];
  for (const dir of ["apps/jadekaninchen", "site", ".github/scripts"]) {
    walk(path.join(root, dir), root, files);
  }
  files.sort();

  let checkedFiles = 0;
  const violations = [];
  for (const rel of files) {
    if (isTestFile(rel)) continue;
    checkedFiles += 1;
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    violations.push(...checkSourceBoundaries(source, rel));
  }
  return { checkedFiles, violations };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const { checkedFiles, violations } = runBoundaryCheck(root);
  if (violations.length > 0) {
    for (const v of violations) console.error(v);
    console.error(`boundary check failed (${violations.length} violation(s))`);
    process.exit(1);
  }
  console.log(
    `boundary check passed (${checkedFiles} production files scanned)`,
  );
}
