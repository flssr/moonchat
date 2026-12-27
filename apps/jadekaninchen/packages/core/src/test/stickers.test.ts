import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_STICKERS,
  builtinStickerId,
  ConversationCoordinator,
  describeStickerText,
  NoopCompanionService,
  OutboundRateLimiter,
  splitOutboundMessages,
  type ConversationRuntime,
  type ConversationType,
  type RuntimeTurnInput,
  type SendMessageInput,
  type TransportPort,
} from "../index.js";

const HAPPY = `[sticker:${builtinStickerId("01-happy")}]`;
const CHEER = `[sticker:${builtinStickerId("16-cheer")}]`;

describe("Built-in sticker names", () => {
  it("covers exactly the stickers Biz ships, with ids matching Java nameUUIDFromBytes", () => {
    const javaFile = fileURLToPath(
      new URL(
        "../../../../../../backend/mondchat-biz/src/main/java/im/mondchat/biz/service/sticker/BuiltinStickers.java",
        import.meta.url,
      ),
    );
    const shipped = [
      ...fs.readFileSync(javaFile, "utf8").matchAll(/"(\d{2}-[a-z]+)"/g),
    ].map((m) => m[1]);
    assert.deepEqual(
      BUILTIN_STICKERS.map((s) => s.asset),
      shipped,
    );
    assert.equal(
      builtinStickerId("01-happy"),
      "b1b41d59-cf3c-3c11-b6bc-6395a80ff0c0",
    );
  });

  it("names wire stickers and leaves ordinary text alone", () => {
    assert.equal(describeStickerText(HAPPY), "[表情:开心]");
    assert.equal(
      describeStickerText("[sticker:00000000-0000-4000-8000-000000000000]"),
      "[表情:自定义图片]",
    );
    assert.equal(describeStickerText(`看 ${HAPPY}`), `看 ${HAPPY}`);
  });

  it("sends each named marker as its own message and reports unknown names", () => {
    assert.deepEqual(
      splitOutboundMessages("太好了[表情:开心]\n继续【表情：加油】"),
      { chunks: ["太好了", HAPPY, "继续", CHEER], unknownStickers: [] },
    );
    assert.deepEqual(splitOutboundMessages("哈[表情:狗头]"), {
      chunks: ["哈"],
      unknownStickers: ["狗头"],
    });
  });
});

describe("Stickers through ConversationCoordinator", () => {
  it("shows the agent a named sticker, delivers its sticker reply, and logs both by name", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-stickers-"));
    try {
      const sent: string[] = [];
      const seen: string[] = [];
      let finish = () => {};
      const read = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const transport = {
        state: "LIVE",
        accountId: "100",
        displayName: "Bunny",
        sendTyping: () => true,
        async sendMessage(
          type: ConversationType,
          ref: string,
          input: SendMessageInput,
        ) {
          sent.push(input.text);
          return {
            messageId: `out${sent.length}`,
            conversationId: "c1",
            convSeq: String(sent.length + 1),
            senderId: "100",
            clientMessageId: input.clientMessageId ?? null,
            text: input.text,
            sentAt: new Date().toISOString(),
            conversationType: type,
            conversationRef: ref,
            replyTo: null,
          };
        },
        async markRead() {
          finish();
        },
      } as unknown as TransportPort;
      const runtime: ConversationRuntime = {
        type: "acp",
        async runTurn(input: RuntimeTurnInput) {
          seen.push(...input.context.messages.map((m) => m.text));
          const res = await input.tools.sendMessage({
            text: "一起努力[表情:加油]",
          });
          return {
            sentViaTool: true,
            sentCount: res.sentCount,
            silent: false,
            durationMs: 1,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };
      const coordinator = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: home,
        transport,
        runtime,
        companion: new NoopCompanionService(home),
        rateLimiter: new OutboundRateLimiter(),
        groupPolicy: { requireMentionOrReply: true },
        debounceMs: 0,
        chunkPauseMs: 0,
      });
      await coordinator.handleInboundMessage({
        messageId: "in1",
        conversationId: "c1",
        convSeq: "1",
        senderId: "200",
        clientMessageId: null,
        text: HAPPY,
        sentAt: new Date().toISOString(),
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      });
      await read;
      coordinator.stop();

      assert.deepEqual(seen, ["[表情:开心]"]);
      assert.deepEqual(sent, ["一起努力", CHEER]);
      const rawDir = path.join(home, "accounts", "acc1", "memory", "raw");
      const raw = fs
        .readdirSync(rawDir)
        .map((f) => fs.readFileSync(path.join(rawDir, f), "utf8"))
        .join("");
      assert.match(raw, /\[表情:开心\]/);
      assert.match(raw, /\[表情:加油\]/);
      assert.doesNotMatch(raw, /\[sticker:/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
