import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  createTranslator,
  DICTS,
  formatDateTime,
  formatDurationByLocale,
  formatList,
  formatNumber,
  formatRelativeTimeByLocale,
  normalizeLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
  type DictKey,
  type LocaleCode,
} from "../locale/index.ts";

const WEB_SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const HAN_RE = /[\u4e00-\u9fff]/;

function collectSourceFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectSourceFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out.sort();
}

function isWhitelistedPath(filePath: string): boolean {
  const rel = path.relative(WEB_SRC_DIR, filePath).replace(/\\/g, "/");
  return rel.startsWith("locale/") || rel.startsWith("test/");
}

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{(\w+)\}/g);
  return [...new Set([...matches].map((m) => m[1]))].sort();
}

test("SUPPORTED_LOCALES aligns exactly with MondChat desktop client (zh, en, ja, de)", () => {
  assert.deepEqual(
    SUPPORTED_LOCALES.map((item) => [item.code, item.label]),
    [
      ["zh", "中文"],
      ["en", "English"],
      ["ja", "日本語"],
      ["de", "Deutsch"],
    ],
  );
  assert.deepEqual(Object.keys(DICTS).sort(), ["de", "en", "ja", "zh"]);
});

test("all four locale dictionaries share the exact same key set, non-empty values, and placeholders", () => {
  const locales: LocaleCode[] = ["zh", "en", "ja", "de"];
  const baseKeys = Object.keys(DICTS.en).sort();
  assert.ok(
    baseKeys.length >= 300,
    `Expected full UI dictionary, got ${baseKeys.length} keys`,
  );

  for (const code of locales) {
    const dict = DICTS[code];
    const keys = Object.keys(dict).sort();
    const missing = baseKeys.filter((k) => !(k in dict));
    const extra = keys.filter((k) => !(k in DICTS.en));

    assert.deepEqual(
      missing,
      [],
      `Locale "${code}" is missing keys: ${missing.join(", ")}`,
    );
    assert.deepEqual(
      extra,
      [],
      `Locale "${code}" has extra keys: ${extra.join(", ")}`,
    );

    for (const key of baseKeys as DictKey[]) {
      const value = dict[key];
      assert.equal(
        typeof value,
        "string",
        `Locale "${code}" key "${key}" must be a string`,
      );
      assert.ok(
        value.trim().length > 0,
        `Locale "${code}" key "${key}" must not be empty`,
      );

      const expectedVars = extractPlaceholders(DICTS.en[key]);
      const actualVars = extractPlaceholders(value);
      assert.deepEqual(
        actualVars,
        expectedVars,
        `Placeholder mismatch for "${key}" in "${code}": expected ${JSON.stringify(expectedVars)}, got ${JSON.stringify(actualVars)}`,
      );
    }
  }
});

test("apps/web/src TS and TSX files contain zero hardcoded Chinese string literals outside locale/ and test/", () => {
  const files = collectSourceFiles(WEB_SRC_DIR, [".ts", ".tsx"]).filter(
    (file) => !isWhitelistedPath(file),
  );
  assert.ok(files.length > 0, "Expected TS/TSX source files to scan");

  const violations: string[] = [];

  for (const file of files) {
    const sourceText = fs.readFileSync(file, "utf8");
    const rel = path.relative(WEB_SRC_DIR, file).replace(/\\/g, "/");
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(
      file,
      sourceText,
      ts.ScriptTarget.Latest,
      true,
      kind,
    );

    const visit = (node: ts.Node) => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)
      ) {
        const text = node.text;
        if (HAN_RE.test(text)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${rel}:${line + 1}: ${JSON.stringify(text.trim())}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  assert.deepEqual(
    violations,
    [],
    `Found hardcoded Chinese string literals:\n${violations.join("\n")}`,
  );
});

test("apps/web/src non-locale TS/TSX/CSS files contain zero Chinese comments", () => {
  const files = collectSourceFiles(WEB_SRC_DIR, [".ts", ".tsx", ".css"]).filter(
    (file) => !isWhitelistedPath(file),
  );
  const violations: string[] = [];

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(WEB_SRC_DIR, file).replace(/\\/g, "/");
    const commentMatches = text.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g);
    for (const match of commentMatches) {
      if (HAN_RE.test(match[0])) {
        const line = text.slice(0, match.index ?? 0).split("\n").length;
        violations.push(`${rel}:${line}: ${match[0].slice(0, 80)}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found Chinese comments in web sources:\n${violations.join("\n")}`,
  );
});

test("resolveLocale follows strict priority: user choice > system language > en fallback", () => {
  assert.equal(normalizeLocale("zh-CN"), "zh");
  assert.equal(normalizeLocale("ja-JP"), "ja");
  assert.equal(normalizeLocale("de-AT"), "de");
  assert.equal(normalizeLocale("en-GB"), "en");
  assert.equal(normalizeLocale("fr-FR"), null);
  assert.equal(normalizeLocale(""), null);

  assert.equal(
    resolveLocale({ userChoice: "ja", systemLocales: ["de-DE", "zh-CN"] }),
    "ja",
  );
  assert.equal(
    resolveLocale({ userChoice: null, systemLocales: ["fr-FR", "de-DE"] }),
    "de",
  );
  assert.equal(
    resolveLocale({ userChoice: "", systemLocales: ["zh-Hans-CN"] }),
    "zh",
  );
  assert.equal(
    resolveLocale({ userChoice: "invalid", systemLocales: ["es-ES"] }),
    "en",
  );
  assert.equal(resolveLocale({ userChoice: null, systemLocales: [] }), "en");
});

test("createTranslator falls back cleanly and warns with key name in dev mode", () => {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  const missingRecorded: Array<{ key: string; locale: LocaleCode }> = [];

  try {
    const t = createTranslator("de", {
      isDev: true,
      onMissingKey: (key, locale) => missingRecorded.push({ key, locale }),
    });
    const result = t("nonExistentTestKey" as DictKey);
    assert.equal(result, "nonExistentTestKey");
    assert.deepEqual(missingRecorded, [
      { key: "nonExistentTestKey", locale: "de" },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes("nonExistentTestKey"));
    assert.ok(warnings[0].includes("de"));
  } finally {
    console.warn = originalWarn;
  }
});

test("locale-aware formatters format relative time, duration, numbers, dates, and lists across all 4 locales", () => {
  const now = new Date(2026, 11, 11, 12, 0, 0).getTime();

  assert.equal(formatRelativeTimeByLocale(now - 20_000, "zh", now), "刚刚");
  assert.equal(formatRelativeTimeByLocale(now - 20_000, "en", now), "just now");
  assert.equal(formatRelativeTimeByLocale(now - 20_000, "ja", now), "たった今");
  assert.equal(
    formatRelativeTimeByLocale(now - 20_000, "de", now),
    "gerade eben",
  );

  const threeMinAgo = now - 3 * 60_000;
  assert.ok(formatRelativeTimeByLocale(threeMinAgo, "zh", now).includes("3"));
  assert.ok(formatRelativeTimeByLocale(threeMinAgo, "en", now).includes("3"));
  assert.ok(formatRelativeTimeByLocale(threeMinAgo, "ja", now).includes("3"));
  assert.ok(formatRelativeTimeByLocale(threeMinAgo, "de", now).includes("3"));

  assert.equal(formatDurationByLocale(3000, "zh"), "3 秒");
  assert.equal(formatDurationByLocale(3000, "en"), "3 s");
  assert.equal(formatDurationByLocale(3000, "ja"), "3 秒");
  assert.equal(formatDurationByLocale(3000, "de"), "3 Sek.");
  assert.equal(formatDurationByLocale(1_800_000, "ja"), "30 分");
  assert.equal(formatDurationByLocale(3_600_000, "de"), "1 Std.");

  assert.ok(formatNumber(12345, "en").includes("12,345"));
  assert.ok(formatNumber(12345, "de").includes("12.345"));
  assert.ok(formatDateTime(now, "ja").length > 4);
  assert.ok(formatList(["G1", "G2"], "zh").includes("G1"));
  assert.ok(formatList(["G1", "G2"], "de").includes("G2"));
});
