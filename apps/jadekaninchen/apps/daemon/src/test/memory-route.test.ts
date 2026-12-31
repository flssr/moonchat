import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { BackgroundLlmPort, ChatMessage } from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";

function makeMsg(seq: number, conv = "alice", text = "对话内容"): ChatMessage {
  return {
    messageId: `m_${conv}_${seq}`,
    conversationId: `c_${conv}`,
    convSeq: String(seq),
    senderId: conv,
    clientMessageId: null,
    text: `${text} ${seq}`,
    sentAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: conv,
    replyTo: null,
  };
}

describe("Memory HTTP routes (/api/accounts/:id/memory/*)", () => {
  it("checks auth/404 idempotent 200/429/502 and returns latest files", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mem-route-"));
    let mode: "ok" | "throw" | "invalid" = "ok";
    const provider: BackgroundLlmPort = {
      async complete() {
        if (mode === "throw") throw new Error("provider unreachable");
        if (mode === "invalid") return { text: "not-json" };
        return {
          text: JSON.stringify({
            summary: "HTTP路由摘要",
            facts: [{ text: "对方喜欢喝乌龙茶", importance: 0.8 }],
            reminders: [],
          }),
        };
      },
    };
    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      backgroundLlmProvider: () => provider,
    });
    const control = await daemon.start();
    try {
      daemon.store.addAccount({
        id: "acc1",
        label: "Acc One",
        apiBase: "http://127.0.0.1:9",
        presetId: "opencode",
        accountKey: "key",
      });
      const memory = daemon.companion!.memory;
      for (let i = 1; i <= 5; i += 1) {
        memory.appendInbound("acc1", "dm:alice", makeMsg(i, "alice"));
        memory.appendInbound("acc1", "dm:bob", makeMsg(i, "bob"));
      }
      const headers = {
        "content-type": "application/json",
        "x-jk-token": control.token,
      };

      const unauth = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:alice/summarize`,
        { method: "POST", body: "{}" },
      );
      assert.equal(unauth.status, 401);

      const missingAccount = await fetch(
        `${control.url}/api/accounts/nope/memory/dm:alice/summarize`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(missingAccount.status, 404);
      const missingList = await fetch(
        `${control.url}/api/accounts/nope/memory`,
        { headers },
      );
      assert.equal(missingList.status, 404);

      const okRes = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:alice/summarize`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as {
        ok: boolean;
        result: { status: string; throughSeq: number; compacted: boolean };
        files: { summaryMd: string; memoryMd: string };
      };
      assert.equal(okBody.ok, true);
      assert.equal(okBody.result.status, "compacted");
      assert.equal(okBody.result.compacted, true);
      assert.equal(okBody.result.throughSeq, 5);
      assert.match(okBody.files.summaryMd, /HTTP路由摘要/);
      assert.match(okBody.files.memoryMd, /乌龙茶/);

      const repeatRes = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:alice/summarize`,
        { method: "POST", headers, body: JSON.stringify({ force: true }) },
      );
      assert.equal(repeatRes.status, 200);
      const repeatBody = (await repeatRes.json()) as {
        ok: boolean;
        result: { status: string; compacted: boolean };
      };
      assert.equal(repeatBody.ok, true);
      assert.equal(repeatBody.result.status, "skipped_empty");
      assert.equal(repeatBody.result.compacted, false);

      // 502 on LLM failure without touching summary.md.
      mode = "throw";
      const failedRes = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:bob/summarize`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(failedRes.status, 502);
      const failedBody = (await failedRes.json()) as {
        ok: boolean;
        result: { status: string };
        error: string;
        humanError: unknown;
      };
      assert.equal(failedBody.ok, false);
      assert.equal(failedBody.result.status, "failed_llm");
      assert.match(failedBody.error, /provider unreachable/);
      assert.ok(failedBody.humanError);
      assert.equal(memory.readEditableFiles("acc1", "dm:bob").summaryMd, "");

      // 502 on invalid model output.
      mode = "invalid";
      const invalidRes = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:bob/summarize`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(invalidRes.status, 502);
      const invalidBody = (await invalidRes.json()) as {
        result: { status: string };
      };
      assert.equal(invalidBody.result.status, "failed_parse");
      assert.equal(memory.readEditableFiles("acc1", "dm:bob").summaryMd, "");

      // 429 when daily budget/call cap is exhausted.
      mode = "ok";
      const nowLocal = new Date(Date.now() + 8 * 3_600_000)
        .toISOString()
        .slice(0, 10);
      const costFile = path.join(
        tmpHome,
        "accounts",
        "acc1",
        "cost-usage.json",
      );
      fs.writeFileSync(
        costFile,
        JSON.stringify({
          date: nowLocal,
          calls: 999,
          promptTokens: 0,
          completionTokens: 0,
          spentUsd: 0,
          byScope: {},
        }),
        "utf8",
      );
      const budgetRes = await fetch(
        `${control.url}/api/accounts/acc1/memory/dm:bob/summarize`,
        { method: "POST", headers, body: "{}" },
      );
      assert.equal(budgetRes.status, 429);
      const budgetBody = (await budgetRes.json()) as {
        result: { status: string };
        cost: { dailyCallCap: number; calls: number };
      };
      assert.equal(budgetBody.result.status, "failed_budget");
      assert.equal(budgetBody.cost.calls, 999);
      assert.ok(budgetBody.cost.dailyCallCap > 0);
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
