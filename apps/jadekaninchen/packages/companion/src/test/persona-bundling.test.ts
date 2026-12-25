import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { getAccountPaths } from "@jadekaninchen/core";
import {
  DEFAULT_PERSONA_CONTENT,
  loadSamplePersonaContent,
  PersonaService,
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

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = Buffer.from("RIFF\x10\x00\x00\x00WEBP", "latin1");

describe("Persona preset seeding and cover validation", () => {
  it("keeps default persona when seeding presets for legacy accounts and stays idempotent", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-persona-seed-"));
    try {
      const svc = new PersonaService(tmp);
      svc.ensurePresetPersonas("legacy");
      const seededIds = svc.listPersonas("legacy").map((p) => p.id);
      assert.deepEqual(seededIds, [
        "claude",
        "deepseek",
        "gemini",
        "gpt",
        "default",
      ]);

      const personasDir = getAccountPaths(tmp, "legacy").personasDir;
      assert.ok(fs.existsSync(path.join(personasDir, "default.md")));
      assert.ok(fs.existsSync(path.join(personasDir, ".presets-seeded")));

      svc.deletePersona("legacy", "claude");
      svc.ensurePresetPersonas("legacy");
      assert.ok(
        !svc.listPersonas("legacy").some((p) => p.id === "claude"),
        "Deleted preset must not respawn after .presets-seeded exists",
      );

      svc.savePersona("existing", "default", "name: Custom\nCustom body");
      svc.ensurePresetPersonas("existing");
      assert.equal(svc.getPersona("existing", "default").name, "Custom");
      assert.equal(svc.listPersonas("existing").length, 5);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("validates cover magic bytes, format matching, and size limits", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-persona-cover-"));
    try {
      const svc = new PersonaService(tmp);

      svc.savePersonaCover("acc1", "custom", PNG_BYTES, "png");
      assert.equal(svc.getPersonaCover("acc1", "custom")?.mime, "image/png");

      svc.savePersonaCover("acc1", "custom", JPEG_BYTES, "jpg");
      assert.equal(svc.getPersonaCover("acc1", "custom")?.mime, "image/jpeg");

      svc.savePersonaCover("acc1", "custom", WEBP_BYTES, "webp");
      assert.equal(svc.getPersonaCover("acc1", "custom")?.mime, "image/webp");

      assert.equal(svc.deletePersonaCover("acc1", "custom"), true);
      assert.equal(svc.getPersonaCover("acc1", "custom"), null);

      assert.throws(
        () => svc.savePersonaCover("acc1", "custom", PNG_BYTES, "jpg"),
        /does not match/,
      );
      assert.throws(
        () =>
          svc.savePersonaCover(
            "acc1",
            "custom",
            Buffer.from("not an image"),
            "png",
          ),
        /does not match/,
      );
      assert.throws(
        () => svc.savePersonaCover("acc1", "custom", Buffer.alloc(0), "png"),
        /cannot be empty/,
      );
      const oversized = Buffer.alloc(8 * 1024 * 1024 + 1);
      PNG_BYTES.copy(oversized);
      assert.throws(
        () => svc.savePersonaCover("acc1", "custom", oversized, "png"),
        /8 MB/,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
