import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { TurnContext } from "@jadekaninchen/core";
import { AcpAgentAdapter, UNSENT_REPLY_REMINDER } from "../index.js";

const MOCK_AGENT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "mock-acp-agent.js",
);

function makeContext(overrides: Partial<TurnContext> = {}): TurnContext {
  return {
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
    ...overrides,
  };
}

async function runTurns(
  mode: string,
  turns: number,
  options: { answer?: string; reply?: string; proactive?: boolean } = {},
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-limit-"));
  const auditFile = path.join(tmpDir, "audit.json");
  const sent: string[][] = [];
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
        MOCK_ACP_REPLY_TEXT: options.reply ?? "在呢",
        ...(options.answer ? { MOCK_ACP_ANSWER_TEXT: options.answer } : {}),
      },
      idleTimeoutMs: 10_000,
      totalTimeoutMs: 20_000,
    },
    onLog: (entry) => {
      if (entry.scope === "acp") warnings.push(entry.message);
    },
  });
  const results = [];
  const sessions = [];
  try {
    for (let i = 0; i < turns; i += 1) {
      const texts: string[] = [];
      sent.push(texts);
      results.push(
        await adapter.runTurn({
          accountId: "acc1",
          conversationKey: "dm:200",
          workspaceDir: path.join(tmpDir, "workspace"),
          context: makeContext({ isProactive: options.proactive ?? false }),
          tools: {
            getUnread: async () => ({
              conversationKey: "dm:200",
              conversationType: "dm",
              conversationRef: "200",
              messages: [],
            }),
            // One long send that the coordinator splits still counts once.
            sendMessage: async (input) => {
              texts.push(input.text);
              return { sentCount: 5, messageIds: ["a", "b", "c", "d", "e"] };
            },
            recall: async () => [],
            summarize: async () => ({
              ok: true,
              compacted: true,
              status: "compacted" as const,
              messagesCompacted: 1,
              throughSeq: 1,
              factsAdded: 0,
              remainingUncompacted: 0,
              summary: "ok",
            }),
          },
        }),
      );
      sessions.push(adapter.getClientForTesting("acc1", "dm:200")?.isAlive);
    }
    const audit = JSON.parse(fs.readFileSync(auditFile, "utf8")) as {
      promptTexts: string[];
      nudgedResults?: Array<{ isError?: boolean }>;
    };
    return { results, sent, warnings, sessions, audit };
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

describe("Limits of one turn", () => {
  it("stops an agent that never stops sending and serves the next turn in the same session", async () => {
    const r = await runTurns("nudged", 2);
    assert.deepEqual(r.sent, [
      ["在呢1", "在呢2", "在呢3"],
      ["在呢1", "在呢2", "在呢3"],
    ]);
    assert.equal(r.results[0].sentViaTool, true);
    assert.equal(r.results[0].sentCount, 15);
    assert.deepEqual(r.sessions, [true, true]);
    assert.equal(r.audit.promptTexts.length, 2);
    assert.equal(r.audit.nudgedResults?.[3].isError, true);
    assert.equal(r.warnings.length, 2);
    assert.match(r.warnings[0], /limit of 3 mondchat_send calls \(dm:200\)/);
  });

  it("covers proactive turns", async () => {
    const r = await runTurns("nudged", 1, { proactive: true });
    assert.equal(r.sent[0].length, 3);
  });

  it("restarts an agent that ignores the cancel, without failing the turn", async () => {
    const r = await runTurns("nudged-stubborn", 2);
    assert.deepEqual(
      r.sent.map((s) => s.length),
      [3, 3],
    );
    assert.deepEqual(r.sessions, [false, false]);
  });

  it("ends endless calls of the other tools too", async () => {
    const r = await runTurns("nudged-tools", 1);
    assert.deepEqual(r.sent, [[]]);
    assert.equal(r.results[0].silent, true);
    assert.match(r.warnings[0], /limit of 20 tool calls/);
  });

  it("allows at most one mondchat_summarize call per turn", async () => {
    const r = await runTurns("nudged-summarize", 1);
    assert.deepEqual(r.sent, [[]]);
    assert.equal(r.results[0].silent, true);
    const results = r.audit.nudgedResults ?? [];
    assert.ok(results.length >= 1);
    assert.equal(results[0].isError, undefined);
    assert.equal(results[1].isError, true);
    assert.match(r.warnings[0], /limit of 1 mondchat_summarize calls/);
  });
});

describe("Silent end marker", () => {
  it("is no unsent reply, alone or repeated, with or without a send", async () => {
    for (const mode of ["silent", "normal"]) {
      for (const answer of ["<silence/>", "<silence/>\n<silence/>"]) {
        const r = await runTurns(mode, 1, { answer });
        assert.equal(r.audit.promptTexts.length, 1);
        assert.equal(r.results[0].silent, mode === "silent");
        assert.deepEqual(r.warnings, []);
      }
    }
  });

  it("does not hide a real unsent reply next to it", async () => {
    const r = await runTurns("unsent", 1, { answer: "在呢 <silence/>" });
    assert.equal(r.audit.promptTexts[1], UNSENT_REPLY_REMINDER);
    assert.deepEqual(r.sent, [["在呢"]]);
  });

  it("never reaches the chat through mondchat_send", async () => {
    const mixed = await runTurns("normal", 1, { reply: "好的 <silence/>" });
    assert.deepEqual(mixed.sent, [["好的"]]);
    const alone = await runTurns("normal", 1, {
      reply: "<silence/>",
      answer: "<silence/>",
    });
    assert.deepEqual(alone.sent, [[]]);
    assert.equal(alone.audit.promptTexts.length, 1);
  });
});
