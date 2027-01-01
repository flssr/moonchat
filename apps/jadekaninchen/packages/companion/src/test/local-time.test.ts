import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { getAccountPaths, writeJsonAtomic } from "@jadekaninchen/core";
import { isInQuietHours, ProactiveEngine } from "../index.js";

describe("Quiet hours in the computer's time", () => {
  const zone = process.env.TZ;
  before(() => {
    process.env.TZ = "Europe/Berlin";
  });
  after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("follow summer time", () => {
    const quiet = (at: string) => isInQuietHours("23:00-08:00", Date.parse(at));
    // Winter is UTC+1, summer UTC+2.
    assert.equal(quiet("2026-12-29T06:59:00Z"), true);
    assert.equal(quiet("2026-12-29T07:01:00Z"), false);
    assert.equal(quiet("2026-12-29T21:59:00Z"), false);
    assert.equal(quiet("2026-12-29T22:01:00Z"), true);
    assert.equal(quiet("2027-07-01T06:01:00Z"), false);
    assert.equal(quiet("2027-07-01T21:01:00Z"), true);
  });

  it("ignore the fixed offset that older versions saved, and save none", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-local-time-"));
    try {
      const file = getAccountPaths(homeDir, "acc1").proactiveStateFile;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJsonAtomic(file, {
        accountHourlyLog: [],
        conversations: {},
        config: { quietHours: "23:00-08:00", utcOffsetHours: 8 },
      });
      let now = Date.parse("2026-12-29T17:00:00Z"); // 18:00 here, 01:00 in Shanghai
      const engine = new ProactiveEngine({ homeDir, now: () => now });
      engine.recordUserActivity("acc1", "dm:alice");
      now += 3 * 3_600_000;
      assert.equal(engine.evaluateAccount("acc1", true).length, 1);
      now += 2.5 * 3_600_000; // 23:30
      assert.equal(engine.evaluateAccount("acc1", true).length, 0);

      const saved = engine.updateAccountConfig("acc1", { idleMinutes: 90 });
      assert.equal(saved.utcOffsetHours, 1);
      assert.equal(saved.quietHours, "23:00-08:00");
      const { config } = JSON.parse(fs.readFileSync(file, "utf8"));
      assert.equal("utcOffsetHours" in config, false);
      assert.equal(config.idleMinutes, 90);
    } finally {
      fs.rmSync(homeDir, { recursive: true, force: true });
    }
  });
});
