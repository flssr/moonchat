import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PERSONA_CONTENT,
  loadSamplePersonaContent,
  SUPPORTED_PERSONA_LOCALES,
} from "../index.js";

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const sourceDir = path.join(packageDir, "personas");
const distDir = path.join(packageDir, "dist", "personas");

describe("Bundled sample personas ship inside dist", () => {
  it("places all four persona markdown files in dist/personas with non-empty content", () => {
    for (const locale of SUPPORTED_PERSONA_LOCALES) {
      const distFile = path.join(distDir, `${locale}.md`);
      const sourceFile = path.join(sourceDir, `${locale}.md`);

      assert.ok(
        fs.existsSync(distFile),
        `dist/personas/${locale}.md is missing`,
      );
      assert.ok(
        fs.statSync(distFile).size > 0,
        `dist/personas/${locale}.md is empty`,
      );
      assert.equal(
        fs.readFileSync(distFile, "utf8"),
        fs.readFileSync(sourceFile, "utf8"),
        `dist/personas/${locale}.md does not match the source persona`,
      );
    }
  });

  it("returns localized persona content instead of silently falling back to English", () => {
    assert.equal(
      DEFAULT_PERSONA_CONTENT,
      fs.readFileSync(path.join(distDir, "en.md"), "utf8"),
    );

    const english = loadSamplePersonaContent("en");
    for (const locale of ["zh", "ja", "de"] as const) {
      const content = loadSamplePersonaContent(locale);
      assert.notEqual(
        content,
        english,
        `${locale} sample persona fell back to English`,
      );
      assert.equal(
        content,
        fs.readFileSync(path.join(distDir, `${locale}.md`), "utf8"),
      );
    }

    assert.ok(loadSamplePersonaContent("zh").includes("玉兔"));
    assert.ok(loadSamplePersonaContent("ja").includes("玉兎"));
    assert.ok(loadSamplePersonaContent("de").includes("Schreibstil"));
  });
});
