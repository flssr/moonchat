import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ConversationCoordinator,
  getAccountPaths,
  GroupGate,
  HARD_UTF16_LIMIT,
  NoopCompanionService,
  OutboundRateLimiter,
  sanitizeSegment,
  splitOutboundText,
  type ChatMessage,
  type ConversationRuntime,
  type RuntimeTurnInput,
  type TransportPort,
} from "../index.js";

function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    messageId: "m1",
    conversationId: "c1",
    convSeq: "1",
    senderId: "200",
    clientMessageId: null,
    text: "hello",
    sentAt: new Date().toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: "200",
    replyTo: null,
    ...overrides,
  };
}

describe("L2 Text Splitter (500 UTF-16 hard + 120 semantic soft)", () => {
  it("never exceeds 500 UTF-16 code units and never breaks emoji surrogate pairs", () => {
    // Each 😀 is 2 UTF-16 code units; 251 emojis = 502 UTF-16 code units.
    const text = "a" + "😀".repeat(260);
    const chunks = splitOutboundText(text, { softLimit: 500, hardLimit: 500 });
    assert.ok(chunks.length >= 2);
    for (const c of chunks) {
      assert.ok(
        c.length <= HARD_UTF16_LIMIT,
        `Chunk length ${c.length} exceeds 500`,
      );
      // Verify no lone surrogate at start or end
      const first = c.charCodeAt(0);
      const last = c.charCodeAt(c.length - 1);
      assert.ok(
        !(first >= 0xdc00 && first <= 0xdfff),
        "Starts with lone low surrogate",
      );
      assert.ok(
        !(last >= 0xd800 && last <= 0xdbff),
        "Ends with lone high surrogate",
      );
    }
    assert.equal(chunks.join(""), text);
  });

  it("soft-splits long prose on semantic sentence boundaries near 120 chars", () => {
    const text =
      "今天天气真不错，我们一起去公园散步吧。路上买两杯热拿铁，顺便聊聊周末看电影的安排。" +
      "如果你下午有空的话，三点在地铁站东口碰面怎么样？我还会带那本你一直想看的书过来。" +
      "对了，晚饭想吃拉面还是烤肉？提前告诉我一声我来订位。" +
      "明天要是降温的话记得多穿一件外套，晚上回家路上风会有点大，千万别着凉了。";
    assert.ok(text.length > 130);
    const chunks = splitOutboundText(text);
    assert.ok(chunks.length >= 2, "Expected multiple semantic chunks");
    for (const c of chunks) {
      assert.ok(c.length <= HARD_UTF16_LIMIT);
    }
    // First chunk should end cleanly on Chinese sentence punctuation
    assert.ok(
      /[。？！?!]$/.test(chunks[0]),
      `Expected clean sentence break, got: ${chunks[0]}`,
    );
  });
});

describe("L2 OutboundRateLimiter (45/min account, 14/min conversation)", () => {
  it("enforces per-conversation 14/min and per-account 45/min limits and 429 P2 freeze", () => {
    let nowMs = 10_000;
    const limiter = new OutboundRateLimiter({
      accountPerMinute: 45,
      conversationPerMinute: 14,
      now: () => nowMs,
    });

    // Conversation cap = 14
    for (let i = 0; i < 14; i += 1) {
      assert.equal(limiter.tryConsume("acc1", "dm:1", "P0").allowed, true);
    }
    const blockedConv = limiter.tryConsume("acc1", "dm:1", "P0");
    assert.equal(blockedConv.allowed, false);
    assert.equal(blockedConv.reason, "conversation_rate_limit");

    // Other conversations still consume from account cap (45 - 14 = 31 left)
    for (let c = 2; c <= 4; c += 1) {
      const count = c === 4 ? 3 : 14;
      for (let i = 0; i < count; i += 1) {
        assert.equal(limiter.tryConsume("acc1", `dm:${c}`, "P0").allowed, true);
      }
    }
    const blockedAcc = limiter.tryConsume("acc1", "dm:5", "P0");
    assert.equal(blockedAcc.allowed, false);
    assert.equal(blockedAcc.reason, "account_rate_limit");

    // After 60s full refill, freezeLowPriority blocks P2 while P0 passes.
    nowMs += 60_000;
    limiter.freezeLowPriority("acc1", 300_000);
    assert.equal(limiter.tryConsume("acc1", "dm:1", "P2").allowed, false);
    assert.equal(limiter.tryConsume("acc1", "dm:1", "P0").allowed, true);
  });
});

describe("L2 GroupGate (mention/reply default + 3-turn circuit breaker)", () => {
  it("only allows @mention or reply-to-self by default and trips cooldown after 3 consecutive replies", () => {
    let nowMs = 100_000;
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        maxConsecutiveAutoReplies: 3,
        cooldownMs: 60_000,
        ignoreSenderIds: ["999"],
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101"]),
      now: () => nowMs,
    });

    // Ordinary group chat without mention -> blocked
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "大家好",
        }),
      ).allow,
      false,
    );

    // Ignored sender or sibling managed account -> blocked even if mentioning
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          senderId: "999",
          text: "@Bunny hi",
        }),
      ).allow,
      false,
    );
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          senderId: "101",
          text: "@Bunny hi",
        }),
      ).allow,
      false,
    );

    // Mention & reply-to-self allowed for 3 turns
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "@Bunny 早上好",
        }),
      ).allow,
      true,
    );
    assert.equal(gate.recordBotReply("10").tripped, false);

    // Boundary mention check: "@BunnyRabbit" must NOT falsely trigger bot named "Bunny"!
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "@BunnyRabbit 你好",
        }),
      ).allow,
      false,
    );
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "@100999 你好",
        }),
      ).allow,
      false,
    );
    // Note: those non-trigger normal messages reset streak above; re-trigger 3 times cleanly below.
    gate.recordBotReply("10");

    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "好的",
          replyTo: { messageId: "m0", senderId: "100", text: "早安" },
        }),
      ).allow,
      true,
    );
    assert.equal(gate.recordBotReply("10").tripped, false);

    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "@100 再聊一句",
        }),
      ).allow,
      true,
    );
    assert.equal(gate.recordBotReply("10").tripped, true);

    // 4th mention during cooldown -> blocked by circuit breaker!
    const decision4 = gate.evaluate(
      makeMsg({
        conversationType: "room",
        conversationRef: "10",
        text: "@Bunny 还在吗",
      }),
    );
    assert.equal(decision4.allow, false);
    assert.equal(decision4.reason, "blocked_circuit_breaker_cooldown");

    // After cooldown expires -> allowed again.
    nowMs += 61_000;
    assert.equal(
      gate.evaluate(
        makeMsg({
          conversationType: "room",
          conversationRef: "10",
          text: "@Bunny 回来啦",
        }),
      ).allow,
      true,
    );
  });
});

describe("L2 ConversationCoordinator (echo filter, debounce batching, serial lock, no retry)", () => {
  it("filters echo, batches rapid inbound messages, serializes turns, and never retries runtime error", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-coord-"));
    try {
      const sentTexts: string[] = [];
      const typingTargets: string[] = [];
      const batchesReceived: string[][] = [];
      let activeTurns = 0;
      let maxConcurrent = 0;
      let shouldThrow = false;

      const mockTransport = {
        state: "LIVE" as const,
        accountId: "100",
        displayName: "Bunny",
        async start() {},
        async stop() {},
        async sendMessage(_type, _ref, input) {
          sentTexts.push(input.text);
          return {
            messageId: `sent_${sentTexts.length}`,
            conversationId: "c1",
            convSeq: String(100 + sentTexts.length),
            senderId: "100",
            clientMessageId: input.clientMessageId ?? null,
            text: input.text,
            sentAt: new Date().toISOString(),
            conversationType: "dm" as const,
            conversationRef: "200",
            replyTo: null,
          };
        },
        sendTyping(peer) {
          typingTargets.push(peer);
          return true;
        },
        async markRead(type, ref, readSeq) {
          return {
            conversationId: "c1",
            conversationType: type,
            conversationRef: ref,
            readSeq,
            latestSeq: readSeq,
            unreadCount: 0,
            latestMessage: null,
          };
        },
        async getHistory() {
          return [];
        },
        async getUnreadSnapshot() {
          return [];
        },
        async getMyProfile() {
          return { accountId: "100", displayName: "Bunny", avatar: null };
        },
        async getProfile(id) {
          return { accountId: id, displayName: "User", avatar: null };
        },
        async listFriends() {
          return [];
        },
        async listRooms() {
          return [];
        },
        async getRoomInfo(id) {
          return { roomId: id, name: "Room", ownerAccountId: "1" };
        },
        async getRoomMembers() {
          return [];
        },
        getCursors() {
          return {};
        },
      } satisfies TransportPort;

      const mockRuntime: ConversationRuntime = {
        type: "acp",
        async runTurn(input: RuntimeTurnInput) {
          activeTurns += 1;
          maxConcurrent = Math.max(maxConcurrent, activeTurns);
          batchesReceived.push(input.context.messages.map((m) => m.text));
          await new Promise((r) => setTimeout(r, 60));
          activeTurns -= 1;
          if (shouldThrow) {
            throw new Error("simulated ACP failure");
          }
          await input.tools.sendMessage({
            text: `reply:${input.context.messages.length}`,
          });
          return {
            sentViaTool: true,
            sentCount: 1,
            silent: false,
            durationMs: 60,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };

      const coordinator = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport: mockTransport,
        runtime: mockRuntime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: new OutboundRateLimiter(),
        groupPolicy: { requireMentionOrReply: true },
        ownAccountIds: new Set(["100", "101"]),
        debounceMs: 80,
        chunkPauseMs: 5,
        typingIntervalMs: 40,
      });

      // 1. Echo from self & own sibling account -> ignored
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "100", text: "my echo" }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "sibling echo" }),
      );
      assert.equal(coordinator.getStats().inboundFilteredEcho, 2);

      // 2. Backlog message -> logged to JSONL but NOT replied
      await coordinator.handleInboundMessage(
        makeMsg({ convSeq: "1", text: "old backlog", isBacklog: true }),
      );
      assert.equal(coordinator.getStats().inboundFilteredBacklog, 1);

      // 3. Burst of 3 rapid messages -> debounced into a SINGLE batched turn
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m2", convSeq: "2", text: "part1" }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m3", convSeq: "3", text: "part2" }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m4", convSeq: "4", text: "part3" }),
      );

      await new Promise((r) => setTimeout(r, 220));
      assert.deepEqual(batchesReceived, [["part1", "part2", "part3"]]);
      assert.deepEqual(sentTexts, ["reply:3"]);
      assert.ok(
        typingTargets.includes("200"),
        "Expected DM typing signal while runtime ran",
      );
      assert.equal(
        maxConcurrent,
        1,
        "Turns for the same conversation must be strictly serial",
      );

      // 4. Failing turn MUST NOT be retried!
      shouldThrow = true;
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m5", convSeq: "5", text: "will fail" }),
      );
      await new Promise((r) => setTimeout(r, 220));
      assert.equal(
        batchesReceived.length,
        2,
        "Runtime must be invoked only ONCE for failed turn (no retry)",
      );
      assert.equal(coordinator.getStats().turnsFailed, 1);

      coordinator.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("#1 does not deadlock queue.inFlight when transport.sendTyping throws synchronously", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-coord-typing-"));
    try {
      const turns: string[] = [];
      const throwingTransport = {
        state: "LIVE" as const,
        accountId: "100",
        displayName: "Bunny",
        async start() {},
        async stop() {},
        async sendMessage(_type, _ref, input) {
          return {
            messageId: "out1",
            conversationId: "c1",
            convSeq: "10",
            senderId: "100",
            clientMessageId: null,
            text: input.text,
            sentAt: new Date().toISOString(),
            conversationType: "dm" as const,
            conversationRef: "200",
            replyTo: null,
          };
        },
        sendTyping(): boolean {
          throw new Error("simulated sync sendTyping failure");
        },
        async markRead(type, ref, readSeq) {
          return {
            conversationId: "c1",
            conversationType: type,
            conversationRef: ref,
            readSeq,
            latestSeq: readSeq,
            unreadCount: 0,
            latestMessage: null,
          };
        },
        async getHistory() {
          return [];
        },
        async getUnreadSnapshot() {
          return [];
        },
        async getMyProfile() {
          return { accountId: "100", displayName: "Bunny", avatar: null };
        },
        async getProfile(id) {
          return { accountId: id, displayName: "User", avatar: null };
        },
        async listFriends() {
          return [];
        },
        async listRooms() {
          return [];
        },
        async getRoomInfo(id) {
          return { roomId: id, name: "Room", ownerAccountId: "1" };
        },
        async getRoomMembers() {
          return [];
        },
        getCursors() {
          return {};
        },
      } satisfies TransportPort;

      const runtime: ConversationRuntime = {
        type: "acp",
        async runTurn(input) {
          turns.push(input.context.messages.map((m) => m.text).join(","));
          return {
            sentViaTool: false,
            sentCount: 0,
            silent: true,
            durationMs: 5,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };

      const coordinator = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport: throwingTransport,
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: new OutboundRateLimiter(),
        groupPolicy: { requireMentionOrReply: true },
        debounceMs: 20,
        chunkPauseMs: 0,
      });

      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m1", convSeq: "1", text: "first" }),
      );
      await new Promise((r) => setTimeout(r, 80));
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m2", convSeq: "2", text: "second" }),
      );
      await new Promise((r) => setTimeout(r, 80));

      assert.deepEqual(
        turns,
        ["first", "second"],
        "Queue must remain healthy after sendTyping throws",
      );
      coordinator.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("N1 preserves GroupGate circuit breaker across syncIdentity, S4 reuses idempotency key per turn, and S6 rejects instead of truncating", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-coord-s4s6n1-"));
    try {
      const sentClientIds: string[] = [];
      let callCount = 0;

      const transport = {
        state: "LIVE" as const,
        accountId: "100",
        displayName: "小",
        async start() {},
        async stop() {},
        async sendMessage(_type, _ref, input) {
          callCount += 1;
          sentClientIds.push(input.clientMessageId ?? "");
          return {
            messageId: `m_${callCount}`,
            conversationId: "c1",
            convSeq: String(callCount),
            senderId: "100",
            clientMessageId: input.clientMessageId ?? null,
            text: input.text,
            sentAt: new Date().toISOString(),
            conversationType: "dm" as const,
            conversationRef: "200",
            replyTo: null,
          };
        },
        sendTyping() {
          return true;
        },
        async markRead(type, ref, readSeq) {
          return {
            conversationId: "c1",
            conversationType: type,
            conversationRef: ref,
            readSeq,
            latestSeq: readSeq,
            unreadCount: 0,
            latestMessage: null,
          };
        },
        async getHistory() {
          return [];
        },
        async getUnreadSnapshot() {
          return [];
        },
        async getMyProfile() {
          return { accountId: "100", displayName: "小", avatar: null };
        },
        async getProfile(id) {
          return { accountId: id, displayName: "U", avatar: null };
        },
        async listFriends() {
          return [];
        },
        async listRooms() {
          return [];
        },
        async getRoomInfo(id) {
          return { roomId: id, name: "R", ownerAccountId: "1" };
        },
        async getRoomMembers() {
          return [];
        },
        getCursors() {
          return {};
        },
      } satisfies TransportPort;

      // S4: Calling sendMessage twice with identical text in same turn sends only once (deduped by idempotency key)
      const runtime: ConversationRuntime = {
        type: "acp",
        async runTurn(input) {
          await input.tools.sendMessage({ text: "同一句话" });
          await input.tools.sendMessage({ text: "同一句话" });
          return {
            sentViaTool: true,
            sentCount: 1,
            silent: false,
            durationMs: 5,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };

      // Exhausted limiter (cap=1) to verify S6 throws instead of silently truncating multi-chunk message!
      const limiter = new OutboundRateLimiter({
        accountPerMinute: 10,
        conversationPerMinute: 10,
      });
      const coordinator = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport,
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: limiter,
        groupPolicy: {
          requireMentionOrReply: true,
          maxConsecutiveAutoReplies: 2,
        },
        debounceMs: 10,
        chunkPauseMs: 0,
        rateLimitMaxWaitMs: 20,
      });

      // N1: trigger room reply, then call syncIdentity -> consecutiveAutoReplies MUST survive!
      await coordinator.handleInboundMessage(
        makeMsg({
          conversationType: "room",
          conversationRef: "88",
          text: "@小 嗨",
        }),
      );
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        1,
      );
      coordinator.syncIdentity("100", "小");
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        1,
        "syncIdentity must not wipe GroupGate",
      );
      // S4: identical retry within same turn sent only once!
      assert.equal(sentClientIds.length, 1);

      // S6: Exhaust conversation bucket and try sending a 2-chunk P0 message -> MUST reject, NOT silently truncate!
      const tinyLimiter = new OutboundRateLimiter({
        accountPerMinute: 1,
        conversationPerMinute: 1,
      });
      const coord2 = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport,
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: tinyLimiter,
        groupPolicy: { requireMentionOrReply: true },
        debounceMs: 10,
        chunkPauseMs: 0,
        rateLimitMaxWaitMs: 30,
      });
      const twoChunkText =
        "第一段内容。".repeat(25) + "\n\n" + "第二段内容。".repeat(25);
      await assert.rejects(
        () => coord2.sendOutbound("dm:200", twoChunkText, { priority: "P0" }),
        /Outbound rate limit exhausted/,
      );
      coordinator.stop();
      coord2.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("(c) enforces single-call total send budget across multi-chunk sends before MCP bridge timeout and supports idempotent retry", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-coord-budget-"));
    try {
      const sentTexts: string[] = [];
      let msgSeq = 0;

      const transport = {
        state: "LIVE" as const,
        accountId: "100",
        displayName: "Bunny",
        async start() {},
        async stop() {},
        async sendMessage(_type, _ref, input) {
          msgSeq += 1;
          sentTexts.push(input.text);
          return {
            messageId: `bm_${msgSeq}`,
            conversationId: "c1",
            convSeq: String(msgSeq),
            senderId: "100",
            clientMessageId: input.clientMessageId ?? null,
            text: input.text,
            sentAt: new Date().toISOString(),
            conversationType: "dm" as const,
            conversationRef: "200",
            replyTo: null,
          };
        },
        sendTyping() {
          return true;
        },
        async markRead(type, ref, readSeq) {
          return {
            conversationId: "c1",
            conversationType: type,
            conversationRef: ref,
            readSeq,
            latestSeq: readSeq,
            unreadCount: 0,
            latestMessage: null,
          };
        },
        async getHistory() {
          return [];
        },
        async getUnreadSnapshot() {
          return [];
        },
        async getMyProfile() {
          return { accountId: "100", displayName: "Bunny", avatar: null };
        },
        async getProfile(id) {
          return { accountId: id, displayName: "U", avatar: null };
        },
        async listFriends() {
          return [];
        },
        async listRooms() {
          return [];
        },
        async getRoomInfo(id) {
          return { roomId: id, name: "R", ownerAccountId: "1" };
        },
        async getRoomMembers() {
          return [];
        },
        getCursors() {
          return {};
        },
      } satisfies TransportPort;

      const runtime: ConversationRuntime = {
        type: "acp",
        async runTurn() {
          return {
            sentViaTool: false,
            sentCount: 0,
            silent: true,
            durationMs: 1,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };

      // 1-token bucket + 65s per-chunk wait, but total call budget is clamped to 120ms!
      const tinyLimiter = new OutboundRateLimiter({
        accountPerMinute: 1,
        conversationPerMinute: 1,
      });
      const coord = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport,
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: tinyLimiter,
        groupPolicy: { requireMentionOrReply: true },
        debounceMs: 10,
        chunkPauseMs: 0,
        rateLimitMaxWaitMs: 65_000,
        sendTotalBudgetMs: 120,
      });

      const multiChunkText =
        "第一段内容。".repeat(25) + "\n\n" + "第二段内容。".repeat(25);
      const expectedChunks = splitOutboundText(multiChunkText).length;
      assert.ok(expectedChunks >= 2);
      const sentInTurnKeys = new Map<string, string>();
      const startedAt = Date.now();
      await assert.rejects(
        () =>
          coord.sendOutbound("dm:200", multiChunkText, {
            priority: "P0",
            turnId: "turn-budget-1",
            sentInTurnKeys,
          }),
        /Outbound send total budget \(120ms\) exceeded.*retryable/,
      );
      const elapsedMs = Date.now() - startedAt;
      assert.ok(
        elapsedMs < 1500,
        `Expected fast abort within total budget, took ${elapsedMs}ms`,
      );
      assert.equal(
        sentTexts.length,
        1,
        "Chunk 1 succeeded before chunk 2 hit total budget",
      );
      assert.equal(
        sentInTurnKeys.size,
        1,
        "Chunk 1 idempotency key recorded for safe same-turn retry",
      );

      // Retry with a fresh limiter & the same turnId/sentInTurnKeys -> chunk 1 skipped, only remaining chunks sent!
      const coordRetry = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport,
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: new OutboundRateLimiter({
          accountPerMinute: 10,
          conversationPerMinute: 10,
        }),
        groupPolicy: { requireMentionOrReply: true },
        debounceMs: 10,
        chunkPauseMs: 0,
        sendTotalBudgetMs: 120_000,
      });
      const retryRes = await coordRetry.sendOutbound("dm:200", multiChunkText, {
        priority: "P0",
        turnId: "turn-budget-1",
        sentInTurnKeys,
      });
      assert.equal(retryRes.sentCount, expectedChunks);
      assert.equal(
        sentTexts.length,
        expectedChunks,
        "Chunk 1 must NOT be duplicated on retry",
      );

      coord.stop();
      coordRetry.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Storage Path Traversal Guard (#2)", () => {
  it("blocks dot segments and ensures all account/workspace/raw paths stay strictly inside homeDir", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-paths-"));
    try {
      assert.throws(() => sanitizeSegment(".."), /Invalid path segment/);
      assert.throws(() => sanitizeSegment("."), /Invalid path segment/);
      assert.throws(() => sanitizeSegment("   "), /Invalid path segment/);
      assert.throws(() => sanitizeSegment("../../../"), /Unsafe path segment/);
      assert.throws(
        () => getAccountPaths(tmpHome, ".."),
        /Invalid path segment/,
      );

      // Even tricky mixed traversal inputs get neutralized and verified inside homeDir
      const acc = getAccountPaths(tmpHome, "acc..1");
      assert.ok(
        path.resolve(acc.root).startsWith(path.resolve(tmpHome, "accounts")),
      );
      assert.equal(acc.root.includes(".."), false);

      const ws = acc.workspaceDirFor("dm:../../evil");
      assert.ok(path.resolve(ws).startsWith(path.resolve(acc.workspacesDir)));
      assert.equal(ws.includes(".."), false);

      const raw = acc.rawFileFor("dm:../../evil");
      assert.ok(path.resolve(raw).startsWith(path.resolve(acc.rawDir)));
      assert.equal(raw.includes(".."), false);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
