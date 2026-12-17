import { builtinModules } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

const IMPORT_RE =
  /(?:(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|(?:import|require)\s*\(\s*)(["'])([^"'`]+)\1/g;

const EMPTY_CATCH_RE = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isTestFile(relPosix) {
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(relPosix) ||
    /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(relPosix)
  );
}

/**
 * Splits JS/TS source into comment spans and a code-only string that preserves
 * newlines so character offsets map 1:1 back to original line numbers.
 */
export function scanJsTokens(source) {
  let code = "";
  const comments = [];
  let i = 0;
  let line = 1;
  const n = source.length;

  const pushBlank = (ch) => {
    code += ch === "\n" ? "\n" : " ";
    if (ch === "\n") line += 1;
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      const startLine = line;
      const start = i;
      let text = "";
      while (i < n && source[i] !== "\n") {
        text += source[i];
        pushBlank(source[i]);
        i += 1;
      }
      comments.push({ line: startLine, start, end: i, text });
      continue;
    }

    if (ch === "/" && next === "*") {
      const startLine = line;
      const start = i;
      let text = "/*";
      pushBlank(source[i]);
      pushBlank(source[i + 1]);
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        text += source[i];
        pushBlank(source[i]);
        i += 1;
      }
      if (i < n) {
        text += "*/";
        pushBlank(source[i]);
        pushBlank(source[i + 1]);
        i += 2;
      }
      comments.push({ line: startLine, start, end: i, text });
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      code += ch;
      i += 1;
      while (i < n && source[i] !== quote) {
        if (source[i] === "\\") {
          code += source[i];
          if (source[i] === "\n") line += 1;
          i += 1;
          if (i < n) {
            code += source[i];
            if (source[i] === "\n") line += 1;
            i += 1;
          }
          continue;
        }
        code += source[i];
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      if (i < n) {
        code += source[i];
        i += 1;
      }
      continue;
    }

    code += ch;
    if (ch === "\n") line += 1;
    i += 1;
  }

  return { code, comments };
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

export function isForbiddenRendererSpecifier(spec, fileRelPosix) {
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
    const resolved = toPosix(
      path.posix.normalize(
        path.posix.join(path.posix.dirname(fileRelPosix), spec),
      ),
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

export function checkSourceBoundaries(source, relPosix) {
  const violations = [];
  const { code, comments } = scanJsTokens(source);
  const inRenderer =
    relPosix.startsWith("apps/jadekaninchen/apps/web/src/") &&
    !isTestFile(relPosix);

  if (inRenderer) {
    IMPORT_RE.lastIndex = 0;
    for (const match of code.matchAll(IMPORT_RE)) {
      const spec = match[2].trim();
      if (isForbiddenRendererSpecifier(spec, relPosix)) {
        const ln = lineNumberAt(code, match.index);
        violations.push(
          `${relPosix}:${ln}: renderer must not import "${spec}". ${RENDERER_HINT}`,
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

  const violations = [];
  for (const rel of files) {
    if (isTestFile(rel)) continue;
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    violations.push(...checkSourceBoundaries(source, rel));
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
  const { checkedFiles, violations } = runBoundaryCheck(root);
  if (violations.length > 0) {
    for (const v of violations) console.error(v);
    console.error(`boundary check failed (${violations.length} violation(s))`);
    process.exit(1);
  }
  console.log(`boundary check passed (${checkedFiles} files scanned)`);
}
