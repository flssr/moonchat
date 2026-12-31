import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { HarnessProfileConfig, TurnContext } from "@jadekaninchen/core";
import { AcpAgentAdapter, CodexAppServerAdapter } from "../index.js";

const MOCK_ACP_AGENT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-acp-agent.js",
);
const MOCK_CODEX_APP_SERVER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-codex-app-server.js",
);

function makeContext(text: string): TurnContext {
  return {
    accountId: "acc1",
    selfDisplayName: "Bunny",
    conversationKey: "dm:200",
    conversationType: "dm",
    conversationRef: "200",
    messages: [
      {
        messageId: "m-slow-sum",
        conversationId: "dm:200",
        convSeq: "1",
        senderId: "200",
        clientMessageId: null,
        text,
        sentAt: "2026-12-30T10:00:00Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      },
    ],
    persona: null,
    mood: null,
    memorySummary: null,
    memoryFacts: [],
    recentRawLines: [],
    isProactive: false,
  };
}

function slowSummarizeTools(sent: string[], summarizeCalls: { count: number }) {
  return {
    getUnread: async () => ({
      conversationKey: "dm:200" as const,
      conversationType: "dm" as const,
      conversationRef: "200",
      messages: [
        {
          messageId: "m-slow-sum",
          convSeq: "1",
          senderId: "200",
          text: "帮我触发一次摘要",
          sentAt: "2026-12-30T10:00:00Z",
          replyTo: null,
        },
      ],
    }),
    sendMessage: async (input: { text: string }) => {
      sent.push(input.text);
      return { sentCount: 1, messageIds: ["out-slow"] };
    },
    recall: async () => [],
    remember: async () => {},
    summarize: async () => {
      summarizeCalls.count += 1;
      await new Promise((resolve) => setTimeout(resolve, 1_800));
      return {
        ok: true,
        compacted: true,
        status: "compacted" as const,
        messagesCompacted: 1,
        throughSeq: 1,
        factsAdded: 0,
        remainingUncompacted: 0,
        summary: "慢摘要",
      };
    },
  };
}

describe("Slow foreground summarize pauses the idle timeout", () => {
  it("keeps an ACP turn alive while summarize exceeds the idle timeout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-slow-sum-"));
    const sent: string[] = [];
    const summarizeCalls = { count: 0 };
    const adapter = new AcpAgentAdapter({
      preset: {
        id: "mock-acp-slow",
        name: "Mock ACP Slow",
        brand: "custom",
        builtin: false,
        command: process.execPath,
        args: [MOCK_ACP_AGENT],
        env: {
          MOCK_ACP_MODE: "normal",
          MOCK_ACP_AUDIT_FILE: path.join(tmpDir, "audit.json"),
          MOCK_ACP_REPLY_TEXT: "慢摘要完成",
        },
        idleTimeoutMs: 600,
        totalTimeoutMs: 15_000,
      },
    });
    const startedAt = Date.now();
    try {
      const result = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir: path.join(tmpDir, "ws"),
        context: makeContext("帮我触发一次摘要"),
        tools: slowSummarizeTools(sent, summarizeCalls),
      });
      assert.equal(summarizeCalls.count, 1);
      assert.equal(result.sentViaTool, true);
      assert.deepEqual(sent, ["慢摘要完成"]);
      assert.ok(Date.now() - startedAt >= 1_700);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });

  it("keeps a Codex turn alive while summarize exceeds the idle timeout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-slow-sum-"));
    const sent: string[] = [];
    const summarizeCalls = { count: 0 };
    const profile: HarnessProfileConfig = {
      id: "mock-codex-slow",
      name: "Mock Codex Slow",
      brand: "codex",
      builtin: false,
      command: process.execPath,
      args: [MOCK_CODEX_APP_SERVER],
      env: {
        MOCK_CODEX_MODE: "normal",
        MOCK_CODEX_AUDIT_FILE: path.join(tmpDir, "audit.json"),
      },
      idleTimeoutMs: 600,
      totalTimeoutMs: 15_000,
    };
    const adapter = new CodexAppServerAdapter({ profile });
    const startedAt = Date.now();
    try {
      const result = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir: path.join(tmpDir, "ws"),
        context: makeContext("帮我触发一次摘要"),
        tools: slowSummarizeTools(sent, summarizeCalls),
      });
      assert.equal(summarizeCalls.count, 1);
      assert.equal(result.sentViaTool, true);
      assert.deepEqual(sent, ["Codex收到: 帮我触发一次摘要"]);
      assert.ok(Date.now() - startedAt >= 1_700);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    }
  });
});
