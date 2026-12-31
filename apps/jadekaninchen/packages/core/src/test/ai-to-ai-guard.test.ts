import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AccountManager,
  AiToAiGuard,
  ConfigStore,
  ConversationCoordinator,
  GroupGate,
  NoopCompanionService,
  OutboundRateLimiter,
  OwnSentRing,
  type ChatMessage,
  type CompanionPort,
  type ConversationRuntime,
  type RuntimeTurnInput,
  type TransportPort,
} from "../index.js";

function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    messageId: "m1",
    conversationId: "c1",
    convSeq: "1",
    senderId: "101",
    clientMessageId: null,
    text: "hello",
    sentAt: new Date().toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: "101",
    replyTo: null,
    ...overrides,
  };
}

function makeTransport(
  accountId: string,
  displayName = "Bunny",
): TransportPort {
  return {
    state: "LIVE",
    accountId,
    displayName,
    async start() {},
    async stop() {},
    async sendMessage(_type, _ref, input) {
      return {
        messageId: `sent_${Math.random().toString(36).slice(2, 8)}`,
        conversationId: "c1",
        convSeq: "99",
        senderId: accountId,
        clientMessageId: input.clientMessageId ?? null,
        text: input.text,
        sentAt: new Date().toISOString(),
        conversationType: "dm" as const,
        conversationRef: "101",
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
      return { accountId, displayName, avatar: null };
    },
    async getProfile(id) {
      return { accountId: id, displayName: id, avatar: null };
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
  };
}

function makeRuntime(turns: ChatMessage[][]): ConversationRuntime {
  return {
    type: "acp",
    async runTurn(input: RuntimeTurnInput) {
      turns.push(input.context.messages);
      await input.tools.sendMessage({
        text: `reply:${input.context.messages[0]?.text ?? ""}`,
      });
      return {
        sentViaTool: true,
        sentCount: 1,
        silent: false,
        durationMs: 1,
      };
    },
    async resetConversation() {},
    async shutdown() {},
  };
}

async function settle(ms = 60): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("AiToAiGuard pure state", () => {
  it("allows 8 consecutive DM turns then cools down for 10 minutes", () => {
    let nowMs = 1_700_000_000_000;
    const guard = new AiToAiGuard();
    assert.equal(guard.policy.dmMaxConsecutiveTurns, 8);
    assert.equal(guard.policy.dmCooldownMs, 600_000);
    assert.equal(guard.policy.dmMaxTurnsPerDay, 60);
    assert.equal(guard.policy.minReplyDelayMs, 5_000);
    for (let i = 0; i < 8; i += 1) {
      assert.equal(guard.evaluate("dm:101", nowMs).allow, true);
      guard.recordReply("dm:101", nowMs);
    }
    const blocked = guard.evaluate("dm:101", nowMs);
    assert.equal(blocked.allow, false);
    assert.equal(blocked.reason, "max_consecutive_turns");
    assert.equal(blocked.retryAt, nowMs + 600_000);
    assert.equal(guard.evaluate("dm:101", nowMs + 599_999).allow, false);
    assert.equal(guard.evaluate("dm:101", nowMs + 600_000).allow, true);
    assert.equal(
      guard.getConversationState("dm:101", nowMs + 600_000).consecutiveTurns,
      0,
    );
  });

  it("enforces a 60-turn daily cap, resets on next local day, and supports explicit reset", () => {
    const dayStart = new Date(2026, 11, 11, 10, 0, 0).getTime();
    const guard = new AiToAiGuard({
      dmMaxConsecutiveTurns: 1000,
      dmMaxTurnsPerDay: 60,
    });
    for (let i = 0; i < 60; i += 1) {
      assert.equal(guard.evaluate("dm:101", dayStart).allow, true);
      guard.recordReply("dm:101", dayStart);
    }
    const blocked = guard.evaluate("dm:101", dayStart);
    assert.equal(blocked.allow, false);
    assert.equal(blocked.reason, "daily_cap");
    const nextDay = new Date(2026, 11, 12, 0, 0, 1).getTime();
    assert.equal(guard.evaluate("dm:101", nextDay).allow, true);
    assert.equal(guard.getConversationState("dm:101", nextDay).turnsToday, 0);

    guard.recordReply("dm:101", nextDay);
    guard.resetConversation("dm:101");
    assert.equal(guard.getConversationState("dm:101", nextDay).turnsToday, 1);
  });

  it("manual takeover reset clears cooldown and streak but preserves the 60-turn daily cap", () => {
    const dayStart = new Date(2026, 11, 11, 10, 0, 0).getTime();
    const guard = new AiToAiGuard({
      dmMaxConsecutiveTurns: 2,
      dmCooldownMs: 60_000,
      dmMaxTurnsPerDay: 3,
    });
    guard.recordReply("dm:101", dayStart);
    guard.recordReply("dm:101", dayStart);
    const cooled = guard.evaluate("dm:101", dayStart);
    assert.equal(cooled.allow, false);
    assert.equal(cooled.reason, "max_consecutive_turns");

    guard.resetConversation("dm:101");
    const afterReset = guard.getConversationState("dm:101", dayStart);
    assert.equal(afterReset.turnsToday, 2);
    assert.equal(afterReset.consecutiveTurns, 0);
    assert.equal(afterReset.cooldownUntil, 0);
    assert.equal(guard.evaluate("dm:101", dayStart).allow, true);

    guard.recordReply("dm:101", dayStart);
    const capped = guard.evaluate("dm:101", dayStart);
    assert.equal(capped.allow, false);
    assert.equal(capped.reason, "daily_cap");
    assert.equal(capped.turnsToday, 3);

    guard.resetConversation("dm:101");
    assert.equal(
      guard.getConversationState("dm:101", dayStart).turnsToday,
      3,
      "manual takeover must never reset the daily quota",
    );
    assert.equal(guard.evaluate("dm:101", dayStart).reason, "daily_cap");
  });
});

describe("OwnSentRing pre-record rollback", () => {
  it("forgetClientId removes a failed send pre-record so echoes cannot linger", () => {
    const ring = new OwnSentRing();
    ring.remember(null, "client-1");
    assert.equal(ring.wasSentByUs("", "client-1"), true);
    ring.forgetClientId("client-1");
    assert.equal(ring.wasSentByUs("", "client-1"), false);
    ring.forgetClientId(null);
  });
});

describe("ConversationCoordinator true self-echo vs sibling AI (DM)", () => {
  it("filters only real self echoes, records sibling AI messages, enforces guard, and resets on manual takeover", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-a2a-coord-"));
    try {
      const recorded: ChatMessage[] = [];
      const baseCompanion = new NoopCompanionService(tmpDir);
      const companion: CompanionPort = {
        async recordInbound(accountId, convKey, message) {
          recorded.push(message);
          await baseCompanion.recordInbound(accountId, convKey, message);
        },
        recordOutbound: (accountId, convKey, message) =>
          baseCompanion.recordOutbound(accountId, convKey, message),
        buildContext: (input) => baseCompanion.buildContext(input),
      };
      const turns: ChatMessage[][] = [];
      const coordinator = new ConversationCoordinator({
        accountId: "accA",
        homeDir: tmpDir,
        transport: makeTransport("100", "Bunny"),
        runtime: makeRuntime(turns),
        companion,
        rateLimiter: new OutboundRateLimiter(),
        groupPolicy: { requireMentionOrReply: true },
        ownAccountIds: new Set(["100", "101"]),
        aiToAiPolicy: {
          dmMaxConsecutiveTurns: 2,
          dmCooldownMs: 60_000,
          dmMaxTurnsPerDay: 50,
          minReplyDelayMs: 0,
        },
        debounceMs: 1,
        chunkPauseMs: 0,
      });

      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "echo1", senderId: "100", text: "self echo" }),
      );
      assert.equal(coordinator.getStats().inboundFilteredEcho, 1);
      assert.equal(recorded.length, 0);

      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "p1",
          convSeq: "1",
          senderId: "101",
          text: "hi1",
        }),
      );
      await settle();
      assert.equal(turns.length, 1);
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0].fromPeerAgent, true);

      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "p2",
          convSeq: "2",
          senderId: "101",
          text: "hi2",
        }),
      );
      await settle();
      assert.equal(turns.length, 2);

      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "p3",
          convSeq: "3",
          senderId: "101",
          text: "hi3",
        }),
      );
      await settle();
      assert.equal(turns.length, 2, "3rd consecutive turn is paused by guard");
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);
      assert.equal(
        recorded.length,
        3,
        "paused peer message is still persisted",
      );
      assert.equal(recorded[2].fromPeerAgent, true);
      assert.ok((recorded[2].proactiveSuppressedUntil ?? 0) > Date.now());

      // Manual takeover: self message not in our send ring resets the guard.
      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "manual-human-1",
          clientMessageId: "manual-client-1",
          senderId: "100",
          text: "I am taking over",
        }),
      );
      assert.equal(coordinator.getStats().inboundFilteredEcho, 2);

      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "p4",
          convSeq: "4",
          senderId: "101",
          text: "hi4",
        }),
      );
      await settle();
      assert.equal(turns.length, 3, "guard reset allows the next peer turn");
      coordinator.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("GroupGate AI-to-AI circuit breaker", () => {
  it("prevents a 3-agent peer loop from resetting the streak and lets a human mention unlock AI cooldown", () => {
    let nowMs = 1_700_000_000_000;
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        maxConsecutiveAutoReplies: 3,
        cooldownMs: 60_000,
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101", "102"]),
      now: () => nowMs,
    });
    const roomMsg = (senderId: string, text: string) =>
      makeMsg({
        conversationType: "room",
        conversationRef: "88",
        senderId,
        text,
      });

    assert.equal(gate.evaluate(roomMsg("200", "@Bunny hello")).allow, true);
    gate.recordBotReply("88", { peerAi: false });
    assert.equal(gate.evaluate(roomMsg("101", "@Bunny hi")).allow, true);
    gate.recordBotReply("88", { peerAi: true });
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 2);

    // Non-triggered peer AI message must NOT reset the streak.
    const peerChatter = gate.evaluate(roomMsg("102", "随便聊聊"));
    assert.equal(peerChatter.allow, false);
    assert.equal(peerChatter.reason, "blocked_not_mentioned_or_reply");
    assert.equal(
      gate.getRoomState("88").consecutiveAutoReplies,
      2,
      "peer AI chatter must not reset consecutiveAutoReplies",
    );

    assert.equal(gate.evaluate(roomMsg("102", "@Bunny third")).allow, true);
    assert.equal(gate.recordBotReply("88", { peerAi: true }).tripped, true);

    const peerDuringCooldown = gate.evaluate(roomMsg("101", "@Bunny again"));
    assert.equal(peerDuringCooldown.allow, false);
    assert.equal(peerDuringCooldown.reason, "blocked_circuit_breaker_cooldown");
    const humanChatter = gate.evaluate(roomMsg("200", "闲聊"));
    assert.equal(humanChatter.allow, false);
    assert.equal(gate.getRoomState("88").cooldownUntil, nowMs + 60_000);

    // Human direct mention unlocks an AI-caused cooldown.
    const humanMention = gate.evaluate(roomMsg("200", "@Bunny 回来聊聊"));
    assert.equal(humanMention.allow, true);
    assert.equal(humanMention.reason, "allowed_mention");
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 0);
    assert.equal(gate.getRoomState("88").cooldownUntil, 0);

    // Ignored sender is still blocked even when mentioning.
    const ignoredGate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        ignoreSenderIds: ["999"],
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101"]),
    });
    assert.equal(
      ignoredGate.evaluate(roomMsg("999", "@Bunny hi")).allow,
      false,
    );
  });

  it("keeps open policy protected from peer non-trigger resets", () => {
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: false,
        maxConsecutiveAutoReplies: 2,
        cooldownMs: 60_000,
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101"]),
    });
    const roomMsg = (senderId: string, text: string) =>
      makeMsg({
        conversationType: "room",
        conversationRef: "88",
        senderId,
        text,
      });
    assert.equal(gate.evaluate(roomMsg("101", "chat")).allow, true);
    gate.recordBotReply("88", { peerAi: true });
    assert.equal(gate.evaluate(roomMsg("101", "chat2")).allow, true);
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 1);
    gate.recordBotReply("88", { peerAi: true });
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 2);
    assert.equal(
      gate.evaluate(roomMsg("101", "chat3")).reason,
      "blocked_circuit_breaker_cooldown",
    );
  });
});

describe("AccountManager ownPlatformAccountIds cleanup", () => {
  it("removes a stopped account platform ID only when no other live account uses it", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-own-ids-"));
    try {
      const store = new ConfigStore(tmpDir);
      store.addAccount({
        id: "accA",
        label: "A",
        presetId: "opencode",
        accountKey: "key-a",
      });
      store.addAccount({
        id: "accB",
        label: "B",
        presetId: "opencode",
        accountKey: "key-b",
      });
      store.addAccount({
        id: "accC",
        label: "C",
        presetId: "opencode",
        accountKey: "key-c",
      });
      const platformIds: Record<string, string> = {
        accA: "100",
        accB: "101",
        accC: "101",
      };
      const manager = new AccountManager({
        store,
        transportFactory: ({ account }) => ({
          ...makeTransport(platformIds[account.id] ?? "0", account.label),
          async start(events) {
            events.onStateChange?.("LIVE");
          },
        }),
        runtimeFactory: () => ({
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
        }),
      });
      await manager.startAccount("accA");
      await manager.startAccount("accB");
      await manager.startAccount("accC");
      const own = (manager as unknown as { ownPlatformAccountIds: Set<string> })
        .ownPlatformAccountIds;
      assert.deepEqual([...own].sort(), ["100", "101"]);

      await manager.stopAccount("accB");
      assert.deepEqual(
        [...own].sort(),
        ["100", "101"],
        "101 remains owned while accC is still live",
      );
      await manager.stopAccount("accC");
      assert.deepEqual([...own], ["100"]);
      await manager.stopAccount("accA");
      assert.equal(own.size, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
