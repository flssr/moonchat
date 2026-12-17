import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  checkSourceBoundaries,
  isForbiddenRendererSpecifier,
} from "./check-boundaries.mjs";
import {
  compareDartWithProto,
  compareJadekaninchenWithProto,
  parseDartProto,
  parseProtoSchema,
  runProtoSyncCheck,
} from "./check-proto-sync.mjs";
import { evaluateRatchet, scanCStyleTokens } from "./check-ratchet.mjs";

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

  it("allows renderer test files to import node built-ins", () => {
    const testFile = "apps/jadekaninchen/apps/web/src/test/foo.test.ts";
    assert.deepEqual(
      checkSourceBoundaries('import fs from "node:fs";', testFile),
      [],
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

  it("passes when proto, Dart, and Jadekaninchen match", () => {
    const proto = parseProtoSchema(sampleProto);
    const dart = parseDartProto([sampleDart]);
    assert.deepEqual(compareDartWithProto(proto, dart), []);

    const protoTs =
      "mondchat-common ws.proto mondchat.ws.ClientFrame mondchat.ws.ServerFrame requestId ttlMs STATUS_UNSPECIFIED STATUS_OK";
    assert.deepEqual(compareJadekaninchenWithProto(proto, protoTs, ""), []);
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

  it("rejects missing field reference in Jadekaninchen", () => {
    const proto = parseProtoSchema(sampleProto);
    const protoTs =
      "mondchat-common ws.proto mondchat.ws.ClientFrame mondchat.ws.ServerFrame requestId STATUS_UNSPECIFIED STATUS_OK";
    const errors = compareJadekaninchenWithProto(proto, protoTs, "");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Ping\.ttl_ms/);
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
  it("ignores CJK inside strings and counts only CJK comment lines", () => {
    const src = [
      'const label = "这是界面文案，不是注释";',
      "// First CJK comment 注释",
      "/* Second CJK",
      "   注释行 */",
      'const fake = "// TODO: not a comment";',
    ].join("\n");
    const { commentLines } = scanCStyleTokens(src);
    assert.equal(commentLines.has(1), false);
    assert.equal(commentLines.has(2), true);
    assert.equal(commentLines.has(4), true);
    assert.equal(commentLines.has(5), false);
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
