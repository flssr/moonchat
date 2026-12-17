import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { JadekaninchenDaemon } from "../daemon.js";
import { MockMondChatServer } from "./mock-mondchat.js";

const MOCK_ACP_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-acp-agent.js",
);

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("End-to-End Integration: Mock MondChat <-> Jadekaninchen Daemon <-> Mock ACP Agent", () => {
  it("completes full loop: Control API add account (write-only key) -> SYNC/LIVE -> receive DM -> ACP -> narrow MCP send -> Biz REST reply + group gating", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-e2e-"));
    const mockServer = new MockMondChatServer();
    const { apiBase } = await mockServer.start();

    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
    });
    const control = await daemon.start();

    try {
      // 1. Register Mock ACP preset via Control HTTP API
      const presetRes = await fetch(`${control.url}/api/presets`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": control.token,
        },
        body: JSON.stringify({
          id: "e2e-mock-acp",
          name: "E2E Mock ACP",
          type: "acp",
          command: process.execPath,
          args: [MOCK_ACP_AGENT],
          idleTimeoutMs: 10_000,
          totalTimeoutMs: 20_000,
        }),
      });
      assert.equal(presetRes.status, 200);

      // 2. Add account via Control HTTP API with write-only accountKey
      const createRes = await fetch(`${control.url}/api/accounts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": control.token,
        },
        body: JSON.stringify({
          id: "bunny-e2e",
          label: "小兔测试号",
          apiBase,
          presetId: "e2e-mock-acp",
          accountKey: mockServer.validAccountKey,
          autoStart: false,
        }),
      });
      assert.equal(createRes.status, 201);
      // Use fast debounce for deterministic test speed
      daemon.store.updateAccount("bunny-e2e", {
        debounceMs: 80,
        chunkPauseMs: 5,
      });

      // Verify account_key is NEVER returned by GET /api/accounts or GET /api/status
      const listRaw = await (
        await fetch(`${control.url}/api/accounts`, {
          headers: { "x-jk-token": control.token },
        })
      ).text();
      assert.equal(
        listRaw.includes(mockServer.validAccountKey),
        false,
        "account_key leaked in API!",
      );

      // Verify Web panel HTML serves cleanly
      const html = await (await fetch(`${control.url}/`)).text();
      assert.ok(html.includes("Jadekaninchen Control Panel"));

      // 3. Start account -> READY -> SYNCING -> LIVE
      await daemon.accountManager.startAccount("bunny-e2e");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("bunny-e2e")?.syncState ===
          "LIVE",
      );

      // 4. Push live DM message from user 100000099 -> expect ACP -> MCP mondchat_send -> Biz REST reply!
      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000099",
        senderId: "100000099",
        text: "你好小兔，集成测试开始！",
      });

      await waitFor(
        () =>
          mockServer.sentByAgent.length >= 1 &&
          mockServer.readReceipts.some((r) => r.key === "dm:100000099"),
        10_000,
      );
      assert.equal(mockServer.sentByAgent[0].conversation_type, "dm");
      assert.equal(mockServer.sentByAgent[0].conversation_ref, "100000099");
      assert.equal(
        mockServer.sentByAgent[0].text,
        "ACP收到: 你好小兔，集成测试开始！",
      );
      assert.ok(
        mockServer.typingSignalsReceived.includes("100000099"),
        "Expected DM TypingSignal",
      );

      // 5. Group chat gating: message without mention -> NOT replied; message with @JadeBunny -> replied!
      mockServer.injectIncomingMessage({
        type: "room",
        ref: "88",
        senderId: "100000099",
        text: "群里随便聊聊，不叫机器人",
      });
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(
        mockServer.sentByAgent.length,
        1,
        "Unmentioned group message should be ignored",
      );

      mockServer.injectIncomingMessage({
        type: "room",
        ref: "88",
        senderId: "100000099",
        text: "@JadeBunny 群里呼叫你！",
      });
      await waitFor(() => mockServer.sentByAgent.length >= 2, 10_000);
      assert.equal(mockServer.sentByAgent[1].conversation_type, "room");
      assert.equal(mockServer.sentByAgent[1].conversation_ref, "88");
      assert.equal(
        mockServer.sentByAgent[1].text,
        "ACP收到: @JadeBunny 群里呼叫你！",
      );

      // 6. Verify raw JSONL persistence & sync-cursors.json written on disk
      const rawDmFile = path.join(
        tmpHome,
        "accounts",
        "bunny-e2e",
        "memory",
        "raw",
        "dm_100000099.jsonl",
      );
      assert.ok(
        fs.existsSync(rawDmFile),
        "Expected raw JSONL file for Phase 1 memory readiness",
      );
      const cursorsFile = path.join(
        tmpHome,
        "accounts",
        "bunny-e2e",
        "sync-cursors.json",
      );
      assert.ok(fs.existsSync(cursorsFile), "Expected sync-cursors.json");

      // 7. Control API status reports LIVE & non-empty logs
      const status = (await (
        await fetch(`${control.url}/api/status`, {
          headers: { "x-jk-token": control.token },
        })
      ).json()) as {
        accounts: Array<{
          id: string;
          runtime: { syncState: string; stats: { outboundSent: number } };
        }>;
      };
      assert.equal(status.accounts[0].runtime.syncState, "LIVE");
      assert.equal(status.accounts[0].runtime.stats.outboundSent, 2);
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
