import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkSourceBoundaries,
  isForbiddenRendererSpecifier,
  runBoundaryCheck,
} from "./check-boundaries.mjs";
import {
  compareDartWithProto,
  compareJadekaninchenWithProto,
  parseDartProto,
  parseProtoSchema,
  runProtoSyncCheck,
} from "./check-proto-sync.mjs";
import {
  countLines,
  evaluateRatchet,
  scanCStyleTokens,
} from "./check-ratchet.mjs";
import { scanJsSource } from "./js-lexer.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPTS_DIR, "../..");

describe("js-lexer", () => {
  it("handles nested template interpolations containing backticks, regexes, and braces", () => {
    const src =
      'const x = `hello ${foo("`", /[`]/, { a: 1 })} world`; // TODO: real comment\n';
    const res = scanJsSource(src);
    assert.equal(res.unterminated, false);
    assert.equal(res.code.length, src.length);
    assert.equal(res.comments.length, 1);
    assert.match(res.comments[0].text, /TODO: real comment/);
    assert.equal(res.commentLines.get(1)?.trim(), "TODO: real comment");
  });

  it("does not treat https:// inside strings as a comment", () => {
    const src = 'const url = "https://example.com/a/b";\n';
    const res = scanJsSource(src);
    assert.equal(res.comments.length, 0);
    assert.equal(res.stringTokens.length, 1);
    assert.equal(res.stringTokens[0].value, "https://example.com/a/b");
  });

  it("never desyncs on real production scripts when // @ts-ignore is appended at EOF", () => {
    for (const name of [
      "check-boundaries.mjs",
      "check-proto-sync.mjs",
      "check-docs.mjs",
      "check-site.mjs",
      "check-ratchet.mjs",
      "js-lexer.mjs",
    ]) {
      const src = fs.readFileSync(path.join(SCRIPTS_DIR, name), "utf8");
      const augmented = `${src}\n// @ts-ignore\n`;
      const violations = checkSourceBoundaries(
        augmented,
        `.github/scripts/${name}`,
      );
      assert.ok(
        violations.some((v) => v.includes("@ts-ignore")),
        `Expected trailing @ts-ignore to be detected in ${name}`,
      );
    }
  });
});

describe("check-boundaries", () => {
  const webFile = "apps/jadekaninchen/apps/web/src/components/Chat.tsx";

  it("rejects electron, node built-ins, and desktop paths in renderer", () => {
    assert.equal(isForbiddenRendererSpecifier("electron", webFile), true);
    assert.equal(isForbiddenRendererSpecifier("node:fs", webFile), true);
    assert.equal(isForbiddenRendererSpecifier("child_process", webFile), true);
    assert.equal(isForbiddenRendererSpecifier("fs/promises", webFile), true);
    assert.equal(
      isForbiddenRendererSpecifier("@jadekaninchen/desktop", webFile),
      true,
    );
    assert.equal(
      isForbiddenRendererSpecifier("../../../desktop/src/main.js", webFile),
      true,
    );
  });

  it("allows workspace core and relative renderer imports", () => {
    assert.equal(
      isForbiddenRendererSpecifier("@jadekaninchen/core", webFile),
      false,
    );
    assert.equal(isForbiddenRendererSpecifier("./Avatar.tsx", webFile), false);
    assert.equal(isForbiddenRendererSpecifier("react", webFile), false);
  });

  it("produces zero false positives on strings and cross-statement exports", () => {
    const clean = [
      `const s1 = 'import fs from "fs"';`,
      `const s2 = "call require('child_process')";`,
      `const s3 = "await import('electron')";`,
      `const s4 = "try {} catch {}";`,
      `export const a = 1;`,
      `const msg = "copy from 'node:fs'";`,
      `export const b = 2`,
      `const msg2 = "also from 'electron'"`,
      `const re = /import fs from "fs"/;`,
    ].join("\n");
    assert.deepEqual(checkSourceBoundaries(clean, webFile), []);
  });

  it("catches static, multiline, re-export, dynamic, template, and require imports", () => {
    const bad = [
      `import { ipcRenderer } from "electron";`,
      `import {\n  readFile,\n} from "node:fs";`,
      `export { join } from "path";`,
      `export * from "node:os";`,
      `const e1 = await import("electron");`,
      "const e2 = await import(`electron`);",
      `const cp = require("child_process");`,
      "const fsMod = require(`node:fs`);",
      `import { main } from "../../../desktop/src/main.js";`,
    ].join("\n");
    const violations = checkSourceBoundaries(bad, webFile);
    assert.equal(violations.length, 9);
    for (const v of violations) {
      assert.match(v, /preload\.cts/);
    }
  });

  it("normalizes Windows backslashes in checkSourceBoundaries", () => {
    const winPath = "apps\\jadekaninchen\\apps\\web\\src\\App.tsx";
    const violations = checkSourceBoundaries(
      'import fs from "node:fs";',
      winPath,
    );
    assert.equal(violations.length, 1);
    assert.match(
      violations[0],
      /^apps\/jadekaninchen\/apps\/web\/src\/App\.tsx:1:/,
    );
  });

  it("flags ts-ignore, unjustified biome-ignore, and empty catch without flagging strings", () => {
    const clean = [
      'const msg = "mention @ts-ignore and biome-ignore in string";',
      "// biome-ignore lint/suspicious/noExplicitAny: third-party callback lacks types",
      "try { work(); } catch { /* intentional noop during shutdown */ }",
    ].join("\n");
    assert.deepEqual(checkSourceBoundaries(clean, webFile), []);

    const bad = [
      'import { ipcRenderer } from "electron";',
      "// @ts-ignore",
      "// biome-ignore lint/suspicious/noExplicitAny",
      "try { work(); } catch {}",
    ].join("\n");
    const violations = checkSourceBoundaries(bad, webFile);
    assert.equal(violations.length, 4);
    assert.match(violations[0], /preload\.cts/);
    assert.match(violations[1], /@ts-ignore/);
    assert.match(violations[2], /biome-ignore/);
    assert.match(violations[3], /empty catch/);
  });

  it("ignores trailing comment outside empty catch braces", () => {
    const bad = "try { work(); } catch {} // outside braces";
    assert.equal(checkSourceBoundaries(bad, webFile).length, 1);
  });

  it("allows renderer test files and excludes them from runBoundaryCheck count", () => {
    const testFile = "apps/jadekaninchen/apps/web/src/test/foo.test.ts";
    assert.deepEqual(
      checkSourceBoundaries('import fs from "node:fs";', testFile),
      [],
    );
    const res = runBoundaryCheck(REPO_ROOT);
    assert.deepEqual(res.violations, []);
    assert.ok(res.checkedFiles > 0 && res.checkedFiles < 130);
  });
});

describe("check-proto-sync", () => {
  const sampleProto = `
    syntax = "proto3";
    enum Status {
      STATUS_UNSPECIFIED = 0;
      STATUS_OK = 1;
    }
    message Ping {
      string request_id = 1;
      optional int32 ttl_ms = 2;
    }
  `;

  const sampleDart = `
    class Status extends $pb.ProtobufEnum {
      static const Status STATUS_UNSPECIFIED = Status._(0, 'STATUS_UNSPECIFIED');
      static const Status STATUS_OK = Status._(1, 'STATUS_OK');
    }
    class Ping extends $pb.GeneratedMessage {
      static final $pb.BuilderInfo _i = $pb.BuilderInfo('Ping')
        ..aOS(1, _omitFieldNames ? '' : 'requestId')
        ..aI(2, _omitFieldNames ? '' : 'ttlMs');
    }
  `;

  it("passes when proto, Dart, and Jadekaninchen match (including string enum values)", () => {
    const proto = parseProtoSchema(sampleProto);
    const dart = parseDartProto([sampleDart]);
    assert.deepEqual(compareDartWithProto(proto, dart), []);

    const protoTs = [
      'const p = "backend/mondchat-common/src/main/proto/ws.proto";',
      'const c = "mondchat.ws.ClientFrame";',
      'const s = "mondchat.ws.ServerFrame";',
      'export const map = (raw) => ({ id: raw.requestId, ttl: raw.ttlMs, st: raw.s === "STATUS_OK" ? "STATUS_OK" : "STATUS_UNSPECIFIED" });',
    ].join("\n");
    assert.deepEqual(compareJadekaninchenWithProto(proto, protoTs, ""), []);
  });

  it("does not allow comments to satisfy Jadekaninchen proto path or field checks", () => {
    const proto = parseProtoSchema(sampleProto);
    const protoTs = [
      "// mondchat-common ws.proto mondchat.ws.ClientFrame mondchat.ws.ServerFrame",
      'const p = "backend/mondchat-common/src/main/proto/ws.proto";',
      'const c = "mondchat.ws.ClientFrame";',
      'const s = "mondchat.ws.ServerFrame";',
      "// raw.ttlMs STATUS_OK STATUS_UNSPECIFIED",
      "export const map = (raw) => ({ id: raw.requestId });",
    ].join("\n");
    const errors = compareJadekaninchenWithProto(proto, protoTs, "");
    assert.ok(errors.some((e) => e.includes("Ping.ttl_ms")));
    assert.ok(errors.some((e) => e.includes("Status.STATUS_OK")));
  });

  it("detects missing field, tag mismatch, extra Dart field, and enum drift", () => {
    const proto = parseProtoSchema(sampleProto);
    const driftedDart = parseDartProto([
      `
      class Status extends $pb.ProtobufEnum {
        static const Status STATUS_UNSPECIFIED = Status._(0, 'STATUS_UNSPECIFIED');
        static const Status STATUS_OK = Status._(2, 'STATUS_OK');
      }
      class Ping extends $pb.GeneratedMessage {
        static final $pb.BuilderInfo _i = $pb.BuilderInfo('Ping')
          ..aOS(9, 'requestId')
          ..aOS(3, 'staleField');
      }
    `,
    ]);
    const errors = compareDartWithProto(proto, driftedDart);
    assert.ok(errors.some((e) => e.includes("tag mismatch")));
    assert.ok(errors.some((e) => e.includes("missing field ttl_ms")));
    assert.ok(errors.some((e) => e.includes("stale extra field 'staleField'")));
    assert.ok(errors.some((e) => e.includes("value mismatch")));
  });

  it("rejects duplicate ws.proto copies", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proto-sync-"));
    try {
      const canonical = path.join(
        tmp,
        "backend/mondchat-common/src/main/proto/ws.proto",
      );
      const dup = path.join(tmp, "desktop/ws.proto");
      fs.mkdirSync(path.dirname(canonical), { recursive: true });
      fs.mkdirSync(path.dirname(dup), { recursive: true });
      fs.writeFileSync(canonical, 'syntax = "proto3";');
      fs.writeFileSync(dup, 'syntax = "proto3";');
      const res = runProtoSyncCheck(tmp);
      assert.equal(res.errors.length, 1);
      assert.match(res.errors[0], /Expected exactly one ws\.proto/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("check-ratchet", () => {
  it("ignores CJK and TODO inside Dart raw strings and Java text blocks", () => {
    const dartSrc = [
      "final s = r'dynamic // TODO 中文\\';",
      "// Real dart comment 中文",
    ].join("\n");
    const dart = scanCStyleTokens(dartSrc, {
      allowTripleQuote: true,
      allowRawDartString: true,
    });
    assert.equal(dart.commentLines.has(1), false);
    assert.equal(dart.commentLines.has(2), true);
    assert.equal(/\bdynamic\b/.test(dart.code), false);

    const javaSrc = [
      'String sql = """',
      "  // TODO not a comment 中文",
      '  """;',
      "// Real java comment",
    ].join("\n");
    const java = scanCStyleTokens(javaSrc, { allowTripleQuote: true });
    assert.equal(java.commentLines.has(2), false);
    assert.equal(java.commentLines.has(4), true);
  });

  it("counts CRLF and LF lines identically", () => {
    assert.equal(countLines(""), 0);
    assert.equal(countLines("a\nb\n"), 2);
    assert.equal(countLines("a\r\nb\r\n"), 2);
    assert.equal(countLines("a\nb"), 2);
    assert.equal(countLines("a\r\nb"), 2);
  });

  it("fails on regression and new god file, and reports lowerable baselines", () => {
    const baseline = {
      metrics: { "desktop.dynamic": 10, todosAndWorkarounds: 0 },
      godFiles: { maxLines: 800, allowlist: { "desktop/lib/big.dart": 900 } },
    };
    const current = {
      counts: { "desktop.dynamic": 8, todosAndWorkarounds: 1 },
      hits: {
        "desktop.dynamic": [],
        todosAndWorkarounds: ["desktop/lib/a.dart:12"],
      },
      largeFiles: {
        "desktop/lib/big.dart": 880,
        "desktop/lib/new_giant.dart": 850,
      },
    };
    const { failures, lowerable } = evaluateRatchet(baseline, current);
    assert.equal(failures.length, 2);
    assert.match(failures[0], /todosAndWorkarounds: 1 > baseline 0/);
    assert.match(failures[0], /desktop\/lib\/a\.dart:12/);
    assert.match(failures[1], /new_giant\.dart has 850 lines/);
    assert.equal(lowerable.length, 2);
    assert.match(lowerable[0], /improved 10 -> 8/);
    assert.match(lowerable[1], /shrank 900 -> 880/);
  });
});
