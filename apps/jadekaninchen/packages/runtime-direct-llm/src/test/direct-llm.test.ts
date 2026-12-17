import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import type { TurnContext } from "@jadekaninchen/core";
import { DirectLlmAdapter } from "../index.js";

function makeContext(text: string): TurnContext {
  return {
    accountId: "acc1",
    selfDisplayName: "Bunny",
    conversationKey: "dm:200",
    conversationType: "dm",
    conversationRef: "200",
    messages: [
      {
        messageId: "m1",
        conversationId: "c1",
        convSeq: "1",
        senderId: "200",
        clientMessageId: null,
        text,
        sentAt: new Date().toISOString(),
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

describe("L4 DirectLlmAdapter (ConversationRuntime + BackgroundLlmPort)", () => {
  it("handles mondchat_send tool call, <silence/> sentinel, and BackgroundLlmPort.complete()", async () => {
    let mode: "tool" | "silence" | "complete" = "tool";
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        if (mode === "tool") {
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: "call_1",
                        type: "function",
                        function: {
                          name: "mondchat_send",
                          arguments: JSON.stringify({
                            text: "Direct-LLM 你好！",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }
        if (mode === "silence") {
          res.end(
            JSON.stringify({
              choices: [
                { message: { role: "assistant", content: "<silence/>" } },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: '{"summary":"ok","facts":[]}',
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        );
      });
    });

    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    const adapter = new DirectLlmAdapter({
      preset: {
        id: "test-direct",
        name: "Test Direct",
        type: "direct-llm",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: "mock-model",
      },
      apiKey: "mock-key",
    });

    try {
      const sent: string[] = [];
      const r1 = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir: ".",
        context: makeContext("hi"),
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: [],
          }),
          sendMessage: async (input) => {
            sent.push(input.text);
            return { sentCount: 1, messageIds: ["m2"] };
          },
        },
      });
      assert.equal(r1.sentViaTool, true);
      assert.deepEqual(sent, ["Direct-LLM 你好！"]);

      mode = "silence";
      const r2 = await adapter.runTurn({
        accountId: "acc1",
        conversationKey: "dm:200",
        workspaceDir: ".",
        context: makeContext("..."),
        tools: {
          getUnread: async () => ({
            conversationKey: "dm:200",
            conversationType: "dm",
            conversationRef: "200",
            messages: [],
          }),
          sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
        },
      });
      assert.equal(r2.silent, true);

      mode = "complete";
      const bg = await adapter.complete({
        messages: [{ role: "user", content: "summarize" }],
        jsonMode: true,
      });
      assert.equal(bg.text, '{"summary":"ok","facts":[]}');
      assert.equal(bg.usage?.promptTokens, 10);
    } finally {
      await adapter.shutdown();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
