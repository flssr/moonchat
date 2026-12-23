import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanJsSource } from "./js-lexer.mjs";

const BASELINE_REL = ".github/guardrails/baseline.json";

const SKIPPED_DIRS = new Set([
  ".git",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".pnpm-store",
  "node_modules",
  "dist",
  "build",
  "release",
  "coverage",
  "staged-resources",
  "target",
]);

const JS_TS_EXT_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const GENERATED_DART_RE = /\.(?:pb|pbenum|pbjson|pbserver|g|freezed)\.dart$/;
const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const TODO_RE = /\b(?:TODO|FIXME|HACK|workaround)\b/i;

export const METRIC_GUIDANCE = {
  "jadekaninchen.setTimeout":
    "Do not hide async state races behind raw timers; drive transitions from explicit state or events.",
  "desktop.dynamic":
    "Do not introduce new dynamic types; decode payloads into typed Dart models at the boundary.",
  "desktop.timer":
    "Avoid scattered manual Timer instances that can leak without cancel(); centralize timer ownership.",
  "backend.emptyCatch":
    "Never swallow exceptions silently; log with context, rethrow, or translate into a domain exception.",
  todosAndWorkarounds:
    "Do not leave TODO, FIXME, HACK, or workaround comments in production source; fix the issue or track it outside the codebase.",
  "cjkCommentLines.java":
    "Repository convention requires concise English why-only comments in all new/edited code.",
  "cjkCommentLines.dart":
    "Repository convention requires concise English why-only comments in all new/edited code.",
  "cjkCommentLines.ts":
    "Repository convention requires concise English why-only comments in all new/edited code.",
  "cjkCommentLines.rs":
    "Repository convention requires concise English why-only comments in all new/edited code.",
  dartIgnoreDirectives:
    "Do not suppress Dart analyzer diagnostics with // ignore: or // ignore_for_file:; fix the underlying warning.",
};

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isJsTestFile(relPosix) {
  return (
    /(?:^|\/)(?:test|tests|__tests__)\//.test(relPosix) ||
    /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(relPosix)
  );
}

export function countLines(source) {
  if (source.length === 0) return 0;
  const trimmed = source.replace(/\r?\n$/, "");
  return trimmed.split(/\r?\n/).length;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

/**
 * Lexes C-family source (Java, Dart, Rust, JS/TS) into newline-preserving code (comments
 * and string bodies replaced with spaces) plus raw comment spans and per-line comment text.
 */
export function scanCStyleTokens(
  source,
  {
    allowTripleQuote = false,
    allowRawDartString = false,
    allowRust = false,
  } = {},
) {
  let code = "";
  const comments = [];
  const commentLines = new Map();
  let i = 0;
  let line = 1;
  const n = source.length;

  const appendBlank = (ch) => {
    code += ch === "\n" ? "\n" : " ";
    if (ch === "\n") line += 1;
  };

  const recordCommentLine = (ln, text) => {
    const prev = commentLines.get(ln);
    commentLines.set(ln, prev ? `${prev} ${text}` : text);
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
        appendBlank(source[i]);
        i += 1;
      }
      comments.push({ line: startLine, start, end: i, text });
      recordCommentLine(startLine, text.slice(2));
      continue;
    }

    if (ch === "/" && next === "*") {
      const startLine = line;
      const start = i;
      let text = "/*";
      appendBlank(source[i]);
      appendBlank(source[i + 1]);
      i += 2;
      let curLineText = "";
      let curLine = line;
      let depth = 1;
      while (i < n && depth > 0) {
        if (allowRust && source[i] === "/" && source[i + 1] === "*") {
          depth += 1;
          text += "/*";
          curLineText += "/*";
          appendBlank(source[i]);
          appendBlank(source[i + 1]);
          i += 2;
          continue;
        }
        if (source[i] === "*" && source[i + 1] === "/") {
          depth -= 1;
          text += "*/";
          curLineText += "*/";
          appendBlank(source[i]);
          appendBlank(source[i + 1]);
          i += 2;
          continue;
        }
        const c = source[i];
        text += c;
        if (c === "\n") {
          recordCommentLine(curLine, curLineText);
          curLineText = "";
          appendBlank(c);
          curLine = line;
        } else {
          curLineText += c;
          appendBlank(c);
        }
        i += 1;
      }
      if (curLineText.length > 0) {
        recordCommentLine(curLine, curLineText);
      }
      comments.push({ line: startLine, start, end: i, text });
      continue;
    }

    if (allowRust) {
      const prevCh = i > 0 ? source[i - 1] : " ";
      const rawPrefixLen =
        ch === "r" && !/[A-Za-z0-9_$]/.test(prevCh)
          ? 1
          : (ch === "b" || ch === "c") &&
              next === "r" &&
              !/[A-Za-z0-9_$]/.test(prevCh)
            ? 2
            : 0;
      if (rawPrefixLen > 0) {
        let j = i + rawPrefixLen;
        let hashes = 0;
        while (source[j] === "#") {
          hashes += 1;
          j += 1;
        }
        if (source[j] === '"') {
          const delim = `"${"#".repeat(hashes)}`;
          for (let k = i; k <= j; k += 1) {
            appendBlank(source[k]);
          }
          i = j + 1;
          while (i < n && !source.startsWith(delim, i)) {
            appendBlank(source[i]);
            i += 1;
          }
          for (let k = 0; k < delim.length && i < n; k += 1) {
            appendBlank(source[i]);
            i += 1;
          }
          continue;
        }
      }
      if (ch === "'") {
        const isCharLiteral =
          next === "\\" || (source[i + 2] === "'" && source[i + 1] !== "\n");
        if (!isCharLiteral) {
          code += ch;
          i += 1;
          continue;
        }
      }
    }

    if (allowRawDartString && ch === "r" && (next === "'" || next === '"')) {
      const isTriple =
        allowTripleQuote && source[i + 2] === next && source[i + 3] === next;
      const delim = isTriple ? next.repeat(3) : next;
      const prevCh = i > 0 ? source[i - 1] : " ";
      if (!/[A-Za-z0-9_$]/.test(prevCh)) {
        appendBlank(ch);
        i += 1;
        for (let k = 0; k < delim.length; k += 1) {
          appendBlank(source[i]);
          i += 1;
        }
        while (i < n && !source.startsWith(delim, i)) {
          appendBlank(source[i]);
          i += 1;
        }
        for (let k = 0; k < delim.length && i < n; k += 1) {
          appendBlank(source[i]);
          i += 1;
        }
        continue;
      }
    }

    if (
      allowTripleQuote &&
      (ch === '"' || ch === "'") &&
      next === ch &&
      source[i + 2] === ch
    ) {
      const delim = ch.repeat(3);
      for (let k = 0; k < 3; k += 1) {
        appendBlank(source[i]);
        i += 1;
      }
      while (i < n && !source.startsWith(delim, i)) {
        if (source[i] === "\\" && i + 1 < n) {
          appendBlank(source[i]);
          appendBlank(source[i + 1]);
          i += 2;
          continue;
        }
        appendBlank(source[i]);
        i += 1;
      }
      for (let k = 0; k < 3 && i < n; k += 1) {
        appendBlank(source[i]);
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      appendBlank(ch);
      i += 1;
      while (i < n && source[i] !== quote) {
        if (source[i] === "\\" && i + 1 < n) {
          appendBlank(source[i]);
          appendBlank(source[i + 1]);
          i += 2;
          continue;
        }
        appendBlank(source[i]);
        i += 1;
      }
      if (i < n) {
        appendBlank(source[i]);
        i += 1;
      }
      continue;
    }

    code += ch;
    if (ch === "\n") line += 1;
    i += 1;
  }

  return { code, comments, commentLines };
}

function walkFiles(dir, root, filterFn, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && SKIPPED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = toPosix(path.relative(root, full));
    if (entry.isDirectory()) {
      if (rel === "desktop/lib/dispatch/proto") continue;
      walkFiles(full, root, filterFn, out);
    } else if (entry.isFile() && filterFn(rel, entry.name)) {
      out.push(rel);
    }
  }
}

function collectSourceFiles(root) {
  const java = [];
  const backendDir = path.join(root, "backend");
  if (fs.existsSync(backendDir)) {
    for (const entry of fs.readdirSync(backendDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      walkFiles(
        path.join(backendDir, entry.name, "src/main/java"),
        root,
        (_, name) => name.endsWith(".java"),
        java,
      );
    }
  }

  const dart = [];
  walkFiles(
    path.join(root, "desktop/lib"),
    root,
    (_, name) => name.endsWith(".dart") && !GENERATED_DART_RE.test(name),
    dart,
  );

  const ts = [];
  for (const dir of ["apps/jadekaninchen", "site", ".github/scripts"]) {
    walkFiles(
      path.join(root, dir),
      root,
      (rel, name) => JS_TS_EXT_RE.test(name) && !isJsTestFile(rel),
      ts,
    );
  }

  const rust = [];
  walkFiles(
    path.join(root, "apps/jadekaninchen/apps/desktop/src"),
    root,
    (_, name) => name.endsWith(".rs"),
    rust,
  );

  java.sort();
  dart.sort();
  ts.sort();
  rust.sort();
  return { java, dart, ts, rust };
}

function pushMatches(code, regex, rel, bucket) {
  regex.lastIndex = 0;
  for (const match of code.matchAll(regex)) {
    bucket.push(`${rel}:${lineNumberAt(code, match.index)}`);
  }
}

export function scanMetrics(root, godFileLimit = 800) {
  const files = collectSourceFiles(root);
  const hits = {
    "jadekaninchen.setTimeout": [],
    "desktop.dynamic": [],
    "desktop.timer": [],
    "backend.emptyCatch": [],
    todosAndWorkarounds: [],
    "cjkCommentLines.java": [],
    "cjkCommentLines.dart": [],
    "cjkCommentLines.ts": [],
    "cjkCommentLines.rs": [],
    dartIgnoreDirectives: [],
  };
  const largeFiles = {};

  for (const rel of files.java) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = countLines(src);
    if (lines > godFileLimit) largeFiles[rel] = lines;

    const { code, comments, commentLines } = scanCStyleTokens(src, {
      allowTripleQuote: true,
    });
    const emptyCatchRe = /\bcatch\s*\([^)]*\)\s*\{\s*\}/g;
    for (const match of code.matchAll(emptyCatchRe)) {
      const braceStart = match.index + match[0].indexOf("{");
      const braceEnd = match.index + match[0].length - 1;
      const hasComment = comments.some(
        (c) => c.start > braceStart && c.end <= braceEnd,
      );
      if (!hasComment) {
        hits["backend.emptyCatch"].push(
          `${rel}:${lineNumberAt(code, match.index)}`,
        );
      }
    }
    for (const [ln, text] of commentLines) {
      if (CJK_RE.test(text)) hits["cjkCommentLines.java"].push(`${rel}:${ln}`);
      if (TODO_RE.test(text)) hits.todosAndWorkarounds.push(`${rel}:${ln}`);
    }
  }

  for (const rel of files.dart) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = countLines(src);
    if (lines > godFileLimit) largeFiles[rel] = lines;

    const { code, comments, commentLines } = scanCStyleTokens(src, {
      allowTripleQuote: true,
      allowRawDartString: true,
    });
    pushMatches(code, /\bdynamic\b/g, rel, hits["desktop.dynamic"]);
    pushMatches(
      code,
      /\bTimer(?:\.periodic)?\s*\(/g,
      rel,
      hits["desktop.timer"],
    );
    for (const c of comments) {
      if (/^\/\/\s*ignore(?:_for_file)?\s*:/.test(c.text)) {
        hits.dartIgnoreDirectives.push(`${rel}:${c.line}`);
      }
    }
    for (const [ln, text] of commentLines) {
      if (CJK_RE.test(text)) hits["cjkCommentLines.dart"].push(`${rel}:${ln}`);
      if (TODO_RE.test(text)) hits.todosAndWorkarounds.push(`${rel}:${ln}`);
    }
  }

  for (const rel of files.ts) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = countLines(src);
    if (lines > godFileLimit) largeFiles[rel] = lines;

    const isJsx = /\.[jt]sx$/.test(rel);
    const { code, commentLines } = scanJsSource(src, { isJsx });
    if (rel.startsWith("apps/jadekaninchen/")) {
      pushMatches(
        code,
        /\bsetTimeout\s*\(/g,
        rel,
        hits["jadekaninchen.setTimeout"],
      );
    }
    for (const [ln, text] of commentLines) {
      if (CJK_RE.test(text)) hits["cjkCommentLines.ts"].push(`${rel}:${ln}`);
      if (TODO_RE.test(text)) hits.todosAndWorkarounds.push(`${rel}:${ln}`);
    }
  }

  for (const rel of files.rust) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const lines = countLines(src);
    if (lines > godFileLimit) largeFiles[rel] = lines;

    const { commentLines } = scanCStyleTokens(src, { allowRust: true });
    for (const [ln, text] of commentLines) {
      if (CJK_RE.test(text)) hits["cjkCommentLines.rs"].push(`${rel}:${ln}`);
      if (TODO_RE.test(text)) hits.todosAndWorkarounds.push(`${rel}:${ln}`);
    }
  }

  const sortedLargeFiles = {};
  for (const key of Object.keys(largeFiles).sort()) {
    sortedLargeFiles[key] = largeFiles[key];
  }

  const counts = {};
  for (const [key, list] of Object.entries(hits)) {
    counts[key] = list.length;
  }

  return { counts, hits, largeFiles: sortedLargeFiles };
}

export function evaluateRatchet(baseline, current) {
  const failures = [];
  const lowerable = [];

  for (const [metric, limit] of Object.entries(baseline.metrics)) {
    const value = current.counts[metric] ?? 0;
    if (value > limit) {
      const sample = (current.hits[metric] ?? []).slice(0, 15).join(", ");
      const extra =
        (current.hits[metric]?.length ?? 0) > 15
          ? ` (+${current.hits[metric].length - 15} more)`
          : "";
      const guide =
        METRIC_GUIDANCE[metric] ?? "Reduce occurrences back to baseline.";
      failures.push(
        `[ratchet] ${metric}: ${value} > baseline ${limit}\n  Locations: ${sample}${extra}\n  Guidance: ${guide}`,
      );
    } else if (value < limit) {
      lowerable.push(
        `[ratchet] ${metric}: improved ${limit} -> ${value}; consider lowering ${BASELINE_REL}.`,
      );
    }
  }

  const maxLines = baseline.godFiles.maxLines;
  const allowlist = baseline.godFiles.allowlist ?? {};

  for (const [rel, lines] of Object.entries(current.largeFiles)) {
    if (Object.hasOwn(allowlist, rel)) {
      const cap = allowlist[rel];
      if (lines > cap) {
        failures.push(
          `[ratchet] godFiles: ${rel} grew from ${cap} to ${lines} lines (hard cap for new files is ${maxLines}). Extract cohesive units instead of growing this file.`,
        );
      } else if (lines < cap) {
        lowerable.push(
          `[ratchet] godFiles: ${rel} shrank ${cap} -> ${lines}; consider lowering its allowlist cap in ${BASELINE_REL}.`,
        );
      }
    } else {
      failures.push(
        `[ratchet] godFiles: ${rel} has ${lines} lines (exceeds ${maxLines}-line limit and is not in allowlist). Split it into smaller cohesive modules.`,
      );
    }
  }

  for (const rel of Object.keys(allowlist)) {
    if (!Object.hasOwn(current.largeFiles, rel)) {
      lowerable.push(
        `[ratchet] godFiles: ${rel} is now <= ${maxLines} lines (or removed); consider removing it from the allowlist in ${BASELINE_REL}.`,
      );
    }
  }

  return { failures, lowerable };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const printOnly = process.argv.includes("--print");
  const baselinePath = path.join(root, BASELINE_REL);

  if (printOnly) {
    const current = scanMetrics(root, 800);
    console.log(
      JSON.stringify(
        {
          metrics: current.counts,
          godFiles: { maxLines: 800, allowlist: current.largeFiles },
        },
        null,
        2,
      ),
    );
    if (current.hits.todosAndWorkarounds.length > 0) {
      console.error(
        "todosAndWorkarounds hits:",
        current.hits.todosAndWorkarounds,
      );
    }
    if (current.hits["backend.emptyCatch"].length > 0) {
      console.error(
        "backend.emptyCatch hits:",
        current.hits["backend.emptyCatch"],
      );
    }
    if (current.hits.dartIgnoreDirectives.length > 0) {
      console.error(
        "dartIgnoreDirectives hits:",
        current.hits.dartIgnoreDirectives,
      );
    }
    process.exit(0);
  }

  if (!fs.existsSync(baselinePath)) {
    console.error(`Missing baseline file: ${BASELINE_REL}`);
    process.exit(1);
  }

  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const current = scanMetrics(root, baseline.godFiles.maxLines);
  const { failures, lowerable } = evaluateRatchet(baseline, current);

  for (const msg of lowerable) console.log(msg);
  if (failures.length > 0) {
    for (const msg of failures) console.error(msg);
    console.error(`ratchet check failed (${failures.length} regression(s))`);
    process.exit(1);
  }

  console.log(
    `ratchet check passed (${Object.keys(baseline.metrics).length} metrics, ${Object.keys(current.largeFiles).length} allowlisted large files)`,
  );
}
