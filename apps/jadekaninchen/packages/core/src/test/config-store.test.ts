import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ConfigStore, DEFAULT_PRESETS } from "../storage/config-store.js";

describe("ConfigStore harness profile model validation", () => {
  it("trims and persists an optional harness model id and effort", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-store-"));
    try {
      const store = new ConfigStore(home);
      const saved = store.upsertPreset({
        id: "opencode-custom",
        name: "OpenCode Custom",
        brand: "opencode",
        command: "opencode",
        args: ["acp"],
        model: "  magpie/qwen-token-plan/deepseek-v4.1-flash-1214  ",
        effort: "  high  ",
      });
      assert.equal(saved.brand, "opencode");
      assert.equal(saved.builtin, false);
      assert.equal(
        saved.model,
        "magpie/qwen-token-plan/deepseek-v4.1-flash-1214",
      );
      assert.equal(saved.effort, "high");
      const reloaded = new ConfigStore(home).getPreset("opencode-custom");
      assert.equal(
        reloaded?.model,
        "magpie/qwen-token-plan/deepseek-v4.1-flash-1214",
      );
      assert.equal(reloaded?.effort, "high");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects blank or whitespace-containing harness model ids", () => {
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
              brand: "opencode",
              command: "opencode",
              args: ["acp"],
              model,
            }),
          /Harness profile model/,
        );
      }
      assert.equal(store.getPreset("acp-bad-model"), undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ConfigStore built-in harness profiles", () => {
  it("ships opencode, dsh, codex (native app-server), claude, and antigravity defaults", () => {
    const byId = new Map(DEFAULT_PRESETS.map((preset) => [preset.id, preset]));
    assert.deepEqual(
      [...byId.keys()],
      ["opencode", "dsh", "codex", "claude", "antigravity"],
    );
    assert.equal(byId.get("opencode")?.brand, "opencode");
    assert.equal(byId.get("opencode")?.builtin, true);
    assert.equal(byId.get("opencode")?.command, "opencode");
    assert.deepEqual(byId.get("opencode")?.args, ["acp"]);
    assert.equal(byId.get("dsh")?.brand, "dsh");
    assert.equal(byId.get("dsh")?.command, "dsh");
    assert.deepEqual(byId.get("dsh")?.args, ["--profile", "acp"]);
    assert.equal(byId.get("codex")?.brand, "codex");
    assert.equal(byId.get("codex")?.command, "codex");
    assert.deepEqual(byId.get("codex")?.args, ["app-server"]);
    assert.equal(byId.get("antigravity")?.brand, "antigravity");
    assert.equal(byId.get("antigravity")?.command, "agy");
    assert.deepEqual(byId.get("antigravity")?.args, ["acp"]);
  });

  it("idempotently aligns missing built-in profiles without overwriting user edits and protects built-ins from deletion", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-align-"));
    try {
      // Simulate an existing presets.json that has only customized opencode + one custom profile.
      fs.writeFileSync(
        path.join(home, "presets.json"),
        JSON.stringify([
          {
            id: "opencode",
            brand: "opencode",
            builtin: true,
            name: "My OpenCode",
            command: "opencode",
            args: ["acp"],
            model: "openai/gpt-5",
          },
          {
            id: "my-custom",
            brand: "custom",
            builtin: false,
            name: "My Custom",
            command: "my-agent",
            args: ["--acp"],
          },
        ]),
      );

      const store = new ConfigStore(home);
      const ids = store.listPresets().map((p) => p.id);
      assert.ok(ids.includes("opencode"));
      assert.ok(ids.includes("dsh"));
      assert.ok(ids.includes("codex"));
      assert.ok(ids.includes("antigravity"));
      assert.ok(ids.includes("my-custom"));

      // User customization on opencode must be preserved.
      assert.equal(store.getPreset("opencode")?.name, "My OpenCode");
      assert.equal(store.getPreset("opencode")?.model, "openai/gpt-5");

      // Built-in cannot be deleted, but can be reset to factory default.
      assert.throws(() => store.deletePreset("opencode"), /cannot be deleted/);
      const reset = store.resetPreset("opencode");
      assert.equal(reset.name, "OpenCode");
      assert.equal(reset.model, undefined);

      // Custom profile can be deleted cleanly.
      assert.equal(store.deletePreset("my-custom"), true);
      assert.equal(store.getPreset("my-custom"), undefined);
      assert.throws(() => store.resetPreset("my-custom"), /Only built-in/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ConfigStore default API base", () => {
  it("persists the same default that getGlobalConfig reports", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-api-base-"));
    try {
      const expected =
        process.env.MONDCHAT_DEFAULT_API_BASE?.trim() ||
        "http://127.0.0.1:8080";
      const store = new ConfigStore(home);
      assert.equal(store.getGlobalConfig().defaultApiBase, expected);
      const written = JSON.parse(
        fs.readFileSync(path.join(home, "config.json"), "utf8"),
      ) as { defaultApiBase: string };
      assert.equal(written.defaultApiBase, expected);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("ConfigStore defaultPresetId fallback", () => {
  it("falls back to opencode when config.json omits defaultPresetId", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-config-legacy-"));
    try {
      fs.writeFileSync(
        path.join(home, "config.json"),
        JSON.stringify({
          controlHost: "127.0.0.1",
          controlPort: 17890,
          defaultApiBase: "https://api.example.com",
        }),
      );
      const store = new ConfigStore(home);
      assert.equal(store.getGlobalConfig().defaultPresetId, "opencode");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
