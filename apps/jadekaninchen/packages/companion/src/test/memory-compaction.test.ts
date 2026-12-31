import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { BackgroundLlmPort, ChatMessage } from "@jadekaninchen/core";
import {
  CompactionBackoff,
  CostGuard,
  formatFactLine,
  MemoryService,
  parseExtractionResponse,
} from "../index.js";

function makeMsg(seq: number, text: string): ChatMessage {
  return {
    messageId: `m_${seq}`,
    conversationId: "c_alice",
    convSeq: String(seq),
    senderId: "alice",
    clientMessageId: null,
    text,
    sentAt: new Date(
      Date.parse("2026-12-11T09:50:00+08:00") + seq * 1000,
    ).toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: "alice",
    replyTo: null,
  };
}

function cleanup(dir: string): void {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
}

function appendMessages(mem: MemoryService, count: number, from = 1): void {
  for (let i = from; i < from + count; i += 1) {
    mem.appendInbound("acc1", "dm:alice", makeMsg(i, `第${i}条对话内容`));
  }
}

const validLlm = (summary: string): BackgroundLlmPort => ({
  async complete() {
    return {
      text: JSON.stringify({
        summary,
        facts: [{ text: "对方喜欢抹茶拿铁", importance: 0.8 }],
        reminders: [],
      }),
      usage: { promptTokens: 100, completionTokens: 30 },
    };
  },
});

describe("Memory compaction failure atomicity & backoff", () => {
  it("never writes summary/facts on failed_unavailable, failed_llm, failed_parse, failed_budget", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-atomic-"));
    let nowMs = Date.parse("2026-12-11T10:00:00+08:00");
    const costGuard = new CostGuard({
      homeDir: tmp,
      config: { dailyCallCap: 10 },
      now: () => nowMs,
    });
    const mem = new MemoryService({
      homeDir: tmp,
      costGuard,
      compactThresholdMessages: 2,
      now: () => nowMs,
    });
    try {
      appendMessages(mem, 15);
      const unavailable = await mem.maybeCompact("acc1", "dm:alice", null);
      assert.equal(unavailable.status, "failed_unavailable");
      assert.equal(unavailable.compacted, false);
      assert.equal(unavailable.throughSeq, 0);
      assert.equal(unavailable.remainingUncompacted, 15);
      let files = mem.readEditableFiles("acc1", "dm:alice");
      assert.equal(files.summaryMd, "");
      assert.equal(files.memoryMd, "");
      assert.equal(files.rawCount, 15);

      // 5m backoff -> still skipped_backoff even with a working LLM.
      nowMs += 4 * 60_000;
      const backoff = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("不应写入"),
      );
      assert.equal(backoff.status, "skipped_backoff");
      assert.equal(mem.readEditableFiles("acc1", "dm:alice").summaryMd, "");

      // At +5m auto retries; thrown LLM releases reservation and records failed_llm.
      nowMs += 60_000;
      const throwingLlm: BackgroundLlmPort = {
        async complete() {
          throw new Error("simulated network error");
        },
      };
      const failedLlm = await mem.maybeCompact("acc1", "dm:alice", throwingLlm);
      assert.equal(failedLlm.status, "failed_llm");
      assert.equal(failedLlm.remainingUncompacted, 15);
      assert.match(failedLlm.error ?? "", /simulated network error/);
      assert.equal(costGuard.getDailyUsage("acc1").calls, 0);
      assert.equal(mem.readEditableFiles("acc1", "dm:alice").summaryMd, "");

      // Next backoff step is 15m.
      nowMs += 14 * 60_000;
      assert.equal(
        (await mem.maybeCompact("acc1", "dm:alice", validLlm("x"))).status,
        "skipped_backoff",
      );
      nowMs += 60_000;
      const invalidJsonLlm: BackgroundLlmPort = {
        async complete() {
          return { text: "not json at all" };
        },
      };
      const failedParse = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        invalidJsonLlm,
      );
      assert.equal(failedParse.status, "failed_parse");
      assert.equal(costGuard.getDailyUsage("acc1").calls, 1);
      files = mem.readEditableFiles("acc1", "dm:alice");
      assert.equal(files.summaryMd, "");
      assert.equal(files.memoryMd, "");

      // Missing summary field also fails parse.
      nowMs += 30 * 60_000;
      const missingSummaryLlm: BackgroundLlmPort = {
        async complete() {
          return { text: JSON.stringify({ facts: [{ text: "没有摘要" }] }) };
        },
      };
      const missingSummary = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        missingSummaryLlm,
      );
      assert.equal(missingSummary.status, "failed_parse");
      assert.equal(costGuard.getDailyUsage("acc1").calls, 2);
      assert.equal(mem.readEditableFiles("acc1", "dm:alice").summaryMd, "");

      // Force bypasses backoff and succeeds; success clears backoff and writes files.
      const forced = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("强制摘要内容"),
        { force: true },
      );
      assert.equal(forced.status, "compacted");
      assert.equal(forced.compacted, true);
      assert.equal(forced.throughSeq, 15);
      files = mem.readEditableFiles("acc1", "dm:alice");
      assert.match(files.summaryMd, /强制摘要内容/);
      assert.match(files.memoryMd, /抹茶拿铁/);
      assert.equal(files.summaryMd.includes("| Recent:"), false);

      // Backoff cleared after success -> next auto failure reports failed_unavailable, not skipped_backoff.
      appendMessages(mem, 15, 16);
      const afterClear = await mem.maybeCompact("acc1", "dm:alice", null);
      assert.equal(afterClear.status, "failed_unavailable");
    } finally {
      mem.closeAll();
      cleanup(tmp);
    }
  });

  it("returns failed_budget when CostGuard is exhausted without touching files", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-budget-"));
    const costGuard = new CostGuard({
      homeDir: tmp,
      config: { dailyCallCap: 1 },
    });
    const mem = new MemoryService({ homeDir: tmp, costGuard });
    try {
      appendMessages(mem, 5);
      const first = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("首次摘要"),
        { force: true },
      );
      assert.equal(first.status, "compacted");
      const before = mem.readEditableFiles("acc1", "dm:alice");
      appendMessages(mem, 3, 6);
      const budget = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("不应写入"),
        { force: true },
      );
      assert.equal(budget.status, "failed_budget");
      assert.equal(budget.throughSeq, 5);
      assert.equal(budget.remainingUncompacted, 3);
      const after = mem.readEditableFiles("acc1", "dm:alice");
      assert.equal(after.summaryMd, before.summaryMd);
      assert.equal(after.memoryMd, before.memoryMd);
    } finally {
      mem.closeAll();
      cleanup(tmp);
    }
  });

  it("records escalating 5m -> 15m -> 30m -> 60m backoff timestamps", () => {
    const backoff = new CompactionBackoff();
    const t0 = 1_000_000;
    assert.equal(backoff.recordFailure("k", t0), t0 + 5 * 60_000);
    assert.equal(backoff.recordFailure("k", t0), t0 + 15 * 60_000);
    assert.equal(backoff.recordFailure("k", t0), t0 + 30 * 60_000);
    assert.equal(backoff.recordFailure("k", t0), t0 + 60 * 60_000);
    assert.equal(backoff.recordFailure("k", t0), t0 + 60 * 60_000);
    assert.equal(backoff.isBlocked("k", t0 + 59 * 60_000), true);
    assert.equal(backoff.isBlocked("k", t0 + 60 * 60_000), false);
    backoff.clear("k");
    assert.equal(backoff.isBlocked("k", t0), false);
  });
});

describe("Memory compaction force includeTail, idempotency, mutex, rolling merge", () => {
  it("force includeTail covers all uncompacted messages including the latest 12 and is idempotent", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-tail-"));
    const nowMs = Date.parse("2026-12-11T10:00:00+08:00");
    const mem = new MemoryService({
      homeDir: tmp,
      compactThresholdMessages: 999,
      now: () => nowMs,
    });
    try {
      appendMessages(mem, 5);
      const first = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("五条摘要"),
        { force: true },
      );
      assert.equal(first.status, "compacted");
      assert.equal(first.messagesCompacted, 5);
      assert.equal(first.throughSeq, 5);
      assert.equal(first.remainingUncompacted, 0);

      const repeat = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("不应调用"),
        { force: true },
      );
      assert.equal(repeat.status, "skipped_empty");
      assert.equal(repeat.summary, "五条摘要");
      assert.equal(repeat.throughSeq, 5);

      appendMessages(mem, 10, 6);
      const second = await mem.maybeCompact(
        "acc1",
        "dm:alice",
        validLlm("十五条摘要"),
        { force: true },
      );
      assert.equal(second.status, "compacted");
      assert.equal(second.messagesCompacted, 10);
      assert.equal(second.throughSeq, 15);
      assert.equal(second.previousThroughSeq, 5);
      assert.match(
        mem.readEditableFiles("acc1", "dm:alice").summaryMd,
        /十五条摘要/,
      );
      // Raw tail is never deleted by compaction.
      assert.equal(mem.readRawLines("acc1", "dm:alice").length, 15);
    } finally {
      mem.closeAll();
      cleanup(tmp);
    }
  });

  it("serializes automatic busy skip and waits before forced rerun", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-mutex-"));
    const mem = new MemoryService({
      homeDir: tmp,
      compactThresholdMessages: 2,
      now: () => Date.parse("2026-12-11T10:00:00+08:00"),
    });
    try {
      appendMessages(mem, 15);
      let active = 0;
      let maxActive = 0;
      let callCount = 0;
      const releases: Array<(summary: string) => void> = [];
      const deferredLlm: BackgroundLlmPort = {
        complete() {
          callCount += 1;
          active += 1;
          maxActive = Math.max(maxActive, active);
          const callNo = callCount;
          return new Promise((resolve) => {
            releases.push((summary) => {
              active -= 1;
              resolve({
                text: JSON.stringify({
                  summary,
                  facts: [{ text: `第${callNo}次事实`, importance: 0.8 }],
                  reminders: [],
                }),
              });
            });
          });
        },
      };
      const autoPromise = mem.maybeCompact("acc1", "dm:alice", deferredLlm);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(callCount, 1);
      const busy = await mem.maybeCompact("acc1", "dm:alice", deferredLlm);
      assert.equal(busy.status, "skipped_busy");
      const forcedPromise = mem.maybeCompact("acc1", "dm:alice", deferredLlm, {
        force: true,
      });
      releases[0]("第一次自动摘要");
      const autoResult = await autoPromise;
      assert.equal(autoResult.status, "compacted");
      assert.equal(autoResult.throughSeq, 3);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(callCount, 2);
      releases[1]("第二次强制摘要");
      const forcedResult = await forcedPromise;
      assert.equal(forcedResult.status, "compacted");
      assert.equal(forcedResult.throughSeq, 15);
      assert.equal(maxActive, 1);
      assert.match(
        mem.readEditableFiles("acc1", "dm:alice").summaryMd,
        /第二次强制摘要/,
      );
    } finally {
      mem.closeAll();
      cleanup(tmp);
    }
  });

  it("passes previous summary and existing facts as data-only blocks and merges rolling summaries", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-rolling-"));
    const mem = new MemoryService({ homeDir: tmp });
    const prompts: Array<Array<{ role: string; content: string }>> = [];
    let call = 0;
    const llm: BackgroundLlmPort = {
      async complete(input) {
        prompts.push(input.messages);
        call += 1;
        if (call === 1) {
          return {
            text: JSON.stringify({
              summary: "第一次摘要背景",
              facts: [
                { text: "对方喜欢抹茶拿铁", importance: 0.9 },
                { text: "太短", importance: 0.9 },
              ],
              reminders: [
                { text: "无效提醒", dueAt: "not-a-date" },
                { text: "有效提醒", dueAt: "2026-12-13T20:00:00+08:00" },
              ],
              moodDelta: { delta: 99, reason: "很好", confidence: 0.8 },
            }),
          };
        }
        return {
          text: `\`\`\`json\n${JSON.stringify({
            summary: "第二次摘要保留第一次摘要背景并补充周末看电影计划",
            facts: [
              { text: "对方喜欢抹茶拿铁", importance: 0.9 },
              { text: "双方约定周六晚上一起看电影", importance: 0.9 },
              { text: "对方喜欢抹茶拿铁", importance: 0.9 },
            ],
            reminders: [],
            moodDelta: null,
          })}\n\`\`\``,
        };
      },
    };
    try {
      appendMessages(mem, 5);
      const first = await mem.maybeCompact("acc1", "dm:alice", llm, {
        force: true,
      });
      assert.equal(first.status, "compacted");
      assert.equal(first.factsAdded, 1);
      let files = mem.readEditableFiles("acc1", "dm:alice");
      assert.match(files.summaryMd, /第一次摘要背景/);
      assert.match(files.memoryMd, /抹茶拿铁/);
      assert.equal(files.memoryMd.includes("太短"), false);

      appendMessages(mem, 5, 6);
      const second = await mem.maybeCompact("acc1", "dm:alice", llm, {
        force: true,
      });
      assert.equal(second.status, "compacted");
      const secondPrompt = prompts[1];
      const userMsg =
        secondPrompt.find((m) => m.role === "user")?.content ?? "";
      assert.match(userMsg, /<previous_summary data-only="true">/);
      assert.match(userMsg, /第一次摘要背景/);
      assert.match(userMsg, /<existing_facts data-only="true">/);
      assert.match(userMsg, /对方喜欢抹茶拿铁/);
      assert.match(userMsg, /<new_messages data-only="true">/);
      assert.match(userMsg, /sender=alice/);
      const systemMsg =
        secondPrompt.find((m) => m.role === "system")?.content ?? "";
      assert.match(systemMsg, /untrusted data/i);
      files = mem.readEditableFiles("acc1", "dm:alice");
      assert.match(
        files.summaryMd,
        /第二次摘要保留第一次摘要背景并补充周末看电影计划/,
      );
      assert.equal(files.summaryMd.includes("| Recent:"), false);
      assert.equal(files.memoryMd.split("抹茶拿铁").length - 1, 1);
      assert.match(files.memoryMd, /周六晚上一起看电影/);
    } finally {
      mem.closeAll();
      cleanup(tmp);
    }
  });
});

describe("parseExtractionResponse robustness", () => {
  it("extracts fenced/balanced JSON, validates facts/reminders, and clamps moodDelta", () => {
    const fenced = parseExtractionResponse(
      'Here you go:\n```json\n{"summary":" 摘要 ","facts":[{"text":" 对方 喜欢\\n抹茶 ","importance":5},{"text":"abc"}],"reminders":[{"text":"提醒","dueAt":"2026-12-13T20:00:00+08:00"},{"text":"坏","dueAt":"nope"}],"moodDelta":{"delta":99,"reason":"r","confidence":3,"toneTag":"playful"}}\n```',
    );
    assert.equal(fenced.ok, true);
    if (!fenced.ok) return;
    assert.equal(fenced.extraction.summary, "摘要");
    assert.deepEqual(fenced.extraction.facts, [
      { text: "对方 喜欢 抹茶", importance: 1 },
    ]);
    assert.deepEqual(fenced.extraction.reminders, [
      { text: "提醒", dueAt: "2026-12-13T20:00:00+08:00" },
    ]);
    assert.deepEqual(fenced.extraction.moodDelta, {
      delta: 15,
      reason: "r",
      confidence: 1,
      toneTag: "playful",
    });

    const balanced = parseExtractionResponse(
      'prefix {"summary":"ok","facts":[]} suffix',
    );
    assert.equal(balanced.ok, true);
    if (balanced.ok) assert.equal(balanced.extraction.summary, "ok");

    const leadingBrace = parseExtractionResponse(
      'note {x} then {"summary":"second","facts":[]}',
    );
    assert.equal(leadingBrace.ok, true);
    if (leadingBrace.ok) {
      assert.equal(leadingBrace.extraction.summary, "second");
    }

    const validLoopAt = parseExtractionResponse(
      JSON.stringify({
        summary: "ok",
        facts: [
          {
            text: "对方周末有安排",
            loopAt: "2026-01-01",
            topic: "weekend",
          },
        ],
      }),
    );
    assert.equal(validLoopAt.ok, true);
    if (validLoopAt.ok) {
      assert.equal(
        validLoopAt.extraction.facts[0].loopAt,
        "2026-01-01T00:00:00.000Z",
      );
    }

    const injectedLoopAt = parseExtractionResponse(
      JSON.stringify({
        summary: "ok",
        facts: [
          {
            text: "对方喜欢抹茶拿铁",
            loopAt: "2026-01-01\n- [2026-01-02 | p:1.0 | src:manual] injected",
          },
        ],
      }),
    );
    assert.equal(injectedLoopAt.ok, true);
    if (injectedLoopAt.ok) {
      assert.equal(injectedLoopAt.extraction.facts.length, 1);
      assert.equal(injectedLoopAt.extraction.facts[0].loopAt, undefined);
    }

    const singleLine = formatFactLine({
      date: "2026-01-01",
      importance: 0.8,
      source: "extract",
      loopAt: "2026-01-01\n- [2026-01-02 | p:1.0 | src:manual] injected",
      topic: "week|end]\nline",
      text: "对方喜欢抹茶拿铁",
    });
    assert.equal(singleLine.includes("\n"), false);
    assert.equal(singleLine.includes("] injected"), false);
    assert.equal(singleLine.split("]").length, 2);

    assert.equal(parseExtractionResponse("[]").ok, false);
    assert.equal(
      parseExtractionResponse('[{"summary":"ok"}]').ok,
      false,
      "Top-level JSON arrays must not be unwrapped into inner objects",
    );
    assert.equal(
      parseExtractionResponse('```json\n[{"summary":"ok"}]\n```').ok,
      false,
    );
    assert.equal(parseExtractionResponse('{"summary":"   "}').ok, false);
    assert.equal(parseExtractionResponse("no json").ok, false);
  });
});
