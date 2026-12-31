import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { JadekaninchenDaemon } from "../daemon.js";

describe("Control API ACP preset model persistence and validation", () => {
  it("persists a trimmed ACP model id and clears it when omitted or blank", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-preset-model-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const address = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": address.token,
    };

    try {
      const savedRes = await fetch(`${address.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "acp-model-api",
          name: "ACP Model API",
          brand: "opencode",
          command: "opencode",
          args: ["acp"],
          model: "  mock/allowed  ",
        }),
      });
      assert.equal(savedRes.status, 200);
      const saved = (await savedRes.json()) as { preset: { model?: string } };
      assert.equal(saved.preset.model, "mock/allowed");

      const listedRes = await fetch(`${address.url}/api/presets`, {
        headers: { "x-jk-token": address.token },
      });
      const listed = (await listedRes.json()) as {
        presets: Array<{ id: string; model?: string }>;
      };
      assert.equal(
        listed.presets.find((preset) => preset.id === "acp-model-api")?.model,
        "mock/allowed",
      );

      const clearedRes = await fetch(`${address.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "acp-model-api",
          name: "ACP Model API",
          brand: "opencode",
          command: "opencode",
          args: ["acp"],
          model: "   ",
        }),
      });
      assert.equal(clearedRes.status, 200);
      const cleared = (await clearedRes.json()) as {
        preset: { model?: string };
      };
      assert.equal(cleared.preset.model, undefined);
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("rejects non-string or whitespace-containing ACP model ids with 400", async () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-preset-model-bad-"),
    );
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const address = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": address.token,
    };

    try {
      const badWhitespace = await fetch(`${address.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "acp-model-bad",
          name: "ACP Bad Model",
          brand: "opencode",
          command: "opencode",
          args: ["acp"],
          model: "bad model",
        }),
      });
      assert.equal(badWhitespace.status, 400);
      const badWhitespaceBody = (await badWhitespace.json()) as {
        error?: string;
      };
      assert.match(
        badWhitespaceBody.error ?? "",
        /Harness profile model must not contain whitespace/,
      );

      const badType = await fetch(`${address.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "acp-model-bad",
          name: "ACP Bad Model",
          brand: "opencode",
          command: "opencode",
          args: ["acp"],
          model: 123,
        }),
      });
      assert.equal(badType.status, 400);
      const badTypeBody = (await badType.json()) as { error?: string };
      assert.match(
        badTypeBody.error ?? "",
        /Harness profile model must be a string/,
      );
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});

describe("Control API defaultPresetId persistence and fallback", () => {
  it("persists defaultPresetId, ignores blank updates, and uses it as fallback when creating accounts", async () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-default-preset-"),
    );
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const address = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": address.token,
    };

    try {
      const updateRes = await fetch(`${address.url}/api/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ defaultPresetId: "  antigravity  " }),
      });
      assert.equal(updateRes.status, 200);
      const updated = (await updateRes.json()) as {
        config: { defaultPresetId: string };
      };
      assert.equal(updated.config.defaultPresetId, "antigravity");

      const blankRes = await fetch(`${address.url}/api/config`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ defaultPresetId: "   " }),
      });
      assert.equal(blankRes.status, 200);
      const afterBlank = (await blankRes.json()) as {
        config: { defaultPresetId: string };
      };
      assert.equal(afterBlank.config.defaultPresetId, "antigravity");

      const persisted = JSON.parse(
        fs.readFileSync(path.join(tmpHome, "config.json"), "utf8"),
      ) as { defaultPresetId?: string };
      assert.equal(persisted.defaultPresetId, "antigravity");

      for (const body of [
        {
          id: "acc-omitted",
          label: "Omitted Preset",
          accountKey: "mc_test_omitted",
          autoStart: false,
        },
        {
          id: "acc-blank",
          label: "Blank Preset",
          presetId: "   ",
          accountKey: "mc_test_blank",
          autoStart: false,
        },
      ]) {
        const res = await fetch(`${address.url}/api/accounts`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 201);
        const created = (await res.json()) as {
          account: { presetId: string };
        };
        assert.equal(created.account.presetId, "antigravity");
      }
    } finally {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});
