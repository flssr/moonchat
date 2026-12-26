import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanCStyleTokens } from "./check-ratchet.mjs";

// Workspace entry point for crate discovery; everything below it is derived
// from the Cargo manifests so moved or added crates stay scanned.
export const WORKSPACE_MANIFEST = "apps/jadekaninchen/Cargo.toml";

// Allowed dependency directions, measured from the production graph on
// 2026-12-22 (see docs/history) minus views -> prefs, which was reclassified
// as a violation and fixed by moving persistence into actions, and minus
// demo's root privilege: demo is fixture data, not wiring, so it gets exactly
// its measured set instead of universal access. Every edge descends the layer
// order model/i18n/theme -> format/shell/ui -> logic/prefs -> forms -> state
// -> demo -> actions -> views, so the table is acyclic by construction. Keep
// it exact: widening it is a layering decision, not a gate fix.
export const ALLOWED_EDGES = {
  model: [],
  i18n: [],
  theme: [],
  format: ["i18n"],
  shell: ["model"],
  ui: ["theme"],
  logic: ["model", "format", "i18n"],
  prefs: ["shell"],
  forms: ["model", "logic", "i18n"],
  state: ["forms", "model", "prefs", "shell", "format", "i18n"],
  demo: ["forms", "i18n", "model", "state"],
  actions: [
    "state",
    "forms",
    "logic",
    "model",
    "prefs",
    "shell",
    "format",
    "i18n",
  ],
  views: [
    "actions",
    "state",
    "ui",
    "theme",
    "logic",
    "forms",
    "model",
    "format",
    "i18n",
  ],
};

// Composition roots wire the app together and may depend on any known unit.
// demo is deliberately NOT a root: nothing but app and test fixtures may
// import it, and its own dependencies stay at its measured fixture scope.
export const ROOT_UNITS = ["app", "lib", "main"];

// Dedicated test files are #[cfg(test)]-only and compose cross-layer
// fixtures: demo provides scene data and shell provides home-dir helpers.
// The extras require a verified #[cfg(test)] mount or tests/ placement, not
// just the file-name convention (see collectModuleMounts).
export const TEST_FILE_EXTRA = ["demo", "shell"];

const KNOWN_UNITS = new Set([...Object.keys(ALLOWED_EDGES), ...ROOT_UNITS]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

// A dedicated test file follows the repo convention: `*_tests.rs`, `tests.rs`,
// or anything under a `tests/` directory, wired via #[cfg(test)] + #[path].
export function isTestModulePath(relPosix) {
  return (
    /(?:^|\/)tests\//.test(relPosix) ||
    /(?:^|\/)tests\.rs$/.test(relPosix) ||
    /_tests\.rs$/.test(relPosix)
  );
}

// Module path segments of a file inside a crate source root.
function moduleSegments(relPosix) {
  const parts = relPosix.split("/");
  const last = parts[parts.length - 1];
  if (last === "mod.rs") parts.pop();
  else parts[parts.length - 1] = last.replace(/\.rs$/, "");
  return parts;
}

// Collects the first path segment(s) after a `crate::`-style prefix so that
// `use crate::{a, b::c}` yields [a, b] while `crate::a::b` yields [a].
function firstLevelTargets(text, start) {
  const targets = [];
  if (text[start] === "{") {
    let depth = 0;
    let i = start;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "{") {
        depth += 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        depth -= 1;
        i += 1;
        if (depth <= 0) break;
        continue;
      }
      if (depth === 1) {
        const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
        if (m) {
          let j = i - 1;
          while (j > start && /\s/.test(text[j])) j -= 1;
          const prev = text[j];
          if (prev === "{" || prev === ",") targets.push(m[0]);
          i += m[0].length;
          while (text.startsWith("::", i)) {
            i += 2;
            const sub = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
            if (!sub) break;
            i += sub[0].length;
          }
          continue;
        }
      }
      if (ch === ";" && depth === 0) break;
      i += 1;
    }
  } else {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(start));
    if (m) targets.push(m[0]);
  }
  return targets.filter((t) => t !== "self");
}

// Inline `mod name { ... }` bodies shift `super::` resolution below the file
// level; track their spans so an inline test module's `use super::item` is
// recognized as intra-unit instead of a crate-root reference.
function collectInlineModules(code) {
  const spans = [];
  for (const m of code.matchAll(/\bmod\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < code.length; i += 1) {
      if (code[i] === "{") depth += 1;
      else if (code[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    spans.push({ name: m[1], start: m.index, end: i });
  }
  return spans;
}

function activeModuleNames(spans, index) {
  return spans
    .filter((s) => index > s.start && index < s.end)
    .sort((a, b) => a.start - b.start)
    .map((s) => s.name);
}

// --- Cargo manifest subset reader -----------------------------------------

function cargoSections(text) {
  const sections = [];
  const headerRe = /^\s*(\[\[[^\]\r\n]+\]\]|\[[^\]\r\n]+\])\s*$/gm;
  let lastHeader = null;
  let lastIndex = 0;
  for (const m of text.matchAll(headerRe)) {
    if (lastHeader !== null) {
      sections.push({
        header: lastHeader,
        body: text.slice(lastIndex, m.index),
      });
    }
    lastHeader = m[1].trim();
    lastIndex = m.index + m[0].length;
  }
  if (lastHeader !== null) {
    sections.push({ header: lastHeader, body: text.slice(lastIndex) });
  }
  return sections;
}

function sectionValue(body, key) {
  // Accumulates until brackets balance so multi-line arrays are supported.
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`).exec(lines[i]);
    if (!m) continue;
    let value = m[1];
    let open = (value.match(/\[/g) ?? []).length;
    let close = (value.match(/\]/g) ?? []).length;
    while (open > close && i + 1 < lines.length) {
      i += 1;
      value += ` ${lines[i].trim()}`;
      open += (lines[i].match(/\[/g) ?? []).length;
      close += (lines[i].match(/\]/g) ?? []).length;
    }
    return value;
  }
  return null;
}

function parseTomlString(value) {
  const m = /^\s*"([^"]*)"/.exec(value ?? "");
  return m ? m[1] : null;
}

function parseTomlStringArray(value) {
  if (value === null) return [];
  return [...value.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}

function expandWorkspaceMember(root, member) {
  if (!member.includes("*")) return [member];
  const base = member.slice(0, member.indexOf("*"));
  const re = new RegExp(
    `^${member.replaceAll(".", "\\.").replaceAll("*", "[^/]+")}$`,
  );
  const baseDir = path.join(root, base);
  if (!fs.existsSync(baseDir)) return [];
  const matches = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = toPosix(path.posix.join(base, entry.name));
    if (
      re.test(candidate) &&
      fs.existsSync(path.join(root, candidate, "Cargo.toml"))
    ) {
      matches.push(candidate);
    }
  }
  return matches.sort();
}

// Windows tools (Set-Content, Notepad) rewrite manifests with BOM/CRLF; a
// dangling \r on a section's last key line breaks the subset reader and would
// silently fall back to default src/ entry paths, mis-scoping moved roots.
function readCargoManifest(file) {
  return fs
    .readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
}

// Derives crates and their source roots from the Cargo workspace: members ->
// per-member [lib]/[[bin]] paths (or src/ defaults) -> recursive .rs scan.
export function discoverRustCrates(root) {
  const manifestRel = WORKSPACE_MANIFEST;
  const manifestPath = path.join(root, manifestRel);
  if (!fs.existsSync(manifestPath)) {
    return {
      crates: [],
      error: `Cargo workspace manifest not found: ${manifestRel}; update WORKSPACE_MANIFEST in check-rust-layers.mjs.`,
    };
  }
  const workspaceDir = path.dirname(manifestRel);
  const workspaceText = readCargoManifest(manifestPath);
  const workspaceSection = cargoSections(workspaceText).find(
    (s) => s.header === "[workspace]",
  );
  if (!workspaceSection) {
    return {
      crates: [],
      error: `No [workspace] section in ${manifestRel}.`,
    };
  }
  const members = parseTomlStringArray(
    sectionValue(workspaceSection.body, "members"),
  );
  if (members.length === 0) {
    return {
      crates: [],
      error: `[workspace].members is missing or empty in ${manifestRel}.`,
    };
  }

  const crates = [];
  for (const pattern of members) {
    for (const relMember of expandWorkspaceMember(
      path.join(root, workspaceDir),
      pattern,
    )) {
      // Report members repo-relative so diagnostics match other gates.
      const member = toPosix(path.join(workspaceDir, relMember));
      const memberManifest = path.join(root, member, "Cargo.toml");
      if (!fs.existsSync(memberManifest)) {
        return {
          crates: [],
          error: `Workspace member "${member}" has no Cargo.toml.`,
        };
      }
      const text = readCargoManifest(memberManifest);
      const sections = cargoSections(text);
      const packageName =
        parseTomlString(
          sectionValue(
            sections.find((s) => s.header === "[package]")?.body ?? "",
            "name",
          ),
        ) ?? member.split("/").pop();
      const libSection = sections.find((s) => s.header === "[lib]");
      const libName =
        parseTomlString(sectionValue(libSection?.body ?? "", "name")) ??
        packageName.replaceAll("-", "_");
      const entryRels = [];
      if (libSection) {
        entryRels.push(
          parseTomlString(sectionValue(libSection.body, "path")) ??
            "src/lib.rs",
        );
      }
      for (const s of sections.filter((x) => x.header === "[[bin]]")) {
        entryRels.push(
          parseTomlString(sectionValue(s.body, "path")) ?? "src/main.rs",
        );
      }
      if (entryRels.length === 0) {
        // Cargo auto-discovers both defaults; use whichever exists.
        for (const d of ["src/lib.rs", "src/main.rs"]) {
          if (fs.existsSync(path.join(root, member, d))) entryRels.push(d);
        }
      }
      const entries = entryRels
        .map((rel) => ({
          rel,
          full: path.join(root, member, rel),
        }))
        .filter((e) => fs.existsSync(e.full));
      if (entries.length === 0) {
        return {
          crates: [],
          error: `Workspace member "${member}" has no discoverable Rust source root: none of [${entryRels.join(", ")}] exists.`,
        };
      }
      const roots = [
        ...new Set(entries.map((e) => toPosix(path.dirname(e.rel)))),
      ].sort();
      const files = [];
      const seen = new Set();
      for (const sourceRoot of roots) {
        const rootDir = path.join(root, member, sourceRoot);
        const stack = [rootDir];
        while (stack.length > 0) {
          const dir = stack.pop();
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (entry.name === "target") continue;
              stack.push(full);
            } else if (entry.isFile() && entry.name.endsWith(".rs")) {
              const posixFull = toPosix(full);
              if (seen.has(posixFull)) continue;
              seen.add(posixFull);
              files.push({
                full,
                rel: toPosix(path.relative(rootDir, full)),
                repoRel: toPosix(path.relative(root, full)),
              });
            }
          }
        }
      }
      files.sort((a, b) => a.rel.localeCompare(b.rel));
      crates.push({ name: packageName, libName, member, roots, files });
    }
  }
  crates.sort((a, b) => a.name.localeCompare(b.name));
  return { crates, error: null };
}

// --- Graph scan ------------------------------------------------------------

// Matches `mod x;` declarations preceded by an attribute run, on raw source
// (attribute strings must survive; comment spans are excluded). Text that
// merely looks like a mount inside a string literal is accepted as noise:
// it can only add an allowance for a file that does not exist.
const CFG_TEST_ATTR_RE = /#\[cfg\([^\]]*\btest\b[^\]]*\)\]/;
const CFG_HOT_ATTR_RE = /#\[cfg\([^\]]*feature\s*=\s*"hot"[^\]]*\)\]/;
const PATH_ATTR_RE = /#\[path\s*=\s*"([^"]*)"\]/;

function collectHotMirrorViolations(files, sources) {
  const libFile = files.find((f) => f.rel === "lib.rs");
  const mainFile = files.find((f) => f.rel === "main.rs");
  if (!libFile || !mainFile) return [];

  const scanRootMods = (src, requireHotAttr) => {
    const { comments } = scanCStyleTokens(src, { allowRust: true });
    const mods = new Set();
    const pattern = requireHotAttr
      ? /\b(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g
      : /\bpub\s+mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
    for (const m of src.matchAll(pattern)) {
      if (comments.some((c) => m.index >= c.start && m.index < c.end)) continue;
      const back = src.slice(Math.max(0, m.index - 200), m.index);
      const attrs = /((?:#\[[^\]]*\]\s*)+)$/.exec(back)?.[1] ?? "";
      if (CFG_TEST_ATTR_RE.test(attrs)) continue;
      if (requireHotAttr && !CFG_HOT_ATTR_RE.test(attrs)) continue;
      mods.add(m[1]);
    }
    return mods;
  };

  const hotMods = scanRootMods(sources.get(mainFile.full), true);
  if (hotMods.size === 0) return [];
  const libMods = scanRootMods(sources.get(libFile.full), false);
  const violations = [];
  for (const modName of [...libMods].sort()) {
    if (!hotMods.has(modName)) {
      violations.push(
        `${mainFile.repoRel}:1: missing \`#[cfg(feature = "hot")] mod ${modName};\` to mirror \`pub mod ${modName};\` in ${libFile.repoRel}. Keep main.rs hot modules synced with lib.rs so dx --hot-patch patches every module.`,
      );
    }
  }
  for (const modName of [...hotMods].sort()) {
    if (!libMods.has(modName)) {
      violations.push(
        `${mainFile.repoRel}:1: stale \`#[cfg(feature = "hot")] mod ${modName};\` has no matching top-level \`pub mod ${modName};\` in ${libFile.repoRel}. Remove the unused hot mirror declaration.`,
      );
    }
  }
  return violations;
}

function collectModuleMounts(files, sources) {
  const testMounted = new Set();
  const pathMounts = new Map();
  for (const file of files) {
    const src = sources.get(file.full);
    const { comments } = scanCStyleTokens(src, { allowRust: true });
    const dir = path.posix.dirname(file.rel);
    const declaringUnit = moduleSegments(file.rel)[0];
    for (const m of src.matchAll(
      /\b(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g,
    )) {
      if (comments.some((c) => m.index >= c.start && m.index < c.end)) continue;
      const back = src.slice(Math.max(0, m.index - 200), m.index);
      const attrs = /((?:#\[[^\]]*\]\s*)+)$/.exec(back);
      if (!attrs) continue;
      const at = (rel) => path.posix.normalize(path.posix.join(dir, rel));
      const pathAttr = PATH_ATTR_RE.exec(attrs[1]);
      if (pathAttr) {
        const rel = at(pathAttr[1]);
        // A #[path] mount defines where the module really lives: attribute
        // its edges to the declaring unit so a cross-unit mount cannot hide
        // an edge behind the mounted file's location.
        if (!pathMounts.has(rel)) pathMounts.set(rel, declaringUnit);
        if (CFG_TEST_ATTR_RE.test(attrs[1])) testMounted.add(rel);
      } else if (CFG_TEST_ATTR_RE.test(attrs[1])) {
        testMounted.add(at(`${m[1]}.rs`));
        testMounted.add(at(`${m[1]}/mod.rs`));
      }
    }
  }
  return { testMounted, pathMounts };
}

export function scanRustLayerGraph(root) {
  const discovery = discoverRustCrates(root);
  if (discovery.error) {
    return {
      crates: [],
      edges: [],
      discoveredUnits: [],
      error: discovery.error,
    };
  }
  const edges = [];
  const hotMirrorViolations = [];
  const discoveredUnits = new Map(); // unit -> first file repoRel (sorted input)
  for (const crate of discovery.crates) {
    const libNameRe = new RegExp(`\\b${crate.libName}::`, "g");
    const sources = new Map();
    for (const file of crate.files) {
      sources.set(file.full, fs.readFileSync(file.full, "utf8"));
    }
    hotMirrorViolations.push(
      ...collectHotMirrorViolations(crate.files, sources),
    );
    const { testMounted, pathMounts } = collectModuleMounts(
      crate.files,
      sources,
    );
    for (const file of crate.files) {
      const segs = moduleSegments(file.rel);
      const from = pathMounts.get(file.rel) ?? segs[0];
      if (!discoveredUnits.has(from)) discoveredUnits.set(from, file.repoRel);
      const src = sources.get(file.full);
      const { code } = scanCStyleTokens(src, { allowRust: true });
      const inlineMods = collectInlineModules(code);
      // The file-name convention alone could be faked by a production file,
      // so the fixture extras also require a real #[cfg(test)] mount or the
      // shared tests/ directory (whose parent chain is cfg(test)-mounted).
      const isTest =
        isTestModulePath(file.rel) &&
        (testMounted.has(file.rel) || /(?:^|\/)tests\//.test(file.rel));

      const addEdge = (to, index, detail, ambiguous) => {
        if (to === from) return;
        if (!KNOWN_UNITS.has(to)) {
          // super:: resolution is heuristic for #[path]-mounted modules, so
          // only unambiguous crate-root spellings report unknown targets.
          if (ambiguous) return;
          edges.push({
            from,
            to,
            file: file.repoRel,
            line: lineNumberAt(code, index),
            detail,
            isTest,
            unknown: true,
          });
          return;
        }
        edges.push({
          from,
          to,
          file: file.repoRel,
          line: lineNumberAt(code, index),
          detail,
          isTest,
          unknown: false,
        });
      };

      for (const m of code.matchAll(/\bcrate::/g)) {
        for (const t of firstLevelTargets(code, m.index + m[0].length)) {
          addEdge(t, m.index, `crate::${t}`, false);
        }
      }
      if (crate.libName !== "crate") {
        libNameRe.lastIndex = 0;
        for (const m of code.matchAll(libNameRe)) {
          for (const t of firstLevelTargets(code, m.index + m[0].length)) {
            addEdge(t, m.index, `${crate.libName}::${t}`, false);
          }
        }
      }
      let chainEnd = -1;
      for (const m of code.matchAll(/\bsuper::/g)) {
        if (m.index < chainEnd) continue;
        let cursor = m.index;
        let pops = 0;
        while (code.startsWith("super::", cursor)) {
          pops += 1;
          cursor += "super::".length;
        }
        chainEnd = cursor;
        const fullPath = [...segs, ...activeModuleNames(inlineMods, m.index)];
        const base = fullPath.slice(0, Math.max(0, fullPath.length - pops));
        if (base.length > 0) continue; // resolves inside the same top-level unit
        for (const t of firstLevelTargets(code, cursor)) {
          addEdge(t, m.index, `super::${t}`, true);
        }
      }
    }
  }
  return {
    crates: discovery.crates,
    edges,
    hotMirrorViolations,
    discoveredUnits: [...discoveredUnits.entries()].sort(),
    error: null,
  };
}

// --- Rule evaluation -------------------------------------------------------

function allowedTargets(unit, isTest) {
  const base = ALLOWED_EDGES[unit] ?? [];
  return isTest ? [...base, ...TEST_FILE_EXTRA] : base;
}

function findCycles(units, adjacency) {
  const cycles = [];
  const seenCycle = new Set();
  const state = new Map();
  const stack = [];
  const visit = (u) => {
    state.set(u, "open");
    stack.push(u);
    for (const v of adjacency.get(u) ?? []) {
      if (state.get(v) === "open") {
        const path = [...stack.slice(stack.indexOf(v)), v];
        // Rotate to the lexicographically smallest unit for a stable report.
        const minIdx = path
          .slice(0, -1)
          .reduce((best, x, i) => (x < path[best] ? i : best), 0);
        const rotated = [
          ...path.slice(minIdx, -1),
          ...path.slice(0, minIdx),
          path[minIdx],
        ];
        const key = rotated.join(" -> ");
        if (!seenCycle.has(key)) {
          seenCycle.add(key);
          cycles.push(rotated);
        }
      } else if (!state.has(v)) {
        visit(v);
      }
    }
    stack.pop();
    state.set(u, "done");
  };
  for (const u of units) if (!state.has(u)) visit(u);
  return cycles;
}

export function checkRustLayers(root) {
  const scan = scanRustLayerGraph(root);
  if (scan.error) {
    return {
      errors: [scan.error],
      violations: [],
      crates: [],
      matrix: {},
      edgeCount: 0,
      fileCount: 0,
    };
  }

  const violations = [];
  const seen = new Set();
  const pushViolation = (key, message) => {
    if (seen.has(key)) return;
    seen.add(key);
    violations.push(message);
  };

  const matrix = {};
  const adjacency = new Map();
  const graphUnits = new Set();
  // Test-file edges join the cycle graph and the --print matrix on purpose:
  // they are real module edges in the cargo-test build (views -> demo: 10 is
  // test-only). Consequence for future slices: a production edge that closes
  // a loop with test-file fixture imports (e.g. demo ever gaining a views
  // dependency, which today's table forbids) is reported as a cycle through
  // views/v1_tests.rs. That is deliberate; decide consciously before widening.
  for (const edge of scan.edges) {
    if (!edge.unknown) {
      const key = `${edge.from}->${edge.to}`;
      matrix[key] = (matrix[key] ?? 0) + 1;
      graphUnits.add(edge.from);
      graphUnits.add(edge.to);
      if (!adjacency.has(edge.from)) adjacency.set(edge.from, new Set());
      adjacency.get(edge.from).add(edge.to);
    }
    const dedupe = `${edge.file}:${edge.line}:${edge.from}->${edge.to}`;
    if (edge.unknown) {
      pushViolation(
        dedupe,
        `${edge.file}:${edge.line}: unknown top-level module "${edge.to}" referenced from "${edge.from}" (${edge.detail}). Classify it in ALLOWED_EDGES or ROOT_UNITS of .github/scripts/check-rust-layers.mjs before depending on it.`,
      );
      continue;
    }
    if (ROOT_UNITS.includes(edge.from)) continue;
    const allowed = allowedTargets(edge.from, edge.isTest);
    if (allowed.includes(edge.to)) continue;
    const list = allowed.length > 0 ? allowed.join(", ") : "none (leaf layer)";
    const scope = edge.isTest ? " (dedicated test file)" : "";
    pushViolation(
      dedupe,
      `${edge.file}:${edge.line}: forbidden dependency ${edge.from} -> ${edge.to} (${edge.detail})${scope}. Allowed targets for ${edge.from}: ${list}. Move shared code down a layer or route it through an allowed module.`,
    );
  }

  for (const [unit, firstFile] of scan.discoveredUnits) {
    if (KNOWN_UNITS.has(unit)) continue;
    pushViolation(
      `unit:${unit}`,
      `${firstFile}:1: top-level module "${unit}" is not classified. Add it to ALLOWED_EDGES or ROOT_UNITS of .github/scripts/check-rust-layers.mjs with an explicit layer rank.`,
    );
  }

  const sortedUnits = [...graphUnits].sort();
  for (const unit of sortedUnits) {
    if (adjacency.has(unit)) {
      adjacency.set(unit, new Set([...adjacency.get(unit)].sort()));
    }
  }
  for (const cycle of findCycles(sortedUnits, adjacency)) {
    pushViolation(
      `cycle:${cycle.join("->")}`,
      `rust-layers: dependency cycle ${cycle.join(" -> ")}. Break it by moving the shared code into the lowest layer that needs it.`,
    );
  }

  for (const msg of scan.hotMirrorViolations ?? []) {
    pushViolation(`hot-mirror:${msg}`, msg);
  }

  violations.sort();
  const fileCount = scan.crates.reduce((n, c) => n + c.files.length, 0);
  return {
    errors: [],
    violations,
    crates: scan.crates.map((c) => ({
      name: c.name,
      member: c.member,
      roots: c.roots,
      files: c.files.length,
    })),
    matrix,
    edgeCount: scan.edges.length,
    fileCount,
  };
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
  const result = checkRustLayers(root);

  if (result.errors.length > 0) {
    for (const e of result.errors) console.error(`[rust-layers] ${e}`);
    process.exit(1);
  }

  if (printOnly) {
    const sortedMatrix = {};
    for (const key of Object.keys(result.matrix).sort()) {
      sortedMatrix[key] = result.matrix[key];
    }
    console.log(
      JSON.stringify(
        {
          crates: result.crates,
          files: result.fileCount,
          edges: result.edgeCount,
          matrix: sortedMatrix,
          violations: result.violations,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  if (result.violations.length > 0) {
    for (const v of result.violations) console.error(v);
    console.error(
      `rust layer check failed (${result.violations.length} violation(s))`,
    );
    process.exit(1);
  }

  console.log(
    `rust layer check passed (${result.crates.length} crate(s), ${result.fileCount} files, ${Object.keys(result.matrix).length} unit edges)`,
  );
}
