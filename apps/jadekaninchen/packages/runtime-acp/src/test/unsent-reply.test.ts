import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { RuntimeTurnResult } from "@jadekaninchen/core";
import { AcpAgentAdapter, UNSENT_REPLY_REMINDER } from "../index.js";

const MOCK_AGENT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-acp-agent.js",
);

async function runMockTurn(
  mode: "normal" | "silent" | "thought" | "unsent",
  options: { sendFails?: boolean; allowInBandFallback?: boolean } = {},
): Promise<{
  result: RuntimeTurnResult;
  sent: string[];
  prompts: string[];
  warnings: string[];
}> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-unsent-"));
  const auditFile = path.join(tmpDir, "audit.json");
  const sent: string[] = [];
  const warnings: string[] = [];
  const adapter = new AcpAgentAdapter({
    preset: {
      id: "mock-acp",
      name: "Mock ACP",
      brand: "custom",
      builtin: false,
      command: process.execPath,
      args: [MOCK_AGENT_PATH],
      env: {
        MOCK_ACP_MODE: mode,
        MOCK_ACP_AUDIT_FILE: auditFile,
        MOCK_ACP_REPLY_TEXT: "在呢",
      },
      idleTimeoutMs: 10_000,
      totalTimeoutMs: 20_000,
      allowInBandFallback: options.allowInBandFallback,
    },
    onLog: (entry) => {
      if (entry.scope === "acp") warnings.push(entry.message);
    },
  });
  try {
    const result = await adapter.runTurn({
      accountId: "acc1",
      conversationKey: "dm:200",
      workspaceDir: path.join(tmpDir, "workspace"),
      context: {
        accountId: "acc1",
        selfDisplayName: "Bunny",
        conversationKey: "dm:200",
        conversationType: "dm",
        conversationRef: "200",
        messages: [],
        persona: null,
        mood: null,
        memorySummary: null,
        memoryFacts: [],
        recentRawLines: [],
        isProactive: false,
      },
      tools: {
        getUnread: async () => ({
          conversationKey: "dm:200",
          conversationType: "dm",
          conversationRef: "200",
          messages: [],
        }),
        sendMessage: async (input) => {
          if (options.sendFails) throw new Error("network down");
          sent.push(input.text);
          return { sentCount: 1, messageIds: ["out-1"] };
        },
      },
    });
    const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
      promptTexts: string[];
    };
    return { result, sent, prompts: audit.promptTexts, warnings };
  } finally {
    await adapter.shutdown();
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 120,
    });
  }
}

describe("Replies written without calling mondchat_send", () => {
  it("reminds the agent in the same session and delivers the reply", async () => {
    const { result, sent, prompts, warnings } = await runMockTurn("unsent");
    assert.deepEqual(sent, ["在呢"]);
    assert.equal(result.sentViaTool, true);
    assert.equal(result.silent, false);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[1], UNSENT_REPLY_REMINDER);
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(warnings[0], /thinking/);
  });

  it("reminds at most once and accepts silence afterwards", async () => {
    const { result, sent, prompts, warnings } = await runMockTurn("silent");
    assert.deepEqual(sent, []);
    assert.equal(result.silent, true);
    assert.equal(prompts.length, 2);
    assert.equal(warnings.length, 2);
  });

  it("does not remind once a send was attempted, even if it failed", async () => {
    assert.equal((await runMockTurn("normal")).prompts.length, 1);
    const failed = await runMockTurn("normal", { sendFails: true });
    assert.equal(failed.result.sentViaTool, false);
    assert.equal(failed.prompts.length, 1);
  });

  it("does not treat private reasoning as an unsent reply", async () => {
    const { result, prompts, warnings } = await runMockTurn("thought");
    assert.equal(result.silent, true);
    assert.equal(prompts.length, 1);
    assert.deepEqual(warnings, []);
  });

  it("leaves presets with in-band fallback to deliver the text themselves", async () => {
    const { result, prompts } = await runMockTurn("silent", {
      allowInBandFallback: true,
    });
    assert.equal(result.inBandText, "thinking...");
    assert.equal(prompts.length, 1);
  });
});
