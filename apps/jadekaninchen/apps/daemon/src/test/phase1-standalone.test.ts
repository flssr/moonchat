import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { JadekaninchenDaemon } from "../daemon.js";
import { MockMondChatServer } from "./mock-mondchat.js";

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 8000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Phase 1 E2E: Standalone Direct-LLM Companion (Zero ACP CLI)", () => {
  it("runs full companion loop (mood + memory remember/edit/recall + Direct-LLM reply + Control API) with no ACP installed", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-p1-standalone-"));
    const mockMondChat = new MockMondChatServer();
    const { apiBase } = await mockMondChat.start();

    // Local mock OpenAI-compatible server calling mondchat_remember + mondchat_send
    const llmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    {
                      id: "tc_mem",
                      type: "function",
                      function: {
                        name: "mondchat_remember",
                        arguments: JSON.stringify({
                          fact: "对方最爱吃草莓蛋糕",
                          topic: "food",
                        }),
                      },
                    },
                    {
                      id: "tc_send",
                      type: "function",
                      function: {
                        name: "mondchat_send",
                        arguments: JSON.stringify({
                          text: "记住啦，你最爱吃草莓蛋糕！",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 40 },
          }),
        );
      });
    });
    await new Promise<void>((r) => llmServer.listen(0, "127.0.0.1", r));
    const llmPort = (llmServer.address() as AddressInfo).port;

    const daemon = new JadekaninchenDaemon({
      homeDir: tmpHome,
      host: "127.0.0.1",
      port: 0,
      autoStartAccounts: false,
      writePidFile: false,
      companionEnabled: true,
      proactiveTickMs: 0,
    });
    const ctrl = await daemon.start();

    try {
      daemon.store.upsertPreset({
        id: "standalone-llm",
        name: "Standalone Mock LLM",
        type: "direct-llm",
        baseUrl: `http://127.0.0.1:${llmPort}/v1`,
        model: "mock-companion",
      });
      daemon.store.addAccount({
        id: "bunny-p1",
        label: "陪伴小兔",
        apiBase,
        presetId: "standalone-llm",
        accountKey: mockMondChat.validAccountKey,
        llmApiKey: "mock-llm-key",
        debounceMs: 60,
        chunkPauseMs: 5,
      });

      await daemon.accountManager.startAccount("bunny-p1");
      await waitFor(
        () =>
          daemon.accountManager.getAccountStatus("bunny-p1")?.syncState ===
          "LIVE",
      );

      // Warm inbound DM -> boosts mood + triggers Direct-LLM -> remembers fact + replies!
      mockMondChat.injectIncomingMessage({
        type: "dm",
        ref: "100000077",
        senderId: "100000077",
        text: "谢谢你小兔，记住我最爱吃草莓蛋糕！",
      });

      await waitFor(() => mockMondChat.sentByAgent.length === 1, 8000);
      assert.equal(
        mockMondChat.sentByAgent[0].text,
        "记住啦，你最爱吃草莓蛋糕！",
      );

      // Verify Control API exposes mood (> 60 baseline!), memory, manual edit, recall, cost, proactive
      const authHeaders = { "x-jk-token": ctrl.token };
      const moodData = (await (
        await fetch(`${ctrl.url}/api/accounts/bunny-p1/mood`, {
          headers: authHeaders,
        })
      ).json()) as {
        mood: { value: number; level: string };
      };
      assert.ok(
        moodData.mood.value > 60,
        `Expected mood > 60 after warm message, got ${moodData.mood.value}`,
      );

      const recall1 = (await (
        await fetch(
          `${ctrl.url}/api/accounts/bunny-p1/memory/${encodeURIComponent("dm:100000077")}/recall?q=${encodeURIComponent("草莓蛋糕")}`,
          { headers: authHeaders },
        )
      ).json()) as { snippets: Array<{ text: string }> };
      assert.ok(recall1.snippets.some((s) => s.text.includes("草莓蛋糕")));

      // Edit MEMORY.md via Control API PUT -> immediately recalled via FTS5!
      const memBefore = (await (
        await fetch(
          `${ctrl.url}/api/accounts/bunny-p1/memory/${encodeURIComponent("dm:100000077")}`,
          {
            headers: authHeaders,
          },
        )
      ).json()) as { memoryMd: string };
      await fetch(
        `${ctrl.url}/api/accounts/bunny-p1/memory/${encodeURIComponent("dm:100000077")}`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-jk-token": ctrl.token,
          },
          body: JSON.stringify({
            memoryMd: `${memBefore.memoryMd}\n- 周日早上九点去爬山\n`,
          }),
        },
      );
      const recall2 = (await (
        await fetch(
          `${ctrl.url}/api/accounts/bunny-p1/memory/${encodeURIComponent("dm:100000077")}/recall?q=${encodeURIComponent("爬山")}`,
          { headers: authHeaders },
        )
      ).json()) as { snippets: Array<{ text: string }> };
      assert.ok(recall2.snippets.some((s) => s.text.includes("爬山")));

      const costRes = await fetch(`${ctrl.url}/api/accounts/bunny-p1/cost`, {
        headers: authHeaders,
      });
      assert.equal(costRes.status, 200);
      const proactiveRes = await fetch(
        `${ctrl.url}/api/accounts/bunny-p1/proactive`,
        { headers: authHeaders },
      );
      assert.equal(proactiveRes.status, 200);

      // Verify multilingual sample personas API and language-switch behavior on new vs existing accounts
      const samplesRes = (await (
        await fetch(`${ctrl.url}/api/personas/samples`, {
          headers: authHeaders,
        })
      ).json()) as { samples: Record<string, { content: string }> };
      assert.deepEqual(Object.keys(samplesRes.samples).sort(), [
        "de",
        "en",
        "ja",
        "zh",
      ]);

      // Account 1 created with locale 'zh'
      const createZh = await fetch(`${ctrl.url}/api/accounts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": ctrl.token,
        },
        body: JSON.stringify({
          id: "acc-locale-zh",
          label: "ZH Account",
          presetId: "direct-llm",
          accountKey: "key_zh",
          locale: "zh",
          autoStart: false,
        }),
      });
      assert.equal(createZh.status, 201);

      // Switch global language to German; existing account keeps zh, new account gets de
      await fetch(`${ctrl.url}/api/config`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-jk-token": ctrl.token,
        },
        body: JSON.stringify({ language: "de" }),
      });

      const createDe = await fetch(`${ctrl.url}/api/accounts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-jk-token": ctrl.token,
        },
        body: JSON.stringify({
          id: "acc-locale-de",
          label: "DE Account",
          presetId: "direct-llm",
          accountKey: "key_de",
          autoStart: false,
        }),
      });
      assert.equal(createDe.status, 201);

      const zhPersona = (await (
        await fetch(`${ctrl.url}/api/accounts/acc-locale-zh/personas/default`, {
          headers: authHeaders,
        })
      ).json()) as { persona: { content: string } };
      const dePersona = (await (
        await fetch(`${ctrl.url}/api/accounts/acc-locale-de/personas/default`, {
          headers: authHeaders,
        })
      ).json()) as { persona: { content: string } };

      assert.equal(zhPersona.persona.content, samplesRes.samples.zh.content);
      assert.equal(dePersona.persona.content, samplesRes.samples.de.content);
    } finally {
      await daemon.stop();
      await mockMondChat.stop();
      await new Promise<void>((r) => llmServer.close(() => r()));
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    }
  });
});
