import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { RuntimeFactory } from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";
import { MockMondChatServer } from "./mock-mondchat.js";

interface StatusPayload {
  accounts: Array<{
    id: string;
    runtime: {
      running: boolean;
      stats: {
        inboundAccepted?: number;
        outboundSent?: number;
        replyOutboundSent?: number;
        turnsInFlight?: number;
        turnsSilent?: number;
        turnsFailed?: number;
      } | null;
      firstReplyAt?: string | null;
      firstReplyConversationKey?: string | null;
      firstReplyViaTool?: boolean | null;
      lastErrorSource?: string | null;
      humanError?: {
        title?: string;
        suggestion?: string;
        raw?: string;
      } | null;
    };
  }>;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeDaemon(
  homeDir: string,
  runtimeFactory: RuntimeFactory,
): JadekaninchenDaemon {
  return new JadekaninchenDaemon({
    homeDir,
    host: "127.0.0.1",
    port: 0,
    autoStartAccounts: false,
    writePidFile: false,
    proactiveTickMs: 0,
    runtimeFactory,
  });
}

async function fetchStatus(url: string, token: string): Promise<StatusPayload> {
  const res = await fetch(`${url}/api/status`, {
    headers: { "x-jk-token": token },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as StatusPayload;
}

describe("First real reply activation persistence", () => {
  it("records firstReplyAt on a real outbound reply and keeps it after daemon restart", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-activation-"));
    const mockServer = new MockMondChatServer();
    const { apiBase } = await mockServer.start();
    const runtimeFactory: RuntimeFactory = ({ preset }) => ({
      type: "acp",
      brand: preset.brand,
      async runTurn(input) {
        await input.tools.sendMessage({ text: "real reply" });
        return {
          sentViaTool: true,
          sentCount: 1,
          silent: false,
          durationMs: 1,
        };
      },
      async resetConversation() {},
      async shutdown() {},
    });
    let daemon = makeDaemon(tmpHome, runtimeFactory);
    let addr = await daemon.start();
    try {
      daemon.store.addAccount({
        id: "acc-act",
        label: "Activation",
        apiBase,
        presetId: "opencode",
        accountKey: mockServer.validAccountKey,
      });
      daemon.store.updateAccount("acc-act", {
        debounceMs: 60,
        chunkPauseMs: 0,
      });
      await daemon.accountManager.startAccount("acc-act");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("acc-act")?.syncState ===
          "LIVE",
      );
      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000099",
        senderId: "100000099",
        text: "hello",
      });
      await waitFor(() => mockServer.sentByAgent.length >= 1, 10_000);
      await waitFor(() => {
        const current = daemon.accountManager.getAccountStatus("acc-act");
        return (
          Boolean(current?.firstReplyAt) && current?.stats?.turnsInFlight === 0
        );
      });
      const status = await fetchStatus(addr.url, addr.token);
      const runtime = status.accounts[0].runtime;
      assert.equal(runtime.stats?.outboundSent, 1);
      assert.equal(runtime.stats?.replyOutboundSent, 1);
      assert.ok((runtime.stats?.inboundAccepted ?? 0) >= 1);
      assert.equal(runtime.stats?.turnsInFlight, 0);
      assert.ok(runtime.firstReplyAt);
      assert.equal(runtime.firstReplyConversationKey, "dm:100000099");
      assert.equal(runtime.firstReplyViaTool, true);
      assert.equal(runtime.lastErrorSource, null);
      const activationFile = path.join(
        tmpHome,
        "accounts",
        "acc-act",
        "activation.json",
      );
      const activation = JSON.parse(
        fs.readFileSync(activationFile, "utf8"),
      ) as Record<string, unknown>;
      assert.equal(activation.firstReplyAt, runtime.firstReplyAt);
      assert.equal(activation.firstReplyConversationKey, "dm:100000099");
      assert.equal(activation.firstReplyViaTool, true);

      await daemon.stop();
      daemon = makeDaemon(tmpHome, runtimeFactory);
      addr = await daemon.start();
      const restarted = await fetchStatus(addr.url, addr.token);
      const restartedRuntime = restarted.accounts[0].runtime;
      assert.equal(restartedRuntime.running, false);
      assert.equal(restartedRuntime.stats, null);
      assert.equal(restartedRuntime.firstReplyAt, runtime.firstReplyAt);
      assert.equal(restartedRuntime.firstReplyConversationKey, "dm:100000099");
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("does not record firstReplyAt for silent or proactive turns and surfaces turn failures", async () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-activation-neg-"),
    );
    const mockServer = new MockMondChatServer();
    const { apiBase } = await mockServer.start();
    let mode: "silent" | "proactive" | "fail" = "silent";
    const silentRuntimeFactory: RuntimeFactory = ({ preset }) => ({
      type: "acp",
      brand: preset.brand,
      async runTurn(input) {
        if (mode === "fail") throw new Error("simulated turn failure");
        if (mode === "proactive" && input.context.isProactive) {
          await input.tools.sendMessage({ text: "proactive hello" });
          return {
            sentViaTool: true,
            sentCount: 1,
            silent: false,
            durationMs: 1,
          };
        }
        return {
          sentViaTool: false,
          sentCount: 0,
          silent: true,
          durationMs: 1,
        };
      },
      async resetConversation() {},
      async shutdown() {},
    });
    const daemon = makeDaemon(tmpHome, silentRuntimeFactory);
    const addr = await daemon.start();
    try {
      daemon.store.addAccount({
        id: "acc-neg",
        label: "Negative",
        apiBase,
        presetId: "opencode",
        accountKey: mockServer.validAccountKey,
      });
      daemon.store.updateAccount("acc-neg", {
        debounceMs: 60,
        chunkPauseMs: 0,
      });
      await daemon.accountManager.startAccount("acc-neg");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("acc-neg")?.syncState ===
          "LIVE",
      );
      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000099",
        senderId: "100000099",
        text: "hello",
      });
      await waitFor(
        () =>
          (daemon.accountManager.getAccountStatus("acc-neg")?.stats
            ?.turnsSilent ?? 0) >= 1,
      );
      let runtime = (await fetchStatus(addr.url, addr.token)).accounts[0]
        .runtime;
      assert.equal(runtime.firstReplyAt, null);
      assert.equal(runtime.stats?.outboundSent, 0);

      mode = "proactive";
      const proactive = await daemon.accountManager.triggerProactiveTurn(
        "acc-neg",
        { convKey: "dm:100000099", priority: "P1", promptHint: "say hi" },
      );
      assert.equal(proactive.sentCount, 1);
      await waitFor(
        () =>
          (daemon.accountManager.getAccountStatus("acc-neg")?.stats
            ?.outboundSent ?? 0) >= 1,
      );
      runtime = (await fetchStatus(addr.url, addr.token)).accounts[0].runtime;
      assert.equal(runtime.firstReplyAt, null);
      assert.equal(runtime.firstReplyConversationKey, null);
      assert.equal(runtime.stats?.outboundSent, 1);
      assert.equal(runtime.stats?.replyOutboundSent, 0);

      mode = "fail";
      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000099",
        senderId: "100000099",
        text: "trigger failure",
      });
      await waitFor(
        () =>
          (daemon.accountManager.getAccountStatus("acc-neg")?.stats
            ?.turnsFailed ?? 0) >= 1,
      );
      runtime = (await fetchStatus(addr.url, addr.token)).accounts[0].runtime;
      assert.equal(runtime.firstReplyAt, null);
      assert.equal(runtime.lastErrorSource, "turn");
      assert.ok(runtime.humanError?.raw?.includes("simulated turn failure"));
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
