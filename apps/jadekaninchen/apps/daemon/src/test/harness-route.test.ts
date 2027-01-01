import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ConversationRuntime,
  HarnessBrandMeta,
  HarnessModelDiscoveryResult,
  HarnessProbeReport,
  HarnessProfileConfig,
  HarnessTestResult,
} from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";
import { MockMondChatServer } from "./mock-mondchat.js";

const MOCK_ACP_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-acp-agent.js",
);

const MOCK_CODEX_SERVER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-codex-app-server.js",
);

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe("Daemon Harness Control API routes, hot reload, and security", () => {
  it("serves GET /api/harnesses, POST /probe, /:id/models (with draft), /:id/test (ACP & native Codex), and /:id/reset", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-route-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };

    try {
      // 1. GET /api/harnesses returns brands, 5 built-in profiles, and probes
      const listRes = await fetch(`${addr.url}/api/harnesses`, {
        headers: { "x-jk-token": addr.token },
      });
      assert.equal(listRes.status, 200);
      const listData = (await listRes.json()) as {
        brands: HarnessBrandMeta[];
        profiles: HarnessProfileConfig[];
        probes: Record<string, HarnessProbeReport>;
      };
      assert.deepEqual(
        listData.brands.map((b) => b.brand),
        ["opencode", "dsh", "codex", "claude", "antigravity", "custom"],
      );
      assert.deepEqual(
        listData.profiles.map((p) => p.id),
        ["opencode", "dsh", "codex", "claude", "antigravity"],
      );
      assert.ok(listData.probes.opencode);
      assert.ok(listData.probes.codex);

      // 2. POST /api/harnesses/probe filters by profileIds
      const probeRes = await fetch(`${addr.url}/api/harnesses/probe`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileIds: ["codex"] }),
      });
      assert.equal(probeRes.status, 200);
      const probeData = (await probeRes.json()) as {
        probes: Record<string, HarnessProbeReport>;
      };
      assert.deepEqual(Object.keys(probeData.probes), ["codex"]);

      // 3. POST /api/harnesses/codex/models with draft pointing at mock native codex app-server
      const codexModelsRes = await fetch(
        `${addr.url}/api/harnesses/codex/models`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            draft: {
              commandOverride: process.execPath,
              argsOverride: [MOCK_CODEX_SERVER],
            },
          }),
        },
      );
      assert.equal(codexModelsRes.status, 200);
      const codexModels =
        (await codexModelsRes.json()) as HarnessModelDiscoveryResult;
      assert.equal(codexModels.source, "session");
      assert.deepEqual(
        codexModels.models.map((m) => m.id),
        ["gpt-5.3-codex", "gpt-5.2-codex-mini"],
      );

      // 4. POST /api/harnesses/codex/test succeeds against native mock codex app-server
      const codexTestRes = await fetch(`${addr.url}/api/harnesses/codex/test`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          draft: {
            commandOverride: process.execPath,
            argsOverride: [MOCK_CODEX_SERVER],
            model: "gpt-5.3-codex",
          },
        }),
      });
      assert.equal(codexTestRes.status, 200);
      const codexTest = (await codexTestRes.json()) as HarnessTestResult;
      assert.equal(codexTest.ok, true);
      assert.equal(codexTest.resolvedModel, "gpt-5.3-codex");

      // 5. POST /api/harnesses/custom-mock/test with draft against mock ACP agent
      const customTestRes = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            draft: {
              brand: "custom",
              name: "Custom Draft",
              command: process.execPath,
              args: [MOCK_ACP_AGENT],
              model: "mock/allowed",
            },
          }),
        },
      );
      assert.equal(customTestRes.status, 200);
      const customTest = (await customTestRes.json()) as HarnessTestResult;
      assert.equal(customTest.ok, true);
      assert.equal(customTest.resolvedModel, "mock/allowed");

      // 6. Save customized built-in profile -> refuse DELETE -> reset restores default!
      const saveBuiltInRes = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "opencode",
          brand: "opencode",
          name: "Custom OpenCode Name",
          model: "openai/gpt-5",
          effort: "high",
        }),
      });
      assert.equal(saveBuiltInRes.status, 200);

      const delBuiltInRes = await fetch(`${addr.url}/api/presets/opencode`, {
        method: "DELETE",
        headers: { "x-jk-token": addr.token },
      });
      assert.equal(delBuiltInRes.status, 400);

      const resetRes = await fetch(`${addr.url}/api/harnesses/opencode/reset`, {
        method: "POST",
        headers,
      });
      assert.equal(resetRes.status, 200);
      const resetBody = (await resetRes.json()) as {
        profile: HarnessProfileConfig;
      };
      assert.equal(resetBody.profile.name, "OpenCode");
      assert.equal(resetBody.profile.model, undefined);
      assert.equal(resetBody.profile.effort, undefined);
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

  it("hot-reloads running account on PUT /api/accounts/:id presetId switch and surfaces brand status + rollback", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-hot-"));
    const mockServer = new MockMondChatServer();
    const { apiBase } = await mockServer.start();

    let failBrand: string | null = null;
    const shutdownBrands: string[] = [];

    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
      runtimeFactory: ({ preset }) => {
        if (failBrand && preset.brand === failBrand) {
          throw new Error(`Forced ${preset.brand} startup failure`);
        }
        const rt: ConversationRuntime = {
          type: preset.brand === "codex" ? "codex-app-server" : "acp",
          brand: preset.brand,
          runTurn: async () => ({
            sentViaTool: false,
            sentCount: 0,
            silent: true,
            durationMs: 1,
          }),
          resetConversation: async () => {},
          shutdown: async () => {
            shutdownBrands.push(preset.brand);
          },
        };
        return rt;
      },
    });
    const addr = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };

    try {
      daemon.store.upsertPreset({
        id: "dsh",
        brand: "dsh",
        builtin: true,
        name: "DeepSeek Harness",
        model: "deepseek-official/deepseek-chat",
        effort: "high",
      });
      daemon.store.addAccount({
        id: "acc-hot",
        label: "Hot Bunny",
        apiBase,
        presetId: "opencode",
        accountKey: mockServer.validAccountKey,
      });
      await daemon.accountManager.startAccount("acc-hot");

      // Switch opencode -> dsh while running!
      const putRes = await fetch(`${addr.url}/api/accounts/acc-hot`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ presetId: "dsh" }),
      });
      assert.equal(putRes.status, 200);
      const putData = (await putRes.json()) as {
        account: { presetId: string; harnessBrand: string };
        runtimeReloaded: boolean;
        resetSessions: number;
      };
      assert.equal(putData.account.presetId, "dsh");
      assert.equal(putData.account.harnessBrand, "dsh");
      assert.equal(putData.runtimeReloaded, true);
      assert.deepEqual(shutdownBrands, ["opencode"]);

      // GET /api/status exposes harnessBrand, activeModel, activeEffort!
      const statusRes = await fetch(`${addr.url}/api/status`, {
        headers: { "x-jk-token": addr.token },
      });
      const statusData = (await statusRes.json()) as {
        accounts: Array<{
          runtime: {
            harnessBrand: string;
            activeModel: string;
            activeEffort: string;
            running: boolean;
          };
        }>;
      };
      assert.equal(statusData.accounts[0].runtime.running, true);
      assert.equal(statusData.accounts[0].runtime.harnessBrand, "dsh");
      assert.equal(
        statusData.accounts[0].runtime.activeModel,
        "deepseek-official/deepseek-chat",
      );
      assert.equal(statusData.accounts[0].runtime.activeEffort, "high");

      const saveRes = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "dsh",
          brand: "dsh",
          name: "DeepSeek Harness",
          model: "deepseek-official/deepseek-reasoner",
          effort: "medium",
        }),
      });
      assert.equal(saveRes.status, 200);
      const saveData = (await saveRes.json()) as {
        reloadedAccounts: string[];
        reloadFailedAccounts: Array<{ accountId: string; error: string }>;
      };
      assert.deepEqual(saveData.reloadedAccounts, ["acc-hot"]);
      assert.deepEqual(saveData.reloadFailedAccounts, []);
      assert.equal(
        daemon.accountManager.getAccountStatus("acc-hot")?.activeModel,
        "deepseek-official/deepseek-reasoner",
      );

      // Failed hot-reload atomically rolls back ALL modified fields (label, persona, groupPolicy, presetId).
      const beforeFail = daemon.store.getAccount("acc-hot");
      assert.ok(beforeFail);
      failBrand = "codex";
      const failPut = await fetch(`${addr.url}/api/accounts/acc-hot`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          label: "Should Rollback",
          persona: "rollback-persona",
          groupPolicy: { maxConsecutiveAutoReplies: 9 },
          presetId: "codex",
        }),
      });
      assert.equal(failPut.status, 400);
      const afterFail = daemon.store.getAccount("acc-hot");
      assert.equal(afterFail?.presetId, "dsh");
      assert.equal(afterFail?.label, beforeFail.label);
      assert.equal(afterFail?.persona, beforeFail.persona);
      assert.equal(
        afterFail?.groupPolicy.maxConsecutiveAutoReplies,
        beforeFail.groupPolicy.maxConsecutiveAutoReplies,
      );

      // Concurrent PUT preset switches serialize cleanly so the final active runtime is never killed.
      failBrand = null;
      const runtimeStates = new Map<
        string,
        { brand: string; shutDown: boolean }
      >();
      let seq = 0;
      const daemon2 = new JadekaninchenDaemon({
        homeDir: fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-conc-")),
        host: "127.0.0.1",
        port: 0,
        autoStartAccounts: false,
        writePidFile: false,
        proactiveTickMs: 0,
        runtimeFactory: ({ preset }) => {
          const instanceId = `${preset.brand}-${++seq}`;
          runtimeStates.set(instanceId, {
            brand: preset.brand,
            shutDown: false,
          });
          return {
            type: preset.brand === "codex" ? "codex-app-server" : "acp",
            brand: preset.brand,
            runTurn: async () => ({
              sentViaTool: false,
              sentCount: 0,
              silent: true,
              durationMs: 1,
            }),
            resetConversation: async () => {},
            shutdown: async () => {
              await new Promise((r) => setImmediate(r));
              const rec = runtimeStates.get(instanceId);
              if (rec) rec.shutDown = true;
            },
          };
        },
      });
      const concHome = daemon2.store.homeDir;
      const addr2 = await daemon2.start();
      const headers2 = {
        "content-type": "application/json",
        "x-jk-token": addr2.token,
      };
      try {
        daemon2.store.addAccount({
          id: "acc-conc",
          label: "Concurrent Bunny",
          apiBase,
          presetId: "opencode",
          accountKey: mockServer.validAccountKey,
        });
        await daemon2.accountManager.startAccount("acc-conc");

        const [r1, r2] = await Promise.all([
          fetch(`${addr2.url}/api/accounts/acc-conc`, {
            method: "PUT",
            headers: headers2,
            body: JSON.stringify({ presetId: "dsh" }),
          }),
          fetch(`${addr2.url}/api/accounts/acc-conc`, {
            method: "PUT",
            headers: headers2,
            body: JSON.stringify({ presetId: "codex" }),
          }),
        ]);
        assert.equal(r1.status, 200);
        assert.equal(r2.status, 200);

        const activeBrand =
          daemon2.accountManager.getAccountStatus("acc-conc")?.harnessBrand;
        assert.ok(activeBrand === "dsh" || activeBrand === "codex");
        const aliveRuntimes = [...runtimeStates.values()].filter(
          (s) => !s.shutDown,
        );
        assert.equal(aliveRuntimes.length, 1);
        assert.equal(aliveRuntimes[0].brand, activeBrand);
      } finally {
        await daemon2.stop();
        fs.rmSync(concHome, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 80,
        });
      }
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });

  it("persists handshake verification by fingerprint, overlays probe state, and invalidates on config change", async () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-harness-verify-"),
    );
    const secret = "sk-verification-secret-should-stay-out-of-disk";
    const customPreset = {
      id: "custom-mock",
      brand: "custom",
      name: "Custom Mock",
      command: process.execPath,
      args: [MOCK_ACP_AGENT],
      model: "mock/allowed",
      env: { VERIFY_TEST_TOKEN: secret },
    };
    const startDaemon = () =>
      new JadekaninchenDaemon({
        homeDir: tmpHome,
        host: "127.0.0.1",
        port: 0,
        autoStartAccounts: false,
        writePidFile: false,
        proactiveTickMs: 0,
      });
    let daemon = startDaemon();
    let addr = await daemon.start();
    let headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };
    try {
      const initial = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      for (const report of Object.values(initial.probes)) {
        assert.notEqual(report.availability, "ready");
      }

      const saveRes = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify(customPreset),
      });
      assert.equal(saveRes.status, 200);
      const beforeTest = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(beforeTest.probes["custom-mock"].availability, "unverified");

      const testRes = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        { method: "POST", headers, body: "{}" },
      );
      const testData = (await testRes.json()) as HarnessTestResult;
      assert.equal(testData.ok, true);
      assert.equal(typeof testData.checkedAt, "string");

      const afterTest = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      const verified = afterTest.probes["custom-mock"];
      assert.equal(verified.availability, "ready");
      assert.equal(verified.verification?.status, "passed");
      assert.equal(verified.verification?.resolvedModel, "mock/allowed");
      assert.ok(verified.verification?.verifiedAt);
      const verifyFile = path.join(tmpHome, "harness-verifications.json");
      const rawVerify = fs.readFileSync(verifyFile, "utf8");
      assert.ok(!rawVerify.includes(secret));
      const parsedVerify = JSON.parse(rawVerify) as Record<
        string,
        Array<Record<string, unknown>>
      >;
      assert.ok(Array.isArray(parsedVerify["custom-mock"]));
      assert.deepEqual(Object.keys(parsedVerify["custom-mock"][0]).sort(), [
        "fingerprint",
        "verification",
      ]);

      // Verification survives daemon restart on the same home directory.
      await daemon.stop();
      daemon = startDaemon();
      addr = await daemon.start();
      headers = {
        "content-type": "application/json",
        "x-jk-token": addr.token,
      };
      const restarted = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(restarted.probes["custom-mock"].availability, "ready");
      assert.equal(
        restarted.probes["custom-mock"].verification?.status,
        "passed",
      );

      // Changing the model changes the fingerprint and drops back to unverified.
      const changeRes = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": addr.token,
        },
        body: JSON.stringify({ ...customPreset, model: "mock/other" }),
      });
      assert.equal(changeRes.status, 200);
      const changed = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(changed.probes["custom-mock"].availability, "unverified");

      // A failing handshake records "failed" with a humanized error.
      const failRes = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-jk-token": addr.token,
          },
          body: JSON.stringify({ draft: { model: "mock/not-listed" } }),
        },
      );
      const failData = (await failRes.json()) as HarnessTestResult;
      assert.equal(failData.ok, false);
      assert.ok(failData.error?.title);
      const failedList = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      // Draft model wasn't saved, so the stored profile fingerprint still mismatches.
      assert.equal(failedList.probes["custom-mock"].availability, "unverified");

      const failStored = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ draft: { model: "mock/other" } }),
        },
      );
      const failStoredText = await failStored.text();
      assert.equal(
        (JSON.parse(failStoredText) as HarnessTestResult).ok,
        false,
        failStoredText,
      );
      const failedStoredList = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      const failedProbe = failedStoredList.probes["custom-mock"];
      assert.equal(failedProbe.availability, "failed");
      assert.equal(failedProbe.verification?.status, "failed");
      assert.ok(failedProbe.verification?.error?.title);
      assert.ok(failedProbe.verification?.error?.suggestion);
      assert.ok(failedProbe.verification?.error?.remediation);

      // Deleting the custom preset clears its verification record.
      const delRes = await fetch(`${addr.url}/api/presets/custom-mock`, {
        method: "DELETE",
        headers: { "x-jk-token": addr.token },
      });
      assert.equal(delRes.status, 200);
      const afterDelete = JSON.parse(
        fs.readFileSync(verifyFile, "utf8"),
      ) as Record<string, unknown>;
      assert.equal(afterDelete["custom-mock"], undefined);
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

  it("sanitizes failed handshake errors so secrets never reach the persisted verification file", async () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-harness-secret-"),
    );
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };
    try {
      const secret = "sk-demo-secret-123456";
      const bearer = "tok-bearer-secret-abcdef";
      const failScript = path.join(tmpHome, "fail-acp.mjs");
      fs.writeFileSync(
        failScript,
        `console.error("auth failed for key " + process.env.DEMO_API_KEY + " Bearer ${bearer}"); process.exit(1);\n`,
        "utf8",
      );
      const saveRes = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: "custom-fail",
          brand: "custom",
          name: "Failing ACP",
          command: process.execPath,
          args: [failScript],
          env: { DEMO_API_KEY: secret },
        }),
      });
      assert.equal(saveRes.status, 200);
      const testRes = await fetch(
        `${addr.url}/api/harnesses/custom-fail/test`,
        { method: "POST", headers, body: "{}" },
      );
      const testText = await testRes.text();
      assert.equal(testRes.status, 200);
      assert.ok(!testText.includes(secret), "live response leaked secret");
      assert.ok(!testText.includes(bearer), "live response leaked bearer");
      const testData = JSON.parse(testText) as HarnessTestResult;
      assert.equal(testData.ok, false);
      assert.ok(testData.error?.title);
      const verifyFile = path.join(tmpHome, "harness-verifications.json");
      const verifyRaw = fs.readFileSync(verifyFile, "utf8");
      assert.ok(!verifyRaw.includes(secret), "file leaked env secret");
      assert.ok(!verifyRaw.includes(bearer), "file leaked bearer token");
      assert.ok(!verifyRaw.includes("auth failed for key"));
      const stored = JSON.parse(verifyRaw) as Record<
        string,
        Array<{ verification: { error?: { raw?: string } } }>
      >;
      const storedError = stored["custom-fail"][0].verification.error;
      assert.equal(storedError?.raw, "");
      assert.ok(!verifyRaw.includes("sk-"));

      const list = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      const probe = list.probes["custom-fail"];
      assert.equal(probe.availability, "failed");
      assert.equal(probe.verification?.status, "failed");
      assert.equal(probe.verification?.error?.raw, "");
      if (process.platform !== "win32") {
        assert.equal(fs.statSync(verifyFile).mode & 0o777, 0o600);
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

  it("normalizes draft and saved profiles identically, clears fields, and refreshes cached needs_auth probes", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-draft-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };
    const baseClearPayload = {
      id: "codex",
      brand: "codex",
      name: "Codex",
      type: "codex-app-server",
      command: "codex",
      args: ["app-server"],
      commandOverride: process.execPath,
      argsOverride: [MOCK_CODEX_SERVER],
      model: "gpt-5.3-codex",
      effort: null,
      brandOptions: {},
      cwd: null,
      env: {},
      passEnv: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"],
      idleTimeoutMs: 45_000,
      totalTimeoutMs: 180_000,
      allowInBandFallback: false,
    };
    try {
      const initialSave = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...baseClearPayload,
          brandOptions: { codexHome: path.join(tmpHome, "old-codex") },
          cwd: tmpHome,
          env: { OLD_KEY: "1", OPENAI_API_KEY: "", CODEX_API_KEY: "" },
        }),
      });
      assert.equal(initialSave.status, 200);
      const listBefore = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(listBefore.probes.codex.availability, "needs_auth");

      // A passing handshake overrides the cached static needs_auth baseline.
      const testCached = await fetch(`${addr.url}/api/harnesses/codex/test`, {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(((await testCached.json()) as HarnessTestResult).ok, true);
      const listAfterCached = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(listAfterCached.probes.codex.availability, "ready");
      assert.equal(listAfterCached.probes.codex.verification?.status, "passed");

      const draftClearTest = await fetch(
        `${addr.url}/api/harnesses/codex/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ draft: baseClearPayload }),
        },
      );
      assert.equal(
        ((await draftClearTest.json()) as HarnessTestResult).ok,
        true,
      );
      // Discarding the cleared draft keeps the previously verified saved profile green.
      const listAfterDraft = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as { probes: Record<string, HarnessProbeReport> };
      assert.equal(listAfterDraft.probes.codex.availability, "ready");

      const saveClear = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify(baseClearPayload),
      });
      assert.equal(saveClear.status, 200);
      const listAfterSave = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as {
        profiles: HarnessProfileConfig[];
        probes: Record<string, HarnessProbeReport>;
      };
      assert.equal(listAfterSave.probes.codex.availability, "ready");
      assert.equal(listAfterSave.probes.codex.verification?.status, "passed");
      const savedCodex = listAfterSave.profiles.find((p) => p.id === "codex");
      assert.equal(savedCodex?.cwd, undefined);
      assert.deepEqual(savedCodex?.env, {});
      assert.deepEqual(savedCodex?.brandOptions, {});

      // Env values are trimmed identically on both draft test and save paths.
      const paddedDraft = {
        ...baseClearPayload,
        env: { TRIM_KEY: "  padded value  " },
      };
      const paddedTest = await fetch(`${addr.url}/api/harnesses/codex/test`, {
        method: "POST",
        headers,
        body: JSON.stringify({ draft: paddedDraft }),
      });
      assert.equal(((await paddedTest.json()) as HarnessTestResult).ok, true);
      const savePadded = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          ...baseClearPayload,
          env: { TRIM_KEY: "padded value" },
        }),
      });
      assert.equal(savePadded.status, 200);
      const listAfterPadded = (await (
        await fetch(`${addr.url}/api/harnesses`, {
          headers: { "x-jk-token": addr.token },
        })
      ).json()) as {
        profiles: HarnessProfileConfig[];
        probes: Record<string, HarnessProbeReport>;
      };
      assert.equal(listAfterPadded.probes.codex.availability, "ready");
      assert.deepEqual(
        listAfterPadded.profiles.find((p) => p.id === "codex")?.env,
        { TRIM_KEY: "padded value" },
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

  it("keeps draft verification slots isolated from saved verification and lets a saved draft hit its slot", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-slots-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();
    const headers = {
      "content-type": "application/json",
      "x-jk-token": addr.token,
    };
    try {
      const basePreset = {
        id: "custom-mock",
        brand: "custom",
        name: "Custom Mock",
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        model: "mock/allowed",
        env: {},
      };
      const save = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify(basePreset),
      });
      assert.equal(save.status, 200);
      const testPass = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(((await testPass.json()) as HarnessTestResult).ok, true);
      const getProbe = async (): Promise<HarnessProbeReport> => {
        const body = (await (
          await fetch(`${addr.url}/api/harnesses`, {
            headers: { "x-jk-token": addr.token },
          })
        ).json()) as { probes: Record<string, HarnessProbeReport> };
        return body.probes["custom-mock"];
      };
      assert.equal((await getProbe()).availability, "ready");

      // Failed draft test must not destroy the saved profile's passed record.
      const draftFail = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            draft: { model: "mock/not-listed" },
          }),
        },
      );
      assert.equal(((await draftFail.json()) as HarnessTestResult).ok, false);
      assert.equal((await getProbe()).availability, "ready");

      // Passing draft B also leaves saved A intact; saving B hits B's slot immediately.
      const draftB = { ...basePreset, env: { DRAFT_FLAG: "b" } };
      const testPassB = await fetch(
        `${addr.url}/api/harnesses/custom-mock/test`,
        { method: "POST", headers, body: JSON.stringify({ draft: draftB }) },
      );
      assert.equal(((await testPassB.json()) as HarnessTestResult).ok, true);
      assert.equal((await getProbe()).availability, "ready");

      const saveB = await fetch(`${addr.url}/api/presets`, {
        method: "POST",
        headers,
        body: JSON.stringify(draftB),
      });
      assert.equal(saveB.status, 200);
      const probeB = await getProbe();
      assert.equal(probeB.availability, "ready");
      assert.equal(probeB.verification?.status, "passed");

      const parsed = JSON.parse(
        fs.readFileSync(
          path.join(tmpHome, "harness-verifications.json"),
          "utf8",
        ),
      ) as Record<string, Array<{ fingerprint: string }>>;
      assert.ok(parsed["custom-mock"].length >= 2);
      assert.ok(parsed["custom-mock"].length <= 4);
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

  it("enforces X-JK-Token, loopback Host, and same-origin guards on all /api/harnesses/* endpoints", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-harness-sec-"));
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      proactiveTickMs: 0,
    });
    const addr = await daemon.start();

    try {
      for (const reqSpec of [
        { method: "GET", path: "/api/harnesses" },
        { method: "POST", path: "/api/harnesses/probe" },
        { method: "POST", path: "/api/harnesses/codex/models" },
        { method: "POST", path: "/api/harnesses/codex/test" },
        { method: "POST", path: "/api/harnesses/codex/reset" },
      ]) {
        const noAuth = await rawHttpRequest({
          port: addr.port,
          method: reqSpec.method,
          path: reqSpec.path,
          headers: { host: `127.0.0.1:${addr.port}` },
        });
        assert.equal(
          noAuth.status,
          401,
          `Expected 401 for unauthenticated ${reqSpec.method} ${reqSpec.path}`,
        );

        const foreignOrigin = await rawHttpRequest({
          port: addr.port,
          method: reqSpec.method,
          path: reqSpec.path,
          headers: {
            host: `127.0.0.1:${addr.port}`,
            origin: "https://evil.example",
            "x-jk-token": addr.token,
          },
        });
        assert.equal(
          foreignOrigin.status,
          403,
          `Expected 403 for foreign Origin on ${reqSpec.method} ${reqSpec.path}`,
        );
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
