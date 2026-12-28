import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
  checkNoProdLiterals,
  runNoProdLiteralsCheck,
} from "./check-no-prod-literals.mjs";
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
import {
  ALLOWED_EDGES,
  checkRustLayers,
  ROOT_UNITS,
  TEST_FILE_EXTRA,
  WORKSPACE_MANIFEST,
} from "./check-rust-layers.mjs";
import { scanJsSource } from "./js-lexer.mjs";
import {
  parseCargoLock,
  parsePnpmRuntimeDeps,
  VERIFIED_NPM_LICENSES,
} from "../../apps/jadekaninchen/apps/desktop/scripts/generate-third-party-notices.mjs";
import { writeUpdateManifest } from "../../apps/jadekaninchen/apps/desktop/scripts/write-update-manifest.mjs";
import { extractNumericVersion } from "../../apps/jadekaninchen/apps/desktop/scripts/build-installer.mjs";
import {
  bumpJadekaninchenVersion,
  bumpMondchatVersion,
  prepareRelease,
  validateReleaseArgs,
} from "./release.mjs";
import {
  computeStableBuildNumber,
  writeMondchatManifest,
} from "./write-mondchat-manifest.mjs";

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

// Builds a Cargo workspace temp repo for check-rust-layers fixtures. Each
// crate spec: { member, name?, libPath?, src: { relFromSourceRoot: string | lines[] } }.
function rustWorkspaceFiles(crates) {
  const members = crates.map((c) => `"${c.member}"`).join(", ");
  const files = {
    [WORKSPACE_MANIFEST]: `[workspace]\nresolver = "2"\nmembers = [${members}]\n`,
  };
  for (const crate of crates) {
    const name = crate.name ?? crate.member.split("/").pop();
    let manifest = `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
    if (crate.libPath) {
      manifest += `\n[lib]\nname = "${name.replaceAll("-", "_")}"\npath = "${crate.libPath}"\n`;
    }
    const wsDir = WORKSPACE_MANIFEST.slice(
      0,
      WORKSPACE_MANIFEST.lastIndexOf("/"),
    );
    files[`${wsDir}/${crate.member}/Cargo.toml`] = manifest;
    const sourceRoot = crate.libPath
      ? crate.libPath.slice(0, crate.libPath.lastIndexOf("/"))
      : "src";
    for (const [rel, content] of Object.entries(crate.src ?? {})) {
      const text = Array.isArray(content) ? `${content.join("\n")}\n` : content;
      files[`${wsDir}/${crate.member}/${sourceRoot}/${rel}`] = text;
    }
  }
  return files;
}

function checkLayerFixture(crates) {
  return withTempRepo(rustWorkspaceFiles(crates), (tmp) =>
    checkRustLayers(tmp),
  );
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

describe("check-no-prod-literals", () => {
  it("allows generic placeholders, public brand domains in docs/site, and container workdirs", () => {
    assert.deepEqual(
      checkNoProdLiterals(
        "MONDCHAT_API_BASE=https://api.example.com\nOSS_BUCKET=your-oss-bucket\n",
        ".env.example",
      ),
      [],
    );
    assert.deepEqual(
      checkNoProdLiterals(
        "WORKDIR /opt/mondchat\n",
        "backend/mondchat-biz/Dockerfile",
      ),
      [],
    );
    for (const rel of [
      "docs/truth/deployment.md",
      "site/index.html",
      "README.md",
      "skills/releasing-mondchat/SKILL.md",
    ]) {
      assert.deepEqual(
        checkNoProdLiterals(
          "https://mondchat.com https://api.mondchat.com noreply@mondchat.com\n",
          rel,
        ),
        [],
        rel,
      );
    }
  });

  it("flags every base forbidden literal outside public brand docs", () => {
    const cases = [
      ["moonchat-flssr", "infra/compose.example.yaml"],
      ["api.mondchat.com", "desktop/lib/main.dart"],
      ["@mondchat.com", ".env.example"],
      ["support@mondchat.com", "desktop/lib/main.dart"],
      ["oss-cn-beijing.aliyuncs.com", "infra/compose.example.yaml"],
    ];
    for (const [literal, rel] of cases) {
      const violations = checkNoProdLiterals(`value: ${literal}\n`, rel);
      assert.equal(violations.length, 1, literal);
      assert.match(
        violations[0],
        new RegExp(`^${rel.replaceAll("/", "\\/")}:1:`),
      );
      assert.match(violations[0], /forbidden production\/private literal/);
    }
    for (const literal of ["moonchat-flssr", "oss-cn-beijing.aliyuncs.com"]) {
      assert.equal(
        checkNoProdLiterals(`value: ${literal}\n`, "docs/truth/deployment.md")
          .length,
        1,
        literal,
      );
    }
  });

  it("flags private paths and vendor names in workflows, infra, docs, and site", () => {
    for (const literal of ["/opt/mondchat", "/opt/1panel", "1Panel"]) {
      for (const rel of [
        ".github/workflows/deploy.yml",
        "infra/prod.yaml",
        "docs/history/example.md",
        "site/index.html",
      ]) {
        const violations = checkNoProdLiterals(`x: ${literal}\n`, rel);
        assert.equal(violations.length, 1, `${rel} ${literal}`);
        assert.match(violations[0], /forbidden production\/private literal/);
      }
    }
  });

  it("flags high-confidence secrets and public IPs in docs and site without false positives", () => {
    const cases = [
      ["-----BEGIN RSA PRIVATE KEY-----", /PEM PRIVATE KEY/],
      [`ghp_${"A".repeat(36)}`, /GitHub personal access token/],
      [`github_pat_${"B".repeat(36)}`, /GitHub personal access token/],
      [`LTAI${"AbCdEf1234567890"}`, /Aliyun AccessKey ID/],
      ["host: 47.95.1.2", /public IPv4 address/],
    ];
    for (const rel of ["docs/history/example.md", "site/index.html"]) {
      for (const [line, pattern] of cases) {
        const violations = checkNoProdLiterals(`${line}\n`, rel);
        assert.ok(
          violations.some((v) => pattern.test(v)),
          `${rel}: ${line} -> ${violations.join("; ")}`,
        );
      }
    }
    for (const rel of ["docs/truth/deployment.md", "site/index.html"]) {
      assert.deepEqual(
        checkNoProdLiterals(
          [
            "http://127.0.0.1:8080",
            "http://192.168.1.50:17890",
            "198.51.100.10 203.0.113.20 0.0.0.0",
            "ModuleVersion = '7.0.0.0'",
            "const ak = `LTAI5tSecret`;",
          ].join("\n"),
          rel,
        ),
        [],
        rel,
      );
    }
  });

  it("scans site and installer setup while skipping binaries, lockfiles, and build artifacts", () => {
    for (const rel of [
      "site/index.html",
      "desktop/installer/setup.iss",
      "apps/jadekaninchen/apps/desktop/installer/setup.iss",
    ]) {
      const violations = checkNoProdLiterals("moonchat-flssr\n", rel);
      assert.equal(violations.length, 1, rel);
      assert.match(violations[0], /forbidden production\/private literal/);
    }
    for (const rel of [
      "site/assets/chat.webp",
      "desktop/installer/redist/msvcp140.dll",
      "desktop/build/generated.txt",
      "apps/jadekaninchen/node_modules/pkg/index.js",
      "apps/jadekaninchen/Cargo.lock",
      "THIRD-PARTY-NOTICES.txt",
      ".github/scripts/guardrails.test.mjs",
    ]) {
      assert.deepEqual(
        checkNoProdLiterals(
          "moonchat-flssr oss-cn-beijing.aliyuncs.com /opt/mondchat 1Panel -----BEGIN RSA PRIVATE KEY----- ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA LTAIAbCdEf1234567890 47.95.1.2",
          rel,
        ),
        [],
        rel,
      );
    }
  });

  it("exempts only BizConfigGuardTest and still scans other backend tests", () => {
    const content =
      "api.mondchat.com noreply@mondchat.com moonchat-flssr oss-cn-beijing.aliyuncs.com\n";
    assert.deepEqual(
      checkNoProdLiterals(
        content,
        "backend/mondchat-biz/src/test/java/im/mondchat/biz/BizConfigGuardTest.java",
      ),
      [],
    );
    const otherTest =
      "backend/mondchat-biz/src/test/java/im/mondchat/biz/OtherConfigTest.java";
    const violations = checkNoProdLiterals(content, otherTest);
    assert.equal(violations.length, 4);
    assert.match(
      violations[0],
      /^backend\/mondchat-biz\/src\/test\/java\/im\/mondchat\/biz\/OtherConfigTest\.java:1:/,
    );
  });

  it("walks every tracked text root in a temp repo", () => {
    withTempRepo(
      {
        "backend/app.java": 'String host = "api.mondchat.com";\n',
        "infra/compose.yaml": "x: /opt/1panel\n",
        ".env.example": "MONDCHAT_MAIL_FROM=noreply@mondchat.com\n",
        "site/index.html": "moonchat-flssr\n",
        "docs/history/example.md": "deploy: /opt/mondchat\n",
        "desktop/build/out.txt": "moonchat-flssr\n",
        ".github/workflows/ci.yml": "name: CI\n",
      },
      (tmp) => {
        const res = runNoProdLiteralsCheck(tmp);
        assert.equal(res.violations.length, 5);
        assert.match(res.violations[0], /^\.env\.example:1:/);
        assert.match(res.violations[1], /^backend\/app\.java:1:/);
        assert.match(res.violations[2], /^docs\/history\/example\.md:1:/);
        assert.match(res.violations[3], /^infra\/compose\.yaml:1:/);
        assert.match(res.violations[4], /^site\/index\.html:1:/);
      },
    );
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
      'const PLAIN: &str = r"// 中文 TODO: plain raw";',
      'const PLAIN_SLASH: &str = r"dir\\"; // 中文 TODO: plain raw tail',
      'const PLAIN_BYTES: &[u8] = br"// 中文 TODO: plain bytes";',
      'const PLAIN_BYTES_SLASH: &[u8] = br"dir\\"; // 中文 TODO: plain bytes tail',
    ]);
    assert.equal(current.counts["cjkCommentLines.rs"], 3);
    assert.deepEqual(current.hits["cjkCommentLines.rs"], [
      `${rel}:4`,
      `${rel}:7`,
      `${rel}:9`,
    ]);
    assert.equal(current.counts.todosAndWorkarounds, 3);
    assert.deepEqual(current.hits.todosAndWorkarounds, [
      `${rel}:5`,
      `${rel}:7`,
      `${rel}:9`,
    ]);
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

describe("check-rust-layers", () => {
  const SRC = "apps/jadekaninchen/apps/desktop/src";

  it("passes a minimal layered graph and reports the exact edge matrix", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "pub mod actions;\npub mod logic;\npub mod model;",
          "model.rs": "pub struct M;",
          "logic/mod.rs": "use crate::model::M;\npub fn f() -> M {\n    M\n}",
          "actions/mod.rs":
            "use crate::logic::f;\nuse crate::model::M;\npub fn g() -> M {\n    f()\n}",
        },
      },
    ]);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(
      res.crates.map((c) => [c.name, c.roots, c.files]),
      [["desktop", ["src"], 4]],
    );
    assert.deepEqual(res.matrix, {
      "actions->logic": 1,
      "actions->model": 1,
      "logic->model": 1,
    });
  });

  it("flags an upward logic -> state edge with rule and hint", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "state.rs": "pub struct S;",
          "logic/bad.rs": "use crate::state::S;",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/logic/bad.rs:1: forbidden dependency logic -> state (crate::state). Allowed targets for logic: model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("flags any dependency leaving the model leaf layer", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "model.rs": "use crate::logic::f;",
          "logic/mod.rs": "pub fn f() {}",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/model.rs:1: forbidden dependency model -> logic (crate::logic). Allowed targets for model: none (leaf layer). Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("names the whole cycle path", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "forms.rs": "use crate::state::S;",
          "state.rs": "use crate::forms::F;",
        },
      },
    ]);
    assert.equal(res.violations.length, 2);
    assert.match(
      res.violations[0],
      new RegExp(
        `^${SRC.replaceAll("/", "\\/")}\\/forms\\.rs:1: forbidden dependency forms -> state`,
      ),
    );
    assert.equal(
      res.violations[1],
      "rust-layers: dependency cycle forms -> state -> forms. Break it by moving the shared code into the lowest layer that needs it.",
    );
  });

  it("does not count edges inside strings, raw strings, or comments", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "logic/tricky.rs": [
            'const A: &str = "use crate::state::S;";',
            'const B: &str = r#"crate::views is not a dependency"#;',
            "// use crate::actions;",
            "/* crate::ui::button() */",
            'const C: &[u8] = b"crate::forms";',
            "pub fn f() {}",
          ],
        },
      },
    ]);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(res.matrix, {});
  });

  it("resolves super:: through inline modules and file position", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "state.rs": "pub struct S;",
          // Inline test module: super::helper stays inside the logic unit.
          "logic/mod.rs": [
            "pub fn helper() {}",
            "",
            "#[cfg(test)]",
            "mod tests {",
            "    use super::helper;",
            "",
            "    #[test]",
            "    fn t() {",
            "        helper();",
            "    }",
            "}",
          ],
          // Two supers from a child file reach the crate root.
          "logic/up.rs": "use super::super::state::S;",
          // One super from a directory mod.rs already is the crate root.
          "views/mod.rs": "use super::state::S;",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/logic/up.rs:1: forbidden dependency logic -> state (super::state). Allowed targets for logic: model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
    ]);
    assert.deepEqual(res.matrix, { "logic->state": 1, "views->state": 1 });
  });

  it("discovers a second crate with a moved source root", () => {
    const res = checkLayerFixture([
      { member: "apps/desktop", src: { "lib.rs": "" } },
      {
        member: "apps/extra",
        name: "extra-crate",
        libPath: "rust/lib.rs",
        src: {
          "lib.rs": "",
          "logic/bad.rs": "use crate::state::S;",
        },
      },
    ]);
    assert.deepEqual(
      res.crates.map((c) => [c.name, c.member, c.roots]),
      [
        ["desktop", "apps/jadekaninchen/apps/desktop", ["src"]],
        ["extra-crate", "apps/jadekaninchen/apps/extra", ["rust"]],
      ],
    );
    assert.deepEqual(res.violations, [
      `apps/jadekaninchen/apps/extra/rust/logic/bad.rs:1: forbidden dependency logic -> state (crate::state). Allowed targets for logic: model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("fails loudly instead of falling back on a missing manifest, member manifest, or source root", () => {
    withTempRepo({ "README.md": "no workspace here\n" }, (tmp) => {
      const res = checkRustLayers(tmp);
      assert.deepEqual(res.violations, []);
      assert.deepEqual(res.errors, [
        `Cargo workspace manifest not found: ${WORKSPACE_MANIFEST}; update WORKSPACE_MANIFEST in check-rust-layers.mjs.`,
      ]);
    });
    // A missing workspace manifest must NOT silently fall back to scanning a
    // tree that happens to exist at the legacy hard-coded path.
    const legacyFallback = withTempRepo(
      {
        "apps/jadekaninchen/apps/desktop/Cargo.toml":
          '[package]\nname = "jadekaninchen-desktop"\nversion = "0.1.0"\nedition = "2021"\n',
        "apps/jadekaninchen/apps/desktop/src/lib.rs": "pub mod logic;\n",
        "apps/jadekaninchen/apps/desktop/src/logic/bad.rs":
          "use crate::state::S;\n",
      },
      (tmp) => checkRustLayers(tmp),
    );
    assert.deepEqual(legacyFallback.errors, [
      `Cargo workspace manifest not found: ${WORKSPACE_MANIFEST}; update WORKSPACE_MANIFEST in check-rust-layers.mjs.`,
    ]);
    assert.deepEqual(legacyFallback.violations, []);
    const noManifest = withTempRepo(
      {
        [WORKSPACE_MANIFEST]: '[workspace]\nmembers = ["apps/ghost"]\n',
      },
      (tmp) => checkRustLayers(tmp),
    );
    assert.match(
      noManifest.errors[0],
      /Workspace member "apps\/jadekaninchen\/apps\/ghost" has no Cargo\.toml\./,
    );
    const noRoot = checkLayerFixture([
      {
        member: "apps/broken",
        libPath: "missing/lib.rs",
        src: {},
      },
    ]);
    assert.match(
      noRoot.errors[0],
      /Workspace member "apps\/jadekaninchen\/apps\/broken" has no discoverable Rust source root: none of \[missing\/lib\.rs\] exists\./,
    );
    // A declared-but-missing entry path must NOT silently default to src/
    // even when a src/ tree with violations exists.
    const silentDefault = withTempRepo(
      {
        [WORKSPACE_MANIFEST]: '[workspace]\nmembers = ["apps/broken"]\n',
        "apps/jadekaninchen/apps/broken/Cargo.toml":
          '[package]\nname = "broken"\nversion = "0.1.0"\n\n[lib]\npath = "missing/lib.rs"\n',
        "apps/jadekaninchen/apps/broken/src/lib.rs": "pub mod logic;\n",
        "apps/jadekaninchen/apps/broken/src/logic/bad.rs":
          "use crate::state::S;\n",
      },
      (tmp) => checkRustLayers(tmp),
    );
    assert.match(
      silentDefault.errors[0],
      /Workspace member "apps\/jadekaninchen\/apps\/broken" has no discoverable Rust source root: none of \[missing\/lib\.rs\] exists\./,
    );
    assert.deepEqual(silentDefault.violations, []);
  });

  it("flags unknown top-level modules whether referenced or just present", () => {
    const referenced = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "logic/x.rs": "use crate::widgets::W;",
        },
      },
    ]);
    assert.deepEqual(referenced.violations, [
      `${SRC}/logic/x.rs:1: unknown top-level module "widgets" referenced from "logic" (crate::widgets). Classify it in ALLOWED_EDGES or ROOT_UNITS of .github/scripts/check-rust-layers.mjs before depending on it.`,
    ]);
    const present = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "pub mod widgets;",
          "widgets/w.rs": "pub fn w() {}",
        },
      },
    ]);
    assert.deepEqual(present.violations, [
      `${SRC}/widgets/w.rs:1: top-level module "widgets" is not classified. Add it to ALLOWED_EDGES or ROOT_UNITS of .github/scripts/check-rust-layers.mjs with an explicit layer rank.`,
    ]);
  });

  it("lets dedicated test files reach demo and shell fixtures but not production files", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "views/mod.rs":
            '#[cfg(test)]\n#[path = "v1_tests.rs"]\nmod v1_tests;\n',
          "views/v1_tests.rs":
            "use crate::demo::apply_scene;\nuse crate::shell::resolve_home_dir;",
          "views/prod.rs": "use crate::demo::apply_scene;",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/views/prod.rs:1: forbidden dependency views -> demo (crate::demo). Allowed targets for views: actions, state, ui, theme, logic, forms, model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("denies test-file extras when a test-named file is not cfg(test)-mounted", () => {
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "views/mod.rs": "pub mod fake_tests;",
          "views/fake_tests.rs": "use crate::demo::apply_scene;",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/views/fake_tests.rs:1: forbidden dependency views -> demo (crate::demo). Allowed targets for views: actions, state, ui, theme, logic, forms, model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("attributes #[path]-mounted files to the declaring unit", () => {
    // The file lives under views/ but model.rs mounts it, so its real module
    // path is model::evil_mount and its edge must be judged as model -> state.
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "model.rs": '#[path = "views/evil_mount.rs"]\npub mod evil_mount;\n',
          "state.rs": "pub struct S;",
          "views/evil_mount.rs": "use crate::state::S;",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      `${SRC}/views/evil_mount.rs:1: forbidden dependency model -> state (crate::state). Allowed targets for model: none (leaf layer). Move shared code down a layer or route it through an allowed module.`,
    ]);
  });

  it("parses BOM + CRLF manifests for workspace members and moved lib paths", () => {
    const files = rustWorkspaceFiles([
      {
        member: "apps/extra",
        name: "extra-crate",
        libPath: "rust/lib.rs",
        src: {
          "lib.rs": "pub mod logic;",
          "logic/bad.rs": "use crate::state::S;",
          "main.rs": "fn main() {}",
        },
      },
    ]);
    // Second sections after [workspace] and [lib] are what expose the
    // dangling-\r parse failure; mirrors the real manifests' shape.
    files[WORKSPACE_MANIFEST] =
      `\uFEFF${files[WORKSPACE_MANIFEST]}\n[profile.dev.package."*"]\nopt-level = 2\n`;
    const extraManifest = "apps/jadekaninchen/apps/extra/Cargo.toml";
    files[extraManifest] =
      `${files[extraManifest]}\n[[bin]]\nname = "extra"\npath = "rust/main.rs"\n`;
    for (const rel of Object.keys(files)) {
      if (rel.endsWith("Cargo.toml")) {
        files[rel] = files[rel].replaceAll("\n", "\r\n");
      }
    }
    withTempRepo(files, (tmp) => {
      const res = checkRustLayers(tmp);
      assert.deepEqual(res.errors, []);
      assert.deepEqual(
        res.crates.map((c) => [c.name, c.roots]),
        [["extra-crate", ["rust"]]],
      );
      assert.deepEqual(res.violations, [
        `apps/jadekaninchen/apps/extra/rust/logic/bad.rs:1: forbidden dependency logic -> state (crate::state). Allowed targets for logic: model, format, i18n. Move shared code down a layer or route it through an allowed module.`,
      ]);
    });
  });

  it("freezes the layer tables so they cannot silently grow", () => {
    assert.deepEqual(ALLOWED_EDGES, {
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
    });
    assert.deepEqual(ROOT_UNITS, ["app", "lib", "main"]);
    assert.deepEqual(TEST_FILE_EXTRA, ["demo", "shell"]);
  });

  it("passes on the real repository tree with the measured graph", () => {
    const res = checkRustLayers(REPO_ROOT);
    assert.deepEqual(res.errors, []);
    assert.deepEqual(res.violations, []);
    assert.deepEqual(
      res.crates.map((c) => c.name),
      ["jadekaninchen-desktop"],
    );
    assert.ok(res.fileCount >= 80);
    assert.ok(res.matrix["views->actions"] >= 14);
    assert.equal(res.matrix["main->app"], 1);
    assert.equal(
      Object.keys(res.matrix).some((k) => k.startsWith("model->")),
      false,
    );
    assert.equal(res.matrix["logic->state"], undefined);
    assert.equal(res.matrix["views->prefs"], undefined);
    assert.equal(res.matrix["views->demo"], 10);
  });

  it("fails on a cycle even when every edge is individually allowed", () => {
    // demo -> state is allowed for demo and state -> demo is allowed for the
    // cfg(test)-mounted fixture file, so only the table-independent cycle
    // scan (which runs over the full edge set) can catch this loop.
    const res = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "",
          "demo.rs":
            "use crate::state::S;\npub fn apply_scene(s: &mut S) {\n    let _ = s;\n}",
          "state.rs": "pub struct S;",
          "state/x.rs": '#[cfg(test)]\n#[path = "x_tests.rs"]\nmod x_tests;\n',
          "state/x_tests.rs": "use crate::demo::apply_scene;\n",
        },
      },
    ]);
    assert.deepEqual(res.violations, [
      "rust-layers: dependency cycle demo -> state -> demo. Break it by moving the shared code into the lowest layer that needs it.",
    ]);
  });

  it('enforces lib.rs and main.rs #[cfg(feature = "hot")] module parity', () => {
    const synced = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs":
            'pub mod model;\npub mod app;\n#[cfg(test)]\n#[path = "property_tests.rs"]\nmod property_tests;\n',
          "main.rs":
            '#[cfg(feature = "hot")]\nmod app;\n#[cfg(feature = "hot")]\nmod model;\nfn main() {}\n',
          "model.rs": "pub struct M;",
          "app.rs": "pub fn run() {}",
          "property_tests.rs": "",
        },
      },
    ]);
    assert.deepEqual(synced.violations, []);

    const drifted = checkLayerFixture([
      {
        member: "apps/desktop",
        src: {
          "lib.rs": "pub mod model;\npub mod app;\npub mod views;\n",
          "main.rs":
            '#[cfg(feature = "hot")]\nmod app;\n#[cfg(feature = "hot")]\nmod legacy;\nfn main() {}\n',
          "model.rs": "pub struct M;",
          "app.rs": "pub fn run() {}",
          "views.rs": "pub fn view() {}",
        },
      },
    ]);
    assert.deepEqual(drifted.violations, [
      `${SRC}/main.rs:1: missing \`#[cfg(feature = "hot")] mod model;\` to mirror \`pub mod model;\` in ${SRC}/lib.rs. Keep main.rs hot modules synced with lib.rs so dx --hot-patch patches every module.`,
      `${SRC}/main.rs:1: missing \`#[cfg(feature = "hot")] mod views;\` to mirror \`pub mod views;\` in ${SRC}/lib.rs. Keep main.rs hot modules synced with lib.rs so dx --hot-patch patches every module.`,
      `${SRC}/main.rs:1: stale \`#[cfg(feature = "hot")] mod legacy;\` has no matching top-level \`pub mod legacy;\` in ${SRC}/lib.rs. Remove the unused hot mirror declaration.`,
    ]);
  });
});

describe("release notices and update manifest", () => {
  it("extracts only production runtime npm deps from pnpm-lock.yaml", () => {
    const lock = fs.readFileSync(
      path.join(REPO_ROOT, "apps/jadekaninchen/pnpm-lock.yaml"),
      "utf8",
    );
    const deps = parsePnpmRuntimeDeps(lock);
    const names = deps.map((d) => d.name);
    assert.equal(deps.length, 12);
    assert.ok(names.includes("protobufjs"));
    assert.ok(names.includes("ws"));
    assert.ok(names.includes("long"));
    assert.ok(!names.some((n) => n.startsWith("@jadekaninchen/")));
    assert.ok(!names.some((n) => n.startsWith("@types/")));
    assert.ok(!names.includes("typescript"));
    assert.ok(!names.includes("fast-check"));
    assert.ok(!names.includes("@biomejs/biome"));
  });

  it("parses Cargo.lock external and local packages consistently", () => {
    const lock = fs.readFileSync(
      path.join(REPO_ROOT, "apps/jadekaninchen/Cargo.lock"),
      "utf8",
    );
    const parsed = parseCargoLock(lock);
    assert.equal(parsed.total, parsed.external.length + parsed.local.length);
    assert.ok(parsed.external.length > 100);
    assert.equal(parsed.local.length, 1);
    assert.equal(parsed.local[0].name, "jadekaninchen-desktop");
  });

  it("writes a valid semver-only latest.json manifest and sha256 sidecar", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-manifest-"));
    try {
      const zipPath = path.join(dir, "Jadekaninchen-win.zip");
      fs.writeFileSync(zipPath, "fake-zip-payload");
      const { manifest, manifestPath, shaPath } = writeUpdateManifest({
        releaseDir: dir,
        version: "0.2.0",
      });
      assert.equal(manifest.version, "0.2.0");
      assert.equal("build" in manifest, false);
      assert.equal(manifest.size, Buffer.byteLength("fake-zip-payload"));
      assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
      assert.equal(
        manifest.url,
        "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/Jadekaninchen-win.zip",
      );
      assert.equal(
        JSON.parse(fs.readFileSync(manifestPath, "utf8")).version,
        "0.2.0",
      );
      assert.equal(
        fs.readFileSync(shaPath, "utf8").trim(),
        `${manifest.sha256}  Jadekaninchen-win.zip`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails loudly when generating a manifest for a missing or empty zip", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-manifest-empty-"));
    try {
      assert.throws(() => writeUpdateManifest({ releaseDir: dir }), /missing/);
      fs.writeFileSync(path.join(dir, "Jadekaninchen-win.zip"), "");
      assert.throws(() => writeUpdateManifest({ releaseDir: dir }), /empty/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const noticesScript = path.join(
    REPO_ROOT,
    "apps/jadekaninchen/apps/desktop/scripts/generate-third-party-notices.mjs",
  );
  const noticesPath = path.join(REPO_ROOT, "THIRD-PARTY-NOTICES.txt");

  function withNoticesSandbox(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-notices-check-"));
    try {
      const base = fs.readFileSync(noticesPath, "utf8");
      const lock = fs.readFileSync(
        path.join(REPO_ROOT, "apps/jadekaninchen/pnpm-lock.yaml"),
        "utf8",
      );
      const npmDeps = parsePnpmRuntimeDeps(lock);
      const stagedDir = path.join(dir, "staged");
      for (const dep of npmDeps) {
        const pkgJsonPath = path.join(
          stagedDir,
          "daemon",
          "node_modules",
          ...dep.name.split("/"),
          "package.json",
        );
        fs.mkdirSync(path.dirname(pkgJsonPath), { recursive: true });
        fs.writeFileSync(
          pkgJsonPath,
          JSON.stringify({
            name: dep.name,
            version: dep.version,
            license: VERIFIED_NPM_LICENSES[dep.id],
          }),
        );
      }
      const cargoHome = path.join(dir, "cargo-home");
      const regDir = path.join(cargoHome, "registry", "src", "index.crates.io");
      const serdeDir = path.join(regDir, "serde-1.0.230");
      fs.mkdirSync(serdeDir, { recursive: true });
      fs.writeFileSync(
        path.join(serdeDir, "Cargo.toml"),
        '[package]\nname = "serde"\nversion = "1.0.230"\nlicense = "MIT OR Apache-2.0"\n',
      );
      return fn({ dir, base, stagedDir, cargoHome });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  function runNoticesCheck(args, cargoHome) {
    try {
      execFileSync(process.execPath, [noticesScript, "--check", ...args], {
        env: { ...process.env, CARGO_HOME: cargoHome },
        encoding: "utf8",
        stdio: "pipe",
      });
      return { exitCode: 0, output: "" };
    } catch (error) {
      return {
        exitCode: error.status ?? 1,
        output: `${error.stdout ?? ""}${error.stderr ?? ""}`,
      };
    }
  }

  it("rejects tampered npm license strings in repo-only --check mode", () => {
    withNoticesSandbox(({ dir, base, cargoHome }) => {
      const tamperedPath = path.join(dir, "THIRD-PARTY-NOTICES.txt");
      fs.writeFileSync(
        tamperedPath,
        base.replace("- ws@8.23.2 | MIT", "- ws@8.23.2 | GPL-3.0-only"),
      );
      const res = runNoticesCheck(["--out", tamperedPath], cargoHome);
      assert.equal(res.exitCode, 1);
      assert.match(res.output, /npm license mismatch for ws@8\.23\.2/);
    });
  });

  it("rejects tampered Rust crate license strings against local cargo cache", () => {
    withNoticesSandbox(({ dir, base, cargoHome }) => {
      const tamperedPath = path.join(dir, "THIRD-PARTY-NOTICES.txt");
      fs.writeFileSync(
        tamperedPath,
        base.replace(
          "- serde 1.0.230 | MIT OR Apache-2.0 | crates.io",
          "- serde 1.0.230 | GPL-3.0-only | crates.io",
        ),
      );
      const res = runNoticesCheck(["--out", tamperedPath], cargoHome);
      assert.equal(res.exitCode, 1);
      assert.match(res.output, /Rust license mismatch for serde 1\.0\.230/);
    });
  });

  it("verifies repo-root notices against stagedDir even when --packaged is supplied", () => {
    withNoticesSandbox(({ dir, base, stagedDir, cargoHome }) => {
      const repoTampered = path.join(dir, "repo-notices.txt");
      const packagedGood = path.join(dir, "packaged-notices.txt");
      fs.writeFileSync(
        repoTampered,
        base.replace("- ws@8.23.2 | MIT", "- ws@8.23.2 | GPL-3.0-only"),
      );
      fs.writeFileSync(packagedGood, base);
      const res = runNoticesCheck(
        [
          "--out",
          repoTampered,
          "--staged-dir",
          stagedDir,
          "--packaged",
          packagedGood,
        ],
        cargoHome,
      );
      assert.equal(res.exitCode, 1);
      assert.match(res.output, /license mismatch for ws@8\.23\.2/);
    });
  });

  it("reports UNVERIFIED npm licenses clearly instead of missing entries", () => {
    withNoticesSandbox(({ dir, base, cargoHome }) => {
      const tamperedPath = path.join(dir, "THIRD-PARTY-NOTICES.txt");
      fs.writeFileSync(
        tamperedPath,
        base.replace("- ws@8.23.2 | MIT", "- ws@8.23.2 | UNVERIFIED"),
      );
      const res = runNoticesCheck(["--out", tamperedPath], cargoHome);
      assert.equal(res.exitCode, 1);
      assert.match(res.output, /has unverified npm licenses: ws@8\.23\.2/);
    });
  });

  it("rejects duplicate license entries instead of letting the last one win", () => {
    withNoticesSandbox(({ dir, base, cargoHome }) => {
      const tamperedPath = path.join(dir, "THIRD-PARTY-NOTICES.txt");
      fs.writeFileSync(
        tamperedPath,
        base.replace(
          "- ws@8.23.2 | MIT",
          "- ws@8.23.2 | GPL-3.0-only\n- ws@8.23.2 | MIT",
        ),
      );
      const res = runNoticesCheck(["--out", tamperedPath], cargoHome);
      assert.equal(res.exitCode, 1);
      assert.match(res.output, /duplicate entry for ws@8\.23\.2/);
    });
  });

  it("writes Jadekaninchen manifest with installer metadata and sha256 sidecar", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-manifest-inst-"));
    try {
      fs.writeFileSync(
        path.join(dir, "Jadekaninchen-0.2.0-win-x64.zip"),
        "zip-body",
      );
      fs.writeFileSync(
        path.join(dir, "Jadekaninchen-Setup-0.2.0.exe"),
        "exe-body",
      );
      const { manifest, installerShaPath } = writeUpdateManifest({
        releaseDir: dir,
        assetName: "Jadekaninchen-0.2.0-win-x64.zip",
        installerName: "Jadekaninchen-Setup-0.2.0.exe",
        releaseTag: "jadekaninchen-v0.2.0",
        channel: "stable",
        version: "0.2.0",
      });
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.product, "jadekaninchen");
      assert.equal(manifest.channel, "stable");
      assert.equal("build" in manifest, false);
      assert.equal(
        manifest.installerUrl,
        "https://github.com/flssr/moonchat/releases/download/jadekaninchen-v0.2.0/Jadekaninchen-Setup-0.2.0.exe",
      );
      assert.match(manifest.installerSha256, /^[0-9a-f]{64}$/);
      assert.equal(manifest.installerSize, Buffer.byteLength("exe-body"));
      assert.equal(
        fs.readFileSync(installerShaPath, "utf8").trim(),
        `${manifest.installerSha256}  Jadekaninchen-Setup-0.2.0.exe`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("release pipeline scripts", () => {
  it("computes deterministic monotonic build numbers for MondChat semver", () => {
    assert.equal(computeStableBuildNumber("1.2.5"), 1_002_005);
    assert.equal(computeStableBuildNumber("1.3.0"), 1_003_000);
    assert.ok(
      computeStableBuildNumber("1.3.0") > computeStableBuildNumber("1.2.5"),
    );
    assert.throws(() => computeStableBuildNumber("invalid"), /Invalid semver/);
    assert.throws(() => computeStableBuildNumber("1.1000.0"), /< 1000/);
  });

  it("writes MondChat schema v1 latest.json with portable and installer checksums", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-manifest-"));
    try {
      fs.writeFileSync(path.join(dir, "MondChat-1.3.0-win-x64.zip"), "mc-zip");
      fs.writeFileSync(path.join(dir, "MondChat-Setup-1.3.0.exe"), "mc-exe");
      const { manifest, manifestPath, shaPath, installerShaPath } =
        writeMondchatManifest({
          releaseDir: dir,
          assetName: "MondChat-1.3.0-win-x64.zip",
          installerName: "MondChat-Setup-1.3.0.exe",
          releaseTag: "mondchat-v1.3.0",
          channel: "stable",
          version: "1.3.0",
        });
      assert.equal(manifest.schemaVersion, 1);
      assert.equal(manifest.product, "mondchat");
      assert.equal(manifest.channel, "stable");
      assert.equal(manifest.build, 1_003_000);
      assert.equal(
        manifest.url,
        "https://github.com/flssr/moonchat/releases/download/mondchat-v1.3.0/MondChat-1.3.0-win-x64.zip",
      );
      assert.equal(
        manifest.installerUrl,
        "https://github.com/flssr/moonchat/releases/download/mondchat-v1.3.0/MondChat-Setup-1.3.0.exe",
      );
      assert.equal(
        JSON.parse(fs.readFileSync(manifestPath, "utf8")).build,
        1_003_000,
      );
      assert.equal(
        fs.readFileSync(shaPath, "utf8").trim(),
        `${manifest.sha256}  MondChat-1.3.0-win-x64.zip`,
      );
      assert.equal(
        fs.readFileSync(installerShaPath, "utf8").trim(),
        `${manifest.installerSha256}  MondChat-Setup-1.3.0.exe`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bumps MondChat and Jadekaninchen version files in lockstep", () => {
    assert.deepEqual(validateReleaseArgs("mondchat", "1.3.0"), {
      product: "mondchat",
      version: "1.3.0",
      tag: "mondchat-v1.3.0",
    });
    assert.throws(
      () => validateReleaseArgs("unknown", "1.0.0"),
      /Unsupported product/,
    );
    assert.throws(
      () => validateReleaseArgs("jadekaninchen", "0.2.0-beta.1"),
      /strict X\.Y\.Z/,
    );
    assert.equal(extractNumericVersion("0.2.0-canary.42"), "0.2.0");

    withTempRepo(
      {
        "desktop/pubspec.yaml": "name: mondchat\nversion: 1.2.5+13\n",
        "apps/jadekaninchen/package.json":
          '{"name":"root","version":"0.1.0"}\n',
        "apps/jadekaninchen/apps/daemon/package.json":
          '{"name":"daemon","version":"0.1.0"}\n',
        "apps/jadekaninchen/apps/desktop/package.json":
          '{"name":"desktop","version":"0.1.0"}\n',
        "apps/jadekaninchen/packages/core/package.json":
          '{"name":"core","version":"0.1.0"}\n',
        "apps/jadekaninchen/packages/companion/package.json":
          '{"name":"companion","version":"0.1.0"}\n',
        "apps/jadekaninchen/packages/runtime-acp/package.json":
          '{"name":"acp","version":"0.1.0"}\n',
        "apps/jadekaninchen/apps/desktop/Cargo.toml":
          '[package]\nname = "jadekaninchen-desktop"\nversion = "0.1.0"\n',
        "apps/jadekaninchen/Cargo.lock":
          '[[package]]\nname = "serde"\nversion = "1.0.0"\n\n[[package]]\nname = "jadekaninchen-desktop"\nversion = "0.1.0"\n',
      },
      (tmp) => {
        const mc = bumpMondchatVersion(tmp, "1.3.0");
        assert.equal(mc.buildCode, 1_003_000);
        assert.match(
          fs.readFileSync(path.join(tmp, "desktop/pubspec.yaml"), "utf8"),
          /^version: 1\.3\.0\+1003000$/m,
        );

        const jk = bumpJadekaninchenVersion(tmp, "0.2.0");
        assert.equal(jk.changedFiles.length, 8);
        assert.equal(
          JSON.parse(
            fs.readFileSync(
              path.join(tmp, "apps/jadekaninchen/package.json"),
              "utf8",
            ),
          ).version,
          "0.2.0",
        );
        assert.match(
          fs.readFileSync(
            path.join(tmp, "apps/jadekaninchen/apps/desktop/Cargo.toml"),
            "utf8",
          ),
          /^version = "0\.2\.0"$/m,
        );
        const lock = fs.readFileSync(
          path.join(tmp, "apps/jadekaninchen/Cargo.lock"),
          "utf8",
        );
        assert.match(lock, /name = "serde"\nversion = "1\.0\.0"/);
        assert.match(
          lock,
          /name = "jadekaninchen-desktop"\nversion = "0\.2\.0"/,
        );
      },
    );
  });

  it("decouples --allow-dirty from branch checks and rejects remote tag conflicts", () => {
    const git = (cwd, args) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    const remote = fs.mkdtempSync(path.join(os.tmpdir(), "guardrails-remote-"));
    try {
      withTempRepo(
        {
          "desktop/pubspec.yaml": "name: mondchat\nversion: 1.2.5+13\n",
        },
        (tmp) => {
          git(tmp, ["init", "-b", "main"]);
          git(tmp, ["config", "user.email", "test@example.com"]);
          git(tmp, ["config", "user.name", "Test"]);
          git(tmp, ["add", "."]);
          git(tmp, ["commit", "-m", "initial"]);
          git(remote, ["init", "--bare"]);
          git(tmp, ["remote", "add", "origin", remote]);
          git(tmp, ["push", "-u", "origin", "main"]);

          git(tmp, ["checkout", "-b", "feature"]);
          assert.throws(
            () =>
              prepareRelease({
                repoRoot: tmp,
                product: "mondchat",
                version: "1.3.0",
                allowDirty: true,
                dryRun: true,
              }),
            /Pass --allow-branch/,
          );
          const allowed = prepareRelease({
            repoRoot: tmp,
            product: "mondchat",
            version: "1.3.0",
            allowDirty: true,
            allowBranch: true,
            dryRun: true,
          });
          assert.equal(allowed.tag, "mondchat-v1.3.0");

          git(tmp, ["checkout", "main"]);
          git(tmp, ["tag", "-a", "mondchat-v1.3.0", "-m", "test"]);
          git(tmp, ["push", "origin", "refs/tags/mondchat-v1.3.0"]);
          git(tmp, ["tag", "-d", "mondchat-v1.3.0"]);
          assert.throws(
            () =>
              prepareRelease({
                repoRoot: tmp,
                product: "mondchat",
                version: "1.3.0",
                dryRun: true,
              }),
            /already exists on origin/,
          );
        },
      );
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });
});
