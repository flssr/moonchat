import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  HarnessProbeReport,
  HarnessProfileConfig,
  HarnessTestResult,
} from "@jadekaninchen/core";
import {
  buildHarnessFingerprint,
  HarnessVerificationStore,
} from "../harness-verification.js";

function profile(
  overrides: Partial<HarnessProfileConfig> = {},
): HarnessProfileConfig {
  return {
    id: "custom",
    brand: "custom",
    builtin: false,
    name: "Custom",
    command: "custom-cli",
    args: ["acp"],
    ...overrides,
  };
}

function report(
  availability: HarnessProbeReport["availability"],
): HarnessProbeReport {
  return {
    brand: "custom",
    profileId: "custom",
    availability,
    resolvedCommand: "custom-cli",
    commandSource: "override",
    version: "1.0.0",
    authStatus: "unknown",
    checkedAt: "2027-01-01T00:00:00.000Z",
  };
}

const passed: HarnessTestResult = {
  ok: true,
  latencyMs: 42,
  resolvedCommand: "custom-cli",
  version: "1.0.0",
  resolvedModel: "mock/model",
};

describe("HarnessVerificationStore", () => {
  it("hashes env values without storing them and changes on config drift", () => {
    const a = profile({ env: { SECRET: "one", OTHER: "x" } });
    const b = profile({ env: { OTHER: "x", SECRET: "one" } });
    const c = profile({ env: { SECRET: "two", OTHER: "x" } });
    assert.equal(buildHarnessFingerprint(a), buildHarnessFingerprint(b));
    assert.notEqual(buildHarnessFingerprint(a), buildHarnessFingerprint(c));
    assert.notEqual(
      buildHarnessFingerprint(a),
      buildHarnessFingerprint(profile({ model: "other" })),
    );
  });

  it("overlays passed and failed records by fingerprint and prevents stale overwrite", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-verify-store-"));
    try {
      const store = new HarnessVerificationStore(tmpHome);
      const p = profile({ env: { API_KEY: "plain-secret" } });
      assert.equal(
        store.apply("custom", p, report("unverified")).availability,
        "unverified",
      );

      store.record("custom", p, passed, "2027-01-02T00:00:00.000Z");
      const ready = store.apply("custom", p, report("unverified"));
      assert.equal(ready.availability, "ready");
      assert.equal(ready.verification?.status, "passed");
      assert.equal(ready.verification?.verifiedAt, "2027-01-02T00:00:00.000Z");

      // An older completion cannot overwrite a newer verification.
      store.record(
        "custom",
        p,
        { ...passed, ok: false, error: undefined },
        "2027-01-01T00:00:00.000Z",
      );
      assert.equal(
        store.apply("custom", p, report("unverified")).availability,
        "ready",
      );

      // Different profile fingerprint falls back to the static report.
      const changed = profile({
        model: "different",
        env: { API_KEY: "plain-secret" },
      });
      assert.equal(
        store.apply("custom", changed, report("unverified")).availability,
        "unverified",
      );

      // Failed record marks unverified/needs_auth profiles as failed but keeps terminal statics.
      const failing = profile({ id: "fail", command: "fail-cli" });
      const failure: HarnessTestResult = {
        ok: false,
        latencyMs: 5,
        resolvedCommand: "fail-cli",
        version: null,
        error: {
          category: "harness",
          code: "harness_auth_required",
          brand: "custom",
          title: "Auth failed",
          suggestion: "Log in",
          remediation: { summaryKey: "k", loginCommand: "login-cmd" },
          raw: "denied",
        },
      };
      store.record("fail", failing, failure, "2027-01-02T00:00:00.000Z");
      const failed = store.apply("fail", failing, report("needs_auth"));
      assert.equal(failed.availability, "failed");
      assert.equal(failed.verification?.error?.title, "Auth failed");
      assert.equal(failed.remediation?.loginCommand, "login-cmd");
      assert.equal(
        store.apply("fail", failing, report("not_installed")).availability,
        "not_installed",
      );

      const raw = fs.readFileSync(
        path.join(tmpHome, "harness-verifications.json"),
        "utf8",
      );
      assert.ok(!raw.includes("plain-secret"));

      store.delete("custom");
      assert.equal(
        store.apply("custom", p, report("unverified")).availability,
        "unverified",
      );
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("treats corrupt verification files as empty", () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-verify-corrupt-"),
    );
    try {
      const file = path.join(tmpHome, "harness-verifications.json");
      const store = new HarnessVerificationStore(tmpHome);
      const p = profile();
      fs.writeFileSync(file, "{not json", "utf8");
      assert.equal(
        store.apply("custom", p, report("unverified")).availability,
        "unverified",
      );
      for (const verification of [
        { status: "passed" },
        { status: "passed", checkedAt: "", latencyMs: 1 },
        { status: "passed", checkedAt: "2027-01-02T00:00:00.000Z" },
        {
          status: "passed",
          checkedAt: "2027-01-02T00:00:00.000Z",
          latencyMs: Number.NaN,
        },
        {
          status: "passed",
          checkedAt: "2027-01-02T00:00:00.000Z",
          latencyMs: 1,
          verifiedAt: 123,
        },
      ]) {
        fs.writeFileSync(
          file,
          JSON.stringify({
            custom: [{ fingerprint: buildHarnessFingerprint(p), verification }],
          }),
          "utf8",
        );
        assert.equal(
          store.apply("custom", p, report("unverified")).availability,
          "unverified",
        );
      }
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
