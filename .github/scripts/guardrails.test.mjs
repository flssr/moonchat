import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkSourceBoundaries,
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
  METRIC_GUIDANCE,
  scanCStyleTokens,
  scanMetrics,
} from "./check-ratchet.mjs";
import { scanJsSource } from "./js-lexer.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPTS_DIR, "../..");
const RUST_SRC_DIR = "apps/jadekaninchen/apps/desktop/src";

function withTempRepo(files, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "guardrails-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return fn(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function rustLines(count) {
  return `${Array.from({ length: count }, () => "let _ = 0;").join("\n")}\n`;
}

function scanRustFixture(lines, rel = `${RUST_SRC_DIR}/logic/fixture.rs`) {
  return withTempRepo({ [rel]: `${lines.join("\n")}\n` }, (tmp) => ({
    current: scanMetrics(tmp, 800),
    rel,
  }));
}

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
  const srcFile = "apps/jadekaninchen/packages/core/src/example.ts";

  it("produces zero false positives on strings and cross-statement exports", () => {
    const clean = [
      `const s1 = 'const s = "try {} catch {}"';`,
      `const s2 = "call require('child_process')";`,
      `const s3 = "await import('electron')";`,
      `export const a = 1;`,
      `const msg = "copy from 'node:fs'";`,
      `export const b = 2`,
      `const re = /import fs from "fs"/;`,
    ].join("\n");
    assert.deepEqual(checkSourceBoundaries(clean, srcFile), []);
  });

  it("normalizes Windows backslashes in checkSourceBoundaries", () => {
    const winPath = "apps\\jadekaninchen\\apps\\daemon\\src\\cli.ts";
    const violations = checkSourceBoundaries(
      "try { work(); } catch {}",
      winPath,
    );
    assert.equal(violations.length, 1);
    assert.match(
      violations[0],
      /^apps\/jadekaninchen\/apps\/daemon\/src\/cli\.ts:1:/,
    );
  });

  it("flags ts-ignore, unjustified biome-ignore, and empty catch without flagging strings", () => {
    const clean = [
      'const msg = "mention @ts-ignore and biome-ignore in string";',
      "// biome-ignore lint/suspicious/noExplicitAny: third-party callback lacks types",
      "try { work(); } catch { /* intentional noop during shutdown */ }",
    ].join("\n");
    assert.deepEqual(checkSourceBoundaries(clean, srcFile), []);

    const bad = [
      "// @ts-ignore",
      "// biome-ignore lint/suspicious/noExplicitAny",
      "try { work(); } catch {}",
    ].join("\n");
    const violations = checkSourceBoundaries(bad, srcFile);
    assert.equal(violations.length, 3);
    assert.match(violations[0], /@ts-ignore/);
    assert.match(violations[1], /biome-ignore/);
    assert.match(violations[2], /empty catch/);
  });

  it("ignores trailing comment outside empty catch braces", () => {
    const bad = "try { work(); } catch {} // outside braces";
    assert.equal(checkSourceBoundaries(bad, srcFile).length, 1);
  });

  it("allows test files and excludes them from runBoundaryCheck count", () => {
    const testFile = "apps/jadekaninchen/apps/daemon/src/test/foo.test.ts";
    assert.deepEqual(
      checkSourceBoundaries("try { work(); } catch {}", testFile),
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
    withTempRepo(
      {
        "backend/mondchat-common/src/main/proto/ws.proto": 'syntax = "proto3";',
        "desktop/ws.proto": 'syntax = "proto3";',
      },
      (tmp) => {
        const res = runProtoSyncCheck(tmp);
        assert.equal(res.errors.length, 1);
        assert.match(res.errors[0], /Expected exactly one ws\.proto/);
      },
    );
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

  it("collects Rust god files, CJK comments, and TODOs under apps/desktop/src", () => {
    const bigRel = `${RUST_SRC_DIR}/views/big.rs`;
    const smallRel = `${RUST_SRC_DIR}/views/small.rs`;
    const commentsRel = `${RUST_SRC_DIR}/logic/sample.rs`;
    const commentsSrc = [
      "// 中文说明",
      "/* TODO: clean up",
      "   nested /* block */ marker */",
      'let url = "https://中文中文"; // keep CJK in a string out of comments',
      'let raw = r#"// TODO 中文 raw string"#;',
      'let life: &\'static str = "ok"; // plain english',
    ].join("\n");
    withTempRepo(
      {
        [bigRel]: rustLines(801),
        [smallRel]: rustLines(800),
        [commentsRel]: `${commentsSrc}\n`,
      },
      (tmp) => {
        const current = scanMetrics(tmp, 800);
        assert.equal(current.largeFiles[bigRel], 801);
        assert.equal(Object.hasOwn(current.largeFiles, smallRel), false);
        assert.equal(current.counts["cjkCommentLines.rs"], 1);
        assert.deepEqual(current.hits["cjkCommentLines.rs"], [
          `${commentsRel}:1`,
        ]);
        assert.equal(current.counts.todosAndWorkarounds, 1);
        assert.deepEqual(current.hits.todosAndWorkarounds, [
          `${commentsRel}:2`,
        ]);
      },
    );
  });

  it("ignores comment-like text in Rust raw and byte strings", () => {
    const { current, rel } = scanRustFixture([
      'const RAW: &str = r#"a " // 中文 TODO: raw string"#;',
      'const RAW_PLAIN: &str = r#"// 中文 TODO: raw string"#;',
      'const BYTES: &[u8] = br#"b " // 中文 TODO: byte string"#;',
      "// real 中文 comment",
      "// TODO: real todo",
    ]);
    assert.equal(current.counts["cjkCommentLines.rs"], 1);
    assert.deepEqual(current.hits["cjkCommentLines.rs"], [`${rel}:4`]);
    assert.equal(current.counts.todosAndWorkarounds, 1);
    assert.deepEqual(current.hits.todosAndWorkarounds, [`${rel}:5`]);
  });

  it("distinguishes Rust char literals from lifetimes without desyncing comments", () => {
    const { current, rel } = scanRustFixture([
      "let c = '中';",
      "let q = '\"'; // 中文 after char",
      "fn f<'a>() { // 中文 first",
      "}",
      'let s: &\'static str = "ok"; // 中文 second',
      "for<'z> { // 中文 third",
      "}",
      "'a: loop { // 中文 fourth",
      "    break;",
      "}",
    ]);
    assert.equal(current.counts["cjkCommentLines.rs"], 5);
    assert.deepEqual(current.hits["cjkCommentLines.rs"], [
      `${rel}:2`,
      `${rel}:3`,
      `${rel}:5`,
      `${rel}:6`,
      `${rel}:8`,
    ]);
    assert.equal(current.counts.todosAndWorkarounds, 0);
  });

  it("keeps counting after inner closes in nested Rust block comments", () => {
    const { current, rel } = scanRustFixture([
      "/* outer start",
      "   /* inner */ still inside 中文 TODO: after inner close",
      "*/",
      "/* /* 中文 */ still inside 中文 TODO */",
      "// 中文 real comment",
      "// TODO: real todo",
    ]);
    assert.equal(current.counts["cjkCommentLines.rs"], 3);
    assert.deepEqual(current.hits["cjkCommentLines.rs"], [
      `${rel}:2`,
      `${rel}:4`,
      `${rel}:5`,
    ]);
    assert.equal(current.counts.todosAndWorkarounds, 3);
    assert.deepEqual(current.hits.todosAndWorkarounds, [
      `${rel}:2`,
      `${rel}:4`,
      `${rel}:6`,
    ]);
  });

  it("enforces Rust god-file caps and reports vanished allowlist entries", () => {
    const rel = `${RUST_SRC_DIR}/views/at_cap.rs`;
    const deleted = `${RUST_SRC_DIR}/views/deleted.rs`;
    withTempRepo({ [rel]: rustLines(801) }, (tmp) => {
      const current = scanMetrics(tmp, 800);
      assert.equal(current.largeFiles[rel], 801);

      const over = evaluateRatchet(
        {
          metrics: {},
          godFiles: { maxLines: 800, allowlist: { [rel]: 800 } },
        },
        current,
      );
      assert.equal(over.failures.length, 1);
      assert.match(over.failures[0], /at_cap\.rs grew from 800 to 801 lines/);

      const atCap = evaluateRatchet(
        {
          metrics: {},
          godFiles: {
            maxLines: 800,
            allowlist: { [rel]: 801, [deleted]: 900 },
          },
        },
        current,
      );
      assert.deepEqual(atCap.failures, []);
      assert.equal(atCap.lowerable.length, 1);
      assert.match(
        atCap.lowerable[0],
        /deleted\.rs is now <= 800 lines \(or removed\)/,
      );
    });
  });

  it("keeps dead Electron/web ratchet entries purged", () => {
    const baseline = JSON.parse(
      fs.readFileSync(
        path.join(REPO_ROOT, ".github/guardrails/baseline.json"),
        "utf8",
      ),
    );
    assert.equal(
      Object.hasOwn(baseline.metrics, "jadekaninchen.useEffect"),
      false,
    );
    assert.equal(Object.hasOwn(baseline.metrics, "cjkCommentLines.rs"), true);
    assert.ok(
      !Object.keys(baseline.godFiles.allowlist).some((rel) =>
        rel.startsWith("apps/jadekaninchen/apps/web/"),
      ),
    );
    assert.equal(
      Object.hasOwn(METRIC_GUIDANCE, "jadekaninchen.useEffect"),
      false,
    );
    const script = fs.readFileSync(
      path.join(SCRIPTS_DIR, "check-ratchet.mjs"),
      "utf8",
    );
    assert.equal(script.includes("apps/jadekaninchen/apps/web"), false);
    assert.equal(script.includes("jadekaninchen.useEffect"), false);
  });
});
