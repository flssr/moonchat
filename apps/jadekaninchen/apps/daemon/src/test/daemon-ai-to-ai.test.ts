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
  timeoutMs = 25_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Single daemon AI-to-AI conversations (two sibling accounts)", () => {
  it("DM ping-pong stops cleanly at the guard and group chat stops at each account's own limit then recovers when a person speaks", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-a2a-e2e-"));
    const mockServer = new MockMondChatServer({
      accounts: [
        {
          accountId: "100000001",
          displayName: "BunnyA",
          accountKey: "key-account-a",
          jwt: "jwt-account-a",
        },
        {
          accountId: "100000002",
          displayName: "BunnyB",
          accountKey: "key-account-b",
          jwt: "jwt-account-b",
        },
      ],
    });
    const { apiBase } = await mockServer.start();
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      aiToAiPolicy: { minReplyDelayMs: 0, mentionStaggerMs: 0 },
    });
    await daemon.start();
    try {
      daemon.store.upsertPreset({
        id: "a2a-mock-acp",
        name: "A2A Mock ACP",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: { MOCK_ACP_MODE: "normal" },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      });
      for (const [id, label, key] of [
        ["accA", "Bunny A", "key-account-a"],
        ["accB", "Bunny B", "key-account-b"],
      ] as const) {
        daemon.store.addAccount({
          id,
          label,
          apiBase,
          presetId: "a2a-mock-acp",
          accountKey: key,
          debounceMs: 20,
          chunkPauseMs: 0,
        });
      }
      await daemon.accountManager.startAccount("accA");
      await daemon.accountManager.startAccount("accB");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("accA")?.syncState ===
            "LIVE" &&
          daemon.accountManager.getAccountStatus("accB")?.syncState === "LIVE",
      );

      // Wake A in its DM with B via a sibling message; only A receives it (no B self echo).
      mockServer.injectIncomingMessage({
        type: "dm",
        ref: "100000002",
        senderId: "100000002",
        text: "和大B聊聊周末计划",
        recipientAccountIds: ["100000001"],
      });
      const managedB = (
        daemon.accountManager as unknown as {
          managed: Map<
            string,
            {
              transport: {
                markRead(
                  type: "dm",
                  ref: string,
                  readSeq: string,
                  readMessageId: string,
                ): Promise<unknown>;
              };
            }
          >;
        }
      ).managed.get("accB");
      assert.ok(managedB);
      await managedB.transport.markRead("dm", "100000001", "1", "seed");
      await waitFor(() => mockServer.sentByAgent.length >= 3, 20_000);
      let lastCount = mockServer.sentByAgent.length;
      let stableTicks = 0;
      const stableDeadline = Date.now() + 20_000;
      while (stableTicks < 20 && Date.now() < stableDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (mockServer.sentByAgent.length === lastCount) {
          stableTicks += 1;
        } else {
          lastCount = mockServer.sentByAgent.length;
          stableTicks = 0;
        }
      }
      assert.ok(stableTicks >= 20, "DM AI-to-AI chatter must settle");
      const dmSent = mockServer.sentByAgent.filter(
        (m) => m.conversation_type === "dm",
      );
      assert.equal(
        dmSent.length,
        17,
        `Expected 8 cap turns from each side (B's last reply splits into 2 chunks), got ${dmSent.length}`,
      );
      const statsA = daemon.accountManager.getAccountStatus("accA")?.stats;
      const statsB = daemon.accountManager.getAccountStatus("accB")?.stats;
      assert.ok(
        (statsA?.inboundFilteredAiToAiGuard ?? 0) +
          (statsB?.inboundFilteredAiToAiGuard ?? 0) >=
          1,
        "At least one account must have paused a peer reply via AiToAiGuard",
      );
      assert.ok((statsA?.outboundSent ?? 0) >= 8);
      assert.ok((statsB?.outboundSent ?? 0) >= 8);
      assert.equal(statsA?.inboundFilteredEcho, statsA?.outboundSent);
      assert.equal(statsB?.inboundFilteredEcho, statsB?.outboundSent);

      // Verify both sides persisted raw memory for the peer messages.
      const rawA = path.join(
        tmpHome,
        "accounts",
        "accA",
        "memory",
        "raw",
        "dm_100000002.jsonl",
      );
      const rawB = path.join(
        tmpHome,
        "accounts",
        "accB",
        "memory",
        "raw",
        "dm_100000001.jsonl",
      );
      assert.ok(fs.existsSync(rawA));
      assert.ok(fs.existsSync(rawB));

      // Group room: both bots are mentioned and their text copies mentions, so peer replies chain.
      mockServer.injectIncomingMessage({
        type: "room",
        ref: "88",
        senderId: "100000099",
        text: "@BunnyA @BunnyB 聊聊周末计划",
        recipientAccountIds: ["100000001", "100000002"],
      });
      await waitFor(
        () =>
          mockServer.sentByAgent.filter(
            (m) =>
              m.conversation_type === "room" && m.conversation_ref === "88",
          ).length >= 18,
        20_000,
      );
      await new Promise((resolve) => setTimeout(resolve, 600));
      const roomCount = () =>
        mockServer.sentByAgent.filter(
          (m) => m.conversation_type === "room" && m.conversation_ref === "88",
        ).length;
      assert.equal(
        roomCount(),
        18,
        "Each bot answers the person once and the other bot 8 times",
      );

      // A person resets the limit, and the other bot is not named in A's answer.
      mockServer.injectIncomingMessage({
        type: "room",
        ref: "88",
        senderId: "100000099",
        text: "@BunnyA 继续聊聊",
        recipientAccountIds: ["100000001", "100000002"],
      });
      await waitFor(() => roomCount() >= 19, 10_000);
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(roomCount(), 19);
    } finally {
      await daemon.stop();
      await mockServer.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });
});
