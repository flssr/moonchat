import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ConfigStore } from "../storage/config-store.js";

describe("ConfigStore ACP preset model validation", () => {
  it("trims and persists an optional ACP model id", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-store-"));
    try {
      const store = new ConfigStore(home);
      const saved = store.upsertPreset({
        id: "acp-with-model",
        name: "ACP With Model",
        type: "acp",
        command: "opencode",
        args: ["acp"],
        model: "  magpie/qwen-token-plan/deepseek-v4.1-flash-1214  ",
      });
      assert.equal(
        saved.type === "acp" ? saved.model : undefined,
        "magpie/qwen-token-plan/deepseek-v4.1-flash-1214",
      );
      const reloaded = new ConfigStore(home).getPreset("acp-with-model");
      assert.equal(
        reloaded?.type === "acp" ? reloaded.model : undefined,
        "magpie/qwen-token-plan/deepseek-v4.1-flash-1214",
      );
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects blank or whitespace-containing ACP model ids", () => {
    const home = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-config-store-invalid-"),
    );
    try {
      const store = new ConfigStore(home);
      for (const model of ["", "   ", "bad model", "line\nbreak"]) {
        assert.throws(
          () =>
            store.upsertPreset({
              id: "acp-bad-model",
              name: "Bad Model",
              type: "acp",
              command: "opencode",
              args: ["acp"],
              model,
            }),
          /ACP preset model/,
        );
      }
      assert.equal(store.getPreset("acp-bad-model"), undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ConfigStore defaultPresetId fallback", () => {
  it("falls back to opencode-acp when legacy config.json omits defaultPresetId", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-legacy-"));
    try {
      fs.writeFileSync(
        path.join(home, "config.json"),
        JSON.stringify({
          controlHost: "127.0.0.1",
          controlPort: 17890,
          defaultApiBase: "https://api.mondchat.com",
        }),
      );
      const store = new ConfigStore(home);
      assert.equal(store.getGlobalConfig().defaultPresetId, "opencode-acp");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
