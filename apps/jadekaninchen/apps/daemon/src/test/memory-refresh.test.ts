import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChatMessage, TurnContext } from "@jadekaninchen/core";
import { CompanionService } from "@jadekaninchen/companion";
import { AcpAgentAdapter } from "@jadekaninchen/runtime-acp";

const MOCK_ACP_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/runtime-acp/dist/test/mock-acp-agent.js",
);

function makeMsg(text: string, convSeq: string): ChatMessage {
  return {
    messageId: `m_${convSeq}`,
    conversationId: "dm:200",
    convSeq,
    senderId: "200",
    clientMessageId: null,
    text,
    sentAt: "2026-12-30T10:00:00.000Z",
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: "200",
    replyTo: null,
  };
}

describe("Real CompanionService buildContext memory_refresh stability", () => {
  it("ignores latest-message and decay-only changes, refreshes once on unseen fact changes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-refresh-flow-"));
    const auditFile = path.join(tmpDir, "audit.json");
    let nowMs = Date.parse("2026-12-30T10:00:00.000Z");
    const companion = new CompanionService({
      homeDir: tmpDir,
      now: () => nowMs,
    });
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-refresh",
        name: "Mock ACP Refresh",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: auditFile,
          MOCK_ACP_REPLY_TEXT: "收到",
        },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });
    const workspaceDir = path.join(tmpDir, "ws");
    let sentCounter = 0;
    const runContextTurn = async (context: TurnContext) => {
      return adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir,
        context,
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: context.messages.map((m) => ({
              messageId: m.messageId,
              convSeq: m.convSeq,
              senderId: m.senderId,
              text: m.text,
              sentAt: m.sentAt,
              replyTo: m.replyTo,
            })),
          }),
          sendMessage: async () => {
            sentCounter += 1;
            return { sentCount: 1, messageIds: [`out-${sentCounter}`] };
          },
        },
      });
    };
    const buildContext = (message: ChatMessage) =>
      companion.buildContext({
        accountId: "acc1",
        selfDisplayName: "Bunny",
        conversationKey: "dm:200",
        conversationType: "dm",
        conversationRef: "200",
        messages: [message],
      });

    try {
      companion.mood.setMood("acc1", 90, "steady");
      const ctx1 = await buildContext(makeMsg("今天天气不错", "1"));
      assert.equal(ctx1.mood?.value, 90);
      await runContextTurn(ctx1);

      nowMs += 15 * 60_000;
      const ctx2 = await buildContext(makeMsg("今天吃了什么", "2"));
      assert.ok((ctx2.mood?.value ?? 0) < 90, "mood value must decay");
      assert.equal(ctx2.mood?.level, ctx1.mood?.level);
      assert.equal(ctx2.mood?.toneTag, ctx1.mood?.toneTag);
      assert.equal(ctx2.mood?.reason, ctx1.mood?.reason);
      await runContextTurn(ctx2);

      companion.memory.remember("acc1", "dm:200", "High alpha fact one", {
        importance: 0.9,
      });
      companion.memory.remember("acc1", "dm:200", "High beta fact two", {
        importance: 0.9,
      });
      companion.memory.remember("acc1", "dm:200", "High gamma fact three", {
        importance: 0.9,
      });
      companion.memory.remember("acc1", "dm:200", "High delta fact four", {
        importance: 0.9,
      });
      companion.memory.remember("acc1", "dm:200", "Low importance zebra nine", {
        importance: 0.1,
      });
      const ctx3 = await buildContext(makeMsg("zzzz qqqq", "3"));
      assert.equal(
        ctx3.memoryFacts.includes("Low importance zebra nine"),
        false,
        "low-importance fact must stay outside the per-turn Top-8 selection",
      );
      await runContextTurn(ctx3);

      const ctx4 = await buildContext(makeMsg("another unrelated text", "4"));
      await runContextTurn(ctx4);

      const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
        promptTexts: string[];
      };
      assert.equal(audit.promptTexts.length, 4);
      assert.doesNotMatch(audit.promptTexts[0], /<memory_refresh/);
      assert.doesNotMatch(audit.promptTexts[1], /<memory_refresh/);
      assert.match(audit.promptTexts[2], /<memory_refresh data-only="true">/);
      assert.match(audit.promptTexts[2], /High alpha fact one/);
      assert.doesNotMatch(audit.promptTexts[3], /<memory_refresh/);
    } finally {
      await adapter.shutdown();
      companion.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });
});
