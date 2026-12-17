import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsSource } from "./js-lexer.mjs";

const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "dist_electron",
  "build",
  "release",
  "coverage",
  "staged-resources",
]);

const JS_TS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const NODE_BUILTINS = new Set(
  builtinModules.map((mod) => mod.replace(/^node:/, "")),
);

const RENDERER_HINT =
  "Expose a narrow API via apps/desktop/src/preload.cts and share types via packages/core.";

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

function isMemberAccess(tokens, idx) {
  const prev = tokens[idx - 1];
  return prev?.kind === "punct" && (prev.value === "." || prev.value === "?.");
}

function isPunct(tok, value) {
  return tok?.kind === "punct" && tok.value === value;
}

function isIdent(tok, value) {
  return tok?.kind === "ident" && tok.value === value;
}

/**
 * Extracts static module specifier tokens from real JS/TS import, re-export,
 * dynamic import(), and require() syntax positions without crossing `;` or
 * matching specifiers embedded inside string/comment/regex literals.
 */
export function extractModuleSpecifiers(tokens) {
  const specs = [];
  const n = tokens.length;

  for (let i = 0; i < n; i += 1) {
    const tok = tokens[i];
    if (tok.kind !== "ident") continue;

    if (tok.value === "import" && !isMemberAccess(tokens, i)) {
      const next = tokens[i + 1];
      if (!next) continue;
      if (isPunct(next, "(")) {
        const arg = tokens[i + 2];
        const after = tokens[i + 3];
        if (
          arg?.kind === "string" &&
          (isPunct(after, ")") || isPunct(after, ","))
        ) {
          specs.push(arg);
        }
        continue;
      }
      if (isPunct(next, ".")) continue;
      if (next.kind === "string") {
        specs.push(next);
        continue;
      }

      let braceDepth = 0;
      for (let j = i + 1; j < n; j += 1) {
        const t = tokens[j];
        if (isPunct(t, ";")) break;
        if (isPunct(t, "{")) {
          braceDepth += 1;
          continue;
        }
        if (isPunct(t, "}")) {
          if (braceDepth === 0) break;
          braceDepth -= 1;
          continue;
        }
        if (braceDepth === 0 && isIdent(t, "from")) {
          const target = tokens[j + 1];
          if (target?.kind === "string") {
            specs.push(target);
          }
          break;
        }
      }
      continue;
    }

    if (tok.value === "export" && !isMemberAccess(tokens, i)) {
      let j = i + 1;
      if (isIdent(tokens[j], "type")) j += 1;

      if (isPunct(tokens[j], "*")) {
        j += 1;
        if (isIdent(tokens[j], "as")) j += 2;
        if (isIdent(tokens[j], "from") && tokens[j + 1]?.kind === "string") {
          specs.push(tokens[j + 1]);
        }
        continue;
      }

      if (isPunct(tokens[j], "{")) {
        j += 1;
        while (j < n && !isPunct(tokens[j], "}") && !isPunct(tokens[j], ";")) {
          j += 1;
        }
        if (isPunct(tokens[j], "}")) {
          j += 1;
          if (isIdent(tokens[j], "from") && tokens[j + 1]?.kind === "string") {
            specs.push(tokens[j + 1]);
          }
        }
      }
      continue;
    }

    if (tok.value === "require" && !isMemberAccess(tokens, i)) {
      const prev = tokens[i - 1];
      if (isIdent(prev, "function") || isIdent(prev, "async")) continue;
      if (
        isPunct(tokens[i + 1], "(") &&
        tokens[i + 2]?.kind === "string" &&
        isPunct(tokens[i + 3], ")")
      ) {
        specs.push(tokens[i + 2]);
      }
    }
  }

  return specs;
}

export function isForbiddenRendererSpecifier(spec, rawFileRel) {
  const fileRelPosix = toPosix(rawFileRel);
  const bare = spec.startsWith("node:") ? spec.slice(5) : spec;
  const rootPkg = bare.split("/")[0];

  if (spec === "electron" || spec.startsWith("electron/")) {
    return true;
  }
  if (
    spec.startsWith("node:") ||
    NODE_BUILTINS.has(bare) ||
    NODE_BUILTINS.has(rootPkg)
  ) {
    return true;
  }
  if (
    spec === "@jadekaninchen/desktop" ||
    spec.startsWith("@jadekaninchen/desktop/") ||
    spec.includes("apps/desktop")
  ) {
    return true;
  }
  if (spec.startsWith(".")) {
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(fileRelPosix), spec),
    );
    if (
      resolved === "apps/jadekaninchen/apps/desktop" ||
      resolved.startsWith("apps/jadekaninchen/apps/desktop/")
    ) {
      return true;
    }
  }
  return false;
}

export function checkSourceBoundaries(source, rawRelPath) {
  const relPosix = toPosix(rawRelPath);
  const violations = [];
  const isJsx = /\.[jt]sx$/.test(relPosix);
  const { code, comments, tokens } = scanJsSource(source, { isJsx });
  const inRenderer =
    relPosix.startsWith("apps/jadekaninchen/apps/web/src/") &&
    !isTestFile(relPosix);

  if (inRenderer) {
    for (const specTok of extractModuleSpecifiers(tokens)) {
      const spec = specTok.value.trim();
      if (isForbiddenRendererSpecifier(spec, relPosix)) {
        violations.push(
          `${relPosix}:${specTok.line}: renderer must not import "${spec}". ${RENDERER_HINT}`,
        );
      }
    }
  }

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
