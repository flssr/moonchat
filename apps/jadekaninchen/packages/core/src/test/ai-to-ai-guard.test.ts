import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AccountManager,
  AiToAiGuard,
  aiToAiPolicyFromGroupPolicy,
  ConfigStore,
  ConversationCoordinator,
  ConversationPeopleDirectory,
  GroupGate,
  NoopCompanionService,
  OutboundRateLimiter,
  OwnSentRing,
  type ChatMessage,
  type CompanionPort,
  type ConversationCoordinatorOptions,
  type ConversationRuntime,
  type RoomMemberItem,
  type RuntimeTurnInput,
  type TransportPort,
  type TurnContext,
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
  it("hot-updates policy while preserving counters and blocks at once when disabled", () => {
    const nowMs = new Date(2026, 11, 11, 10, 0, 0).getTime();
    const guard = new AiToAiGuard({
      maxConsecutiveTurns: 5,
      maxTurnsPerDay: 10,
    });
    guard.recordReply("room:88", nowMs);
    guard.recordReply("room:88", nowMs);
    guard.updatePolicy({ maxConsecutiveTurns: 2, maxTurnsPerDay: 2 });
    const state = guard.getConversationState("room:88", nowMs);
    assert.equal(state.consecutiveTurns, 2);
    assert.equal(state.turnsToday, 2);
    assert.equal(guard.evaluate("room:88", nowMs).reason, "daily_cap");

    guard.updatePolicy({ maxTurnsPerDay: 10, maxConsecutiveTurns: 5 });
    guard.updatePolicy({ enabled: false });
    assert.equal(guard.isEnabled(), false);
    assert.equal(guard.evaluate("room:88", nowMs).reason, "disabled");
    assert.equal(guard.remainingTurns("room:88", nowMs), 0);
    assert.equal(guard.getConversationState("room:88", nowMs).turnsToday, 2);

    guard.updatePolicy({ enabled: true });
    assert.equal(guard.evaluate("room:88", nowMs).allow, true);
    assert.equal(guard.remainingTurns("room:88", nowMs), 3);
  });

  it("allows 8 consecutive DM turns then cools down for 10 minutes", () => {
    let nowMs = 1_700_000_000_000;
    const guard = new AiToAiGuard();
    assert.equal(guard.policy.maxConsecutiveTurns, 8);
    assert.equal(guard.policy.cooldownMs, 600_000);
    assert.equal(guard.policy.maxTurnsPerDay, 60);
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
      maxConsecutiveTurns: 1000,
      maxTurnsPerDay: 60,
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
      maxConsecutiveTurns: 2,
      cooldownMs: 60_000,
      maxTurnsPerDay: 3,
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
          maxConsecutiveTurns: 2,
          cooldownMs: 60_000,
          maxTurnsPerDay: 50,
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

describe("Sibling AIs in a room", () => {
  const roomMsg = (senderId: string, text: string, extra = {}) =>
    makeMsg({
      conversationType: "room",
      conversationRef: "88",
      senderId,
      text,
      ...extra,
    });

  it("lets a peer AI address this account by name without an @, but not a person or an ignored sender", () => {
    const gate = new GroupGate({
      policy: { requireMentionOrReply: true, ignoreSenderIds: ["102"] },
      selfAccountId: "100",
      selfDisplayName: "大白龙",
      ownAccountIds: new Set(["100", "101", "102"]),
    });
    const reason = (senderId: string, text: string) =>
      gate.evaluate(roomMsg(senderId, text)).reason;
    assert.equal(
      reason("101", "行啊 大白龙你好 在干嘛"),
      "allowed_named_by_peer_ai",
    );
    assert.equal(reason("101", "@大白龙 你好"), "allowed_mention");
    assert.equal(reason("101", "随便聊聊"), "blocked_not_mentioned_or_reply");
    assert.equal(reason("200", "大白龙你好"), "blocked_not_mentioned_or_reply");
    assert.equal(reason("102", "@大白龙 你好"), "blocked_ignored_sender");
  });

  it("does not let peer chatter reset the breaker that protects against unknown bots", () => {
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        maxConsecutiveAutoReplies: 2,
        cooldownMs: 60_000,
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101"]),
    });
    gate.recordBotReply("88");
    gate.evaluate(roomMsg("101", "随便聊聊"));
    assert.equal(gate.recordBotReply("88").tripped, true);
    for (const text of ["@Bunny hi", "Bunny hi"]) {
      assert.equal(
        gate.evaluate(roomMsg("101", text)).reason,
        "blocked_circuit_breaker_cooldown",
      );
    }
  });

  it("stops at the owner's limit, starts again after a person spoke, and passes names, overheard lines and the remaining replies", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-a2a-room-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const runtime = makeRuntime(turns);
    const transport = makeTransport("100", "大白龙");
    transport.getRoomMembers = async () =>
      [
        ["100", "大白龙"],
        ["101", "鱼小玖"],
        ["200", "Regen"],
      ].map(([accountId, displayName]) => ({
        accountId,
        displayName,
        avatar: null,
        isFriend: true,
        joinedAt: "",
      }));
    const coordinator = new ConversationCoordinator({
      accountId: "accA",
      homeDir: tmpDir,
      transport,
      runtime: {
        ...runtime,
        runTurn: (input) => {
          contexts.push(input.context);
          return runtime.runTurn(input);
        },
      },
      companion: new NoopCompanionService(tmpDir),
      rateLimiter: new OutboundRateLimiter(),
      groupPolicy: { requireMentionOrReply: true, aiChatMaxTurns: 2 },
      ownAccountIds: new Set(["100", "101", "102"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "大白龙" },
        { accountId: "101", displayName: "鱼小玖" },
        { accountId: "102", displayName: "不在群里" },
      ],
      aiToAiPolicy: { minReplyDelayMs: 0 },
      debounceMs: 1,
      chunkPauseMs: 0,
    });
    let n = 0;
    const say = async (senderId: string, text: string) => {
      n += 1;
      await coordinator.handleInboundMessage(
        roomMsg(senderId, text, { messageId: `r${n}`, convSeq: String(n) }),
      );
      await settle();
    };
    try {
      await say("200", "今天好冷");
      await say("101", "大白龙你在干嘛");
      await say("101", "@大白龙 然后呢");
      await say("101", "@大白龙 还在吗");
      assert.equal(
        turns.length,
        2,
        "the third reply in a row is over the limit",
      );
      assert.deepEqual(contexts[0].people, {
        names: { "101": "鱼小玖", "200": "Regen" },
        aiPeerIds: ["101"],
        aiTurnsLeft: 2,
      });
      assert.deepEqual(
        contexts[0].overheard?.map((m) => m.text),
        ["今天好冷"],
      );
      assert.equal(contexts[1].people?.aiTurnsLeft, 1);

      await say("200", "你们继续");
      await say("101", "@大白龙 好");
      assert.equal(turns.length, 3);
      assert.deepEqual(
        contexts[2].overheard?.map((m) => m.text),
        ["@大白龙 还在吗", "你们继续"],
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("switches off in rooms and DMs, and ignores broken limits", () => {
    const off = new AiToAiGuard(
      aiToAiPolicyFromGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: false,
      }),
    );
    assert.equal(off.evaluate("room:88", 0).reason, "disabled");
    assert.equal(off.remainingTurns("room:88", 0), 0);
    const broken = aiToAiPolicyFromGroupPolicy({
      requireMentionOrReply: true,
      aiChatMaxTurns: 0,
      aiChatMaxPerDay: Number.NaN,
    });
    assert.equal(broken.maxConsecutiveTurns, 8);
    assert.equal(broken.maxTurnsPerDay, 60);
  });

  it("knows which AI a person named first and survives a failing member list", async () => {
    const people = new ConversationPeopleDirectory(
      {
        accountId: "100",
        getRoomMembers: async () => {
          throw new Error("offline");
        },
      },
      () => [
        { accountId: "100", displayName: "大白龙" },
        { accountId: "101", displayName: "鱼小玖" },
        { accountId: "102", displayName: "BunnyA" },
      ],
    );
    assert.equal(people.peersNamedBefore("@鱼小玖 @大白龙 聊聊", "大白龙"), 1);
    assert.equal(people.peersNamedBefore("@大白龙 @鱼小玖 聊聊", "大白龙"), 0);
    // Case-insensitive bounded matching plus account-id mentions and prefix collisions.
    const bunny = new ConversationPeopleDirectory(
      {
        accountId: "100",
        getRoomMembers: async () => {
          throw new Error("offline");
        },
      },
      () => [
        { accountId: "100", displayName: "Bunny" },
        { accountId: "101", displayName: "BunnyA" },
        { accountId: "102", displayName: "Cat" },
      ],
    );
    assert.equal(bunny.peersNamedBefore("@BunnyA @Bunny 聊聊", "Bunny"), 1);
    assert.equal(bunny.peersNamedBefore("@bunnya @bunny 聊聊", "BUNNY"), 1);
    assert.equal(bunny.peersNamedBefore("@Bunny @BunnyA", "Bunny"), 0);
    assert.equal(bunny.peersNamedBefore("@101 @Bunny", "Bunny"), 1);
    assert.equal(bunny.peersNamedBefore("@BunnyA @100", "Bunny"), 1);
    assert.equal(bunny.peersNamedBefore("@102 @BunnyA @Bunny", "Bunny"), 2);
    const seen = await people.describe("room", "88", [roomMsg("101", "x")], 5);
    assert.deepEqual(seen.aiPeerIds, ["101"]);
  });

  it("backs off only after a real member fetch failure and marks members unknown", async () => {
    let calls = 0;
    const people = new ConversationPeopleDirectory(
      {
        accountId: "100",
        getRoomMembers: async () => {
          calls += 1;
          throw new Error("offline");
        },
      },
      () => [],
      () => Date.now(),
      15,
    );
    await people.ensureRoomMembers("88");
    await people.ensureRoomMembers("88");
    assert.equal(calls, 1, "real failure is cached behind the retry backoff");
    assert.equal(people.isRoomMembersLoaded("88"), false);
    assert.equal(people.isConfirmedHuman("88", "200"), false);
    assert.equal(people.isKnownAgent("88", "200"), false);
  });

  it("times out only the waiter, dedups concurrent loads, and fills the cache in background", async () => {
    let calls = 0;
    const people = new ConversationPeopleDirectory(
      {
        accountId: "100",
        getRoomMembers: async () => {
          calls += 1;
          await new Promise((resolve) => setTimeout(resolve, 45));
          return [
            {
              accountId: "100",
              displayName: "本机AI",
              avatar: null,
              isFriend: true,
              joinedAt: "",
              type: "human",
            },
            {
              accountId: "200",
              displayName: "跨机AI",
              avatar: null,
              isFriend: true,
              joinedAt: "",
              type: "agent",
            },
          ];
        },
      },
      () => [],
      () => Date.now(),
      15,
    );
    const keepAlive = setTimeout(() => {}, 120);
    try {
      await Promise.all([
        people.ensureRoomMembers("88"),
        people.ensureRoomMembers("88"),
      ]);
      assert.equal(calls, 1, "concurrent prewarm calls share one fetch");
      assert.equal(people.isRoomMembersLoaded("88"), false);
      assert.equal(people.isKnownAgent("88", "200"), false);
      await new Promise((resolve) => setTimeout(resolve, 70));
      assert.equal(calls, 1);
      assert.equal(people.isRoomMembersLoaded("88"), true);
      assert.equal(people.isKnownAgent("88", "200"), true);
      assert.equal(people.isConfirmedHuman("88", "200"), false);
      assert.equal(people.isConfirmedHuman("88", "100"), true);
      await people.ensureRoomMembers("88");
      assert.equal(calls, 1);
    } finally {
      clearTimeout(keepAlive);
    }
  });

  it("never resets a GroupGate circuit breaker for an unconfirmed sender", () => {
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        maxConsecutiveAutoReplies: 3,
        cooldownMs: 60_000,
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["100", "101"]),
      isConfirmedHuman: (_roomId, accountId) => accountId === "300",
      now: () => 1_000,
    });
    gate.recordBotReply("88");
    gate.recordBotReply("88");
    assert.equal(gate.evaluate(roomMsg("200", "hello")).allow, false);
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 2);
    assert.equal(gate.evaluate(roomMsg("300", "hello")).allow, false);
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 0);
  });

  it("requires boundaries for name-only peer addressing and matches cleaned display names", () => {
    const reason = (selfDisplayName: string, text: string) =>
      new GroupGate({
        policy: { requireMentionOrReply: true },
        selfAccountId: "100",
        selfDisplayName,
        ownAccountIds: new Set(["100", "101"]),
      }).evaluate(roomMsg("101", text)).reason;
    assert.equal(
      reason("小白", "小玉米真好吃"),
      "blocked_not_mentioned_or_reply",
    );
    assert.equal(reason("小白", "小白你好"), "allowed_named_by_peer_ai");
    assert.equal(
      reason("小白", "行啊 小白你好 在干嘛"),
      "allowed_named_by_peer_ai",
    );
    assert.equal(
      reason("AI", "said again email"),
      "blocked_not_mentioned_or_reply",
    );
    assert.equal(reason("AI", "AI hi"), "allowed_named_by_peer_ai");
    assert.equal(reason("AI", "hi, AI!"), "allowed_named_by_peer_ai");
    assert.equal(
      reason("Bunny", "BunnyRabbit"),
      "blocked_not_mentioned_or_reply",
    );
    assert.equal(reason("Bunny", "Bunny hi"), "allowed_named_by_peer_ai");
    assert.equal(reason("Re[gen]", "@Re gen 你好"), "allowed_mention");
  });

  it("hot-updates group policy without resetting circuit state or ignoring overrides", () => {
    let nowMs = 100_000;
    const gate = new GroupGate({
      policy: {
        requireMentionOrReply: true,
        maxConsecutiveAutoReplies: 3,
        cooldownMs: 60_000,
      },
      selfAccountId: "100",
      selfDisplayName: "Bunny",
      ownAccountIds: new Set(["101"]),
      now: () => nowMs,
    });
    gate.recordBotReply("88");
    gate.recordBotReply("88");
    gate.updatePolicy({
      requireMentionOrReply: false,
      maxConsecutiveAutoReplies: 5,
      cooldownMs: 60_000,
    });
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 2);
    assert.equal(gate.recordBotReply("88").tripped, false);
    assert.equal(gate.getRoomState("88").consecutiveAutoReplies, 3);
    gate.updatePolicy({
      requireMentionOrReply: false,
      maxConsecutiveAutoReplies: 5,
      cooldownMs: 60_000,
    });
    assert.equal(
      gate.evaluate(roomMsg("200", "hello")).reason,
      "allowed_open_policy",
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

describe("Room AI hardening", () => {
  const roomMsg = (
    senderId: string,
    text: string,
    extra: Partial<ChatMessage> = {},
  ) =>
    makeMsg({
      conversationType: "room",
      conversationRef: "88",
      senderId,
      text,
      ...extra,
    });
  const member = (
    accountId: string,
    displayName: string,
    type?: "human" | "agent",
  ): RoomMemberItem => ({
    accountId,
    displayName,
    avatar: null,
    isFriend: true,
    joinedAt: "",
    ...(type ? { type } : {}),
  });
  const silentRuntime = (
    onTurn: (input: RuntimeTurnInput) => void = () => {},
  ): ConversationRuntime => ({
    type: "acp",
    async runTurn(input) {
      onTurn(input);
      return { sentViaTool: false, sentCount: 0, silent: true, durationMs: 1 };
    },
    async resetConversation() {},
    async shutdown() {},
  });
  const withContexts = (
    onTurn: (input: RuntimeTurnInput) => void,
    turns: ChatMessage[][] = [],
  ): ConversationRuntime => {
    const base = makeRuntime(turns);
    return {
      ...base,
      runTurn: (input) => {
        onTurn(input);
        return base.runTurn(input);
      },
    };
  };
  const coordinatorWith = (
    tmpDir: string,
    options: Partial<ConversationCoordinatorOptions> = {},
  ) =>
    new ConversationCoordinator({
      accountId: "accA",
      homeDir: tmpDir,
      transport: makeTransport("100", "Bunny"),
      runtime: silentRuntime(),
      companion: new NoopCompanionService(tmpDir),
      rateLimiter: new OutboundRateLimiter(),
      groupPolicy: { requireMentionOrReply: true },
      aiToAiPolicy: { minReplyDelayMs: 0, mentionStaggerMs: 0 },
      debounceMs: 1,
      chunkPauseMs: 0,
      ...options,
    });

  it("hot-applies coordinator groupPolicy to an already running conversation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-policy-hot-"));
    const turns: ChatMessage[][] = [];
    const coordinator = coordinatorWith(tmpDir, {
      runtime: makeRuntime(turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxTurns: 5,
      },
      ownAccountIds: new Set(["100", "101"]),
    });
    try {
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "hi1", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 1);
      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: false,
        aiChatMaxTurns: 5,
      });
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "hi2", convSeq: "2" }),
      );
      await settle();
      assert.equal(turns.length, 1);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);

      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxTurns: 1,
      });
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "hi3", convSeq: "3" }),
      );
      await settle();
      assert.equal(
        turns.length,
        1,
        "existing reply count is kept and the new max turns cap applies immediately",
      );
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 2);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps a later stagger deadline for the third AI when an earlier peer replies", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-stagger3-"));
    const startTimes: number[] = [];
    let t0 = 0;
    const coordinator = coordinatorWith(tmpDir, {
      accountId: "accC",
      transport: makeTransport("100", "C"),
      runtime: silentRuntime(() => startTimes.push(Date.now() - t0)),
      ownAccountIds: new Set(["100", "101", "102"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "C" },
        { accountId: "101", displayName: "A" },
        { accountId: "102", displayName: "B" },
      ],
      aiToAiPolicy: { minReplyDelayMs: 5, mentionStaggerMs: 80 },
      debounceMs: 5,
    });
    try {
      t0 = Date.now();
      await coordinator.handleInboundMessage(
        roomMsg("200", "@A @B @C 聊聊", { messageId: "h1", convSeq: "1" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      await coordinator.handleInboundMessage(
        roomMsg("101", "@C 我先说", { messageId: "p1", convSeq: "2" }),
      );
      const deadline = Date.now() + 600;
      while (startTimes.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(startTimes.length, 1);
      assert.ok(
        startTimes[0] >= 110,
        `expected C to keep ~160ms stagger, drained after ${startTimes[0]}ms`,
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("records mixed human and peer batches in AiToAiGuard and still counts the breaker", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-mixed-batch-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "Bunny");
    transport.getRoomMembers = async () => [
      member("100", "Bunny"),
      member("101", "PeerAI"),
      member("200", "Human"),
    ];
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "Bunny" },
        { accountId: "101", displayName: "PeerAI" },
      ],
      debounceMs: 30,
    });
    const send = (senderId: string, text: string, seq: string) =>
      coordinator.handleInboundMessage(
        roomMsg(senderId, text, { messageId: `m${seq}`, convSeq: seq }),
      );
    try {
      await send("200", "@Bunny 你好", "1");
      await send("101", "@Bunny 接着聊", "2");
      await settle(120);
      assert.equal(turns.length, 1);
      assert.equal(contexts[0].messages.length, 2);
      assert.equal(contexts[0].people?.aiTurnsLeft, 8);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        1,
      );

      await send("101", "@Bunny 继续", "3");
      await settle(120);
      assert.equal(turns.length, 2);
      assert.equal(
        contexts[1].people?.aiTurnsLeft,
        7,
        "the mixed human+peer batch consumed one AiToAiGuard reply",
      );
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        1,
        "a pure peer AI room reply must not consume the GroupGate breaker",
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("suppresses proactive AI targets when aiChatEnabled is off but still allows human DMs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-proactive-ai-"));
    const turns: string[] = [];
    const transport = makeTransport("100", "Bunny");
    transport.getRoomMembers = async (roomId) => {
      const aiMembers = [
        member("100", "Bunny", "agent"),
        member("101", "PeerAI", "agent"),
      ];
      return roomId === "88"
        ? aiMembers
        : [...aiMembers, member("300", "Human", "human")];
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: silentRuntime((input) => turns.push(input.conversationKey)),
      groupPolicy: { requireMentionOrReply: true, aiChatEnabled: false },
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "Bunny" },
        { accountId: "101", displayName: "PeerAI" },
      ],
    });
    try {
      const blockedAi = await coordinator.triggerProactiveTurn({
        convKey: "dm:101",
        priority: "P2",
        promptHint: "say hi",
      });
      assert.deepEqual(blockedAi, {
        sentCount: 0,
        skippedBusy: false,
        skippedSuppressed: true,
      });
      const allowedHuman = await coordinator.triggerProactiveTurn({
        convKey: "dm:200",
        priority: "P2",
        promptHint: "say hi",
      });
      assert.equal(allowedHuman.skippedBusy, false);
      assert.equal(allowedHuman.skippedSuppressed, undefined);
      assert.deepEqual(turns, ["dm:200"]);

      const blockedRoom = await coordinator.triggerProactiveTurn({
        convKey: "room:88",
        priority: "P2",
        promptHint: "say hi",
      });
      assert.deepEqual(blockedRoom, {
        sentCount: 0,
        skippedBusy: false,
        skippedSuppressed: true,
      });
      const allowedRoom = await coordinator.triggerProactiveTurn({
        convKey: "room:89",
        priority: "P2",
        promptHint: "say hi",
      });
      assert.equal(allowedRoom.skippedBusy, false);
      assert.deepEqual(turns, ["dm:200", "room:89"]);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("suppresses proactive AI targets when AiToAiGuard has no turns left", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-proactive-cap-"));
    const turns: ChatMessage[][] = [];
    const coordinator = coordinatorWith(tmpDir, {
      runtime: makeRuntime(turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatMaxTurns: 1,
        aiChatMaxPerDay: 50,
      },
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "Bunny" },
        { accountId: "101", displayName: "PeerAI" },
      ],
    });
    try {
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "hi", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 1);
      const res = await coordinator.triggerProactiveTurn({
        convKey: "dm:101",
        priority: "P2",
        promptHint: "say hi",
      });
      assert.deepEqual(res, {
        sentCount: 0,
        skippedBusy: false,
        skippedSuppressed: true,
      });
      assert.equal(turns.length, 1);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("lets a real human mention the bot when aiChatEnabled is off and members are unloaded", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-members-off-"));
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => {
      throw new Error("offline");
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: makeRuntime(turns),
      groupPolicy: { requireMentionOrReply: true, aiChatEnabled: false },
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("300", "@本机AI 你好", { messageId: "h1", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 1);
      assert.equal(coordinator.getStats().outboundSent, 1);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 0);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not grant name-only peer addressing to unknown room senders when members are unloaded", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-members-named-"));
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => {
      throw new Error("offline");
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: makeRuntime(turns),
      groupPolicy: { requireMentionOrReply: true, aiChatEnabled: true },
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("300", "本机AI你好", { messageId: "n1", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 0);
      assert.equal(coordinator.getStats().inboundFilteredGroupGate, 1);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        0,
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps unknown room senders out of guard accounting and bounds them with the GroupGate breaker", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-unknown-guard-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => {
      throw new Error("offline");
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxTurns: 2,
        aiChatMaxPerDay: 50,
      },
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "本机AI" },
        { accountId: "101", displayName: "同伴AI" },
      ],
    });
    let seq = 0;
    const send = async (senderId: string, text: string) => {
      seq += 1;
      await coordinator.handleInboundMessage(
        roomMsg(senderId, text, {
          messageId: `u${seq}`,
          convSeq: String(seq),
        }),
      );
      await settle();
    };
    try {
      await send("101", "@本机AI 一");
      assert.equal(turns.length, 1);
      assert.equal(contexts[0].people?.aiTurnsLeft, 2);
      await send("300", "@本机AI 二");
      assert.equal(turns.length, 2);
      assert.equal(
        contexts[1].people?.aiTurnsLeft,
        1,
        "unknown sender must not reset or consume AiToAiGuard",
      );
      await send("101", "@本机AI 三");
      assert.equal(turns.length, 3);
      assert.equal(contexts[2].people?.aiTurnsLeft, 1);
      await send("101", "@本机AI 四");
      assert.equal(turns.length, 3);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);
      await send("300", "@本机AI 五");
      assert.equal(turns.length, 4);
      assert.equal(contexts[3].people?.aiTurnsLeft, 0);
      await send("300", "随便聊聊");
      assert.equal(turns.length, 4);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        2,
      );
      await send("101", "@本机AI 六");
      assert.equal(turns.length, 4);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 2);
      await send("300", "@本机AI 七");
      assert.equal(turns.length, 5);
      await send("300", "@本机AI 八");
      assert.equal(turns.length, 5);
      assert.equal(coordinator.getStats().inboundFilteredGroupGate, 2);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        3,
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("re-checks AiToAiGuard for queued DM peer messages when aiChatEnabled turns off", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-dm-drain-"));
    const turns: ChatMessage[][] = [];
    const coordinator = coordinatorWith(tmpDir, {
      runtime: makeRuntime(turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxPerDay: 1,
      },
      ownAccountIds: new Set(["100", "101"]),
      debounceMs: 40,
    });
    try {
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "queued", convSeq: "1" }),
      );
      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: false,
        aiChatMaxPerDay: 1,
      });
      await settle(120);
      assert.equal(turns.length, 0);
      assert.equal(coordinator.getStats().turnsExecuted, 0);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);

      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxPerDay: 1,
      });
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "101", text: "next", convSeq: "2" }),
      );
      await settle(120);
      assert.equal(turns.length, 1, "no guarded reply was counted while off");
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("counts drain-filtered room peer messages and moves them into overhear", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-room-drain-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "Bunny");
    transport.getRoomMembers = async () => [
      member("100", "Bunny", "human"),
      member("200", "Human", "human"),
    ];
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "Bunny" },
        { accountId: "101", displayName: "PeerAI" },
      ],
      debounceMs: 40,
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("101", "@Bunny queued peer", {
          messageId: "q1",
          convSeq: "1",
        }),
      );
      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: false,
      });
      await settle(120);
      assert.equal(turns.length, 0);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);

      await coordinator.handleInboundMessage(
        roomMsg("200", "@Bunny next", { messageId: "q2", convSeq: "2" }),
      );
      await settle(120);
      assert.equal(turns.length, 1);
      assert.deepEqual(
        contexts[0].overheard?.map((m) => m.text),
        ["@Bunny queued peer"],
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("refreshes a loaded room when a missing sender speaks and promotes a new agent", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-new-agent-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    let calls = 0;
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => {
      calls += 1;
      return calls === 1
        ? [member("100", "本机AI", "human"), member("300", "真人", "human")]
        : [
            member("100", "本机AI", "human"),
            member("300", "真人", "human"),
            member("200", "跨机AI", "agent"),
          ];
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatMaxTurns: 2,
        aiChatMaxPerDay: 50,
      },
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("300", "@本机AI 初始化", { messageId: "n1", convSeq: "1" }),
      );
      await settle();
      assert.equal(calls, 1);
      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 新来的", { messageId: "n2", convSeq: "2" }),
      );
      await settle();
      assert.equal(calls, 2);
      assert.equal(turns.length, 2);
      assert.ok(contexts[1].people?.aiPeerIds.includes("200"));
      assert.equal(contexts[1].people?.aiTurnsLeft, 2);
      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 再聊", { messageId: "n3", convSeq: "3" }),
      );
      await settle();
      assert.equal(turns.length, 3);
      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 第三次", { messageId: "n4", convSeq: "4" }),
      );
      await settle();
      assert.equal(
        turns.length,
        3,
        "refreshed agent must enter the AiToAiGuard limit",
      );
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("treats a missing sender as unknown when the targeted member refresh fails", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-new-unknown-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    let calls = 0;
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => {
      calls += 1;
      if (calls === 1) {
        return [
          member("100", "本机AI", "human"),
          member("101", "同伴AI", "agent"),
          member("300", "真人", "human"),
        ];
      }
      throw new Error("refresh offline");
    };
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatMaxTurns: 2,
        aiChatMaxPerDay: 50,
      },
      ownAccountIds: new Set(["100", "101"]),
      managedAccounts: () => [
        { accountId: "100", displayName: "本机AI" },
        { accountId: "101", displayName: "同伴AI" },
      ],
    });
    let seq = 0;
    const send = async (senderId: string, text: string) => {
      seq += 1;
      await coordinator.handleInboundMessage(
        roomMsg(senderId, text, { messageId: `m${seq}`, convSeq: String(seq) }),
      );
      await settle();
    };
    try {
      await send("300", "@本机AI 初始化");
      await send("101", "@本机AI 一");
      assert.equal(turns.length, 2);
      assert.equal(contexts[1].people?.aiTurnsLeft, 2);
      await send("200", "hello");
      assert.equal(calls, 2);
      assert.equal(turns.length, 2);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        1,
        "failed refresh unknown sender must not reset the breaker",
      );
      await send("101", "@本机AI 二");
      assert.equal(turns.length, 3);
      assert.equal(
        contexts[2].people?.aiTurnsLeft,
        1,
        "failed refresh unknown sender must not reset guard counters",
      );
      await send("101", "@本机AI 三");
      assert.equal(turns.length, 3);
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("counts cross-machine agent members in peersNamedBefore and staggers them", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-cross-stagger-"));
    const startTimes: number[] = [];
    let t0 = 0;
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => [
      member("100", "本机AI", "human"),
      member("200", "跨机AI", "agent"),
      member("300", "真人", "human"),
    ];
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: silentRuntime(() => startTimes.push(Date.now() - t0)),
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
      aiToAiPolicy: { minReplyDelayMs: 5, mentionStaggerMs: 80 },
      debounceMs: 5,
    });
    try {
      t0 = Date.now();
      await coordinator.handleInboundMessage(
        roomMsg("300", "@跨机AI @本机AI 聊聊", {
          messageId: "x1",
          convSeq: "1",
        }),
      );
      const deadline = Date.now() + 600;
      while (startTimes.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(startTimes.length, 1);
      assert.ok(
        startTimes[0] >= 60,
        `expected ~80ms cross-AI stagger, drained after ${startTimes[0]}ms`,
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("applies AiToAiGuard to known cross-machine AI DMs and labels them as AI", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-cross-dm-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => [
      member("100", "本机AI", "human"),
      member("200", "跨机AI", "agent"),
      member("300", "真人", "human"),
    ];
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      groupPolicy: { requireMentionOrReply: true, aiChatEnabled: false },
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 先说一句", { messageId: "r1", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 0);
      await coordinator.handleInboundMessage(
        makeMsg({ senderId: "200", conversationRef: "200", text: "dm hi" }),
      );
      await settle();
      assert.equal(turns.length, 0, "disabled AI chat blocks known AI DMs");
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 2);

      coordinator.updateGroupPolicy({
        requireMentionOrReply: true,
        aiChatEnabled: true,
        aiChatMaxTurns: 1,
        aiChatMaxPerDay: 50,
      });
      await coordinator.handleInboundMessage(
        makeMsg({
          senderId: "200",
          conversationRef: "200",
          text: "dm again",
          convSeq: "2",
        }),
      );
      await settle();
      assert.equal(turns.length, 1);
      assert.equal(contexts[0].people?.names["200"], "跨机AI");
      assert.ok(contexts[0].people?.aiPeerIds.includes("200"));
      await coordinator.handleInboundMessage(
        makeMsg({
          senderId: "200",
          conversationRef: "200",
          text: "dm third",
          convSeq: "3",
        }),
      );
      await settle();
      assert.equal(turns.length, 1);
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("recognizes cross-machine agent members from a cold room cache and never resets local guard streaks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-cross-ai-"));
    const contexts: TurnContext[] = [];
    const turns: ChatMessage[][] = [];
    const transport = makeTransport("100", "本机AI");
    transport.getRoomMembers = async () => [
      member("100", "本机AI", "human"),
      member("200", "跨机AI", "agent"),
      member("300", "真人", "human"),
    ];
    const coordinator = coordinatorWith(tmpDir, {
      transport,
      runtime: withContexts((input) => contexts.push(input.context), turns),
      groupPolicy: {
        requireMentionOrReply: true,
        aiChatMaxTurns: 2,
        aiChatMaxPerDay: 50,
      },
      ownAccountIds: new Set(["100"]),
      managedAccounts: () => [{ accountId: "100", displayName: "本机AI" }],
    });
    try {
      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 你好", { messageId: "c1", convSeq: "1" }),
      );
      await settle();
      assert.equal(turns.length, 1);
      assert.equal(contexts[0].people?.names["200"], "跨机AI");
      assert.ok(contexts[0].people?.aiPeerIds.includes("200"));
      assert.equal(contexts[0].people?.aiTurnsLeft, 2);

      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 再来", { messageId: "c2", convSeq: "2" }),
      );
      await settle();
      assert.equal(turns.length, 2);
      assert.equal(contexts[1].people?.aiTurnsLeft, 1);

      await coordinator.handleInboundMessage(
        roomMsg("200", "@本机AI 还在吗", { messageId: "c3", convSeq: "3" }),
      );
      await settle();
      assert.equal(
        turns.length,
        2,
        "cross-machine AI messages must not reset the local guard streak",
      );
      assert.equal(coordinator.getStats().inboundFilteredAiToAiGuard, 1);
      assert.equal(
        coordinator.getGroupGateState("88").consecutiveAutoReplies,
        0,
      );
    } finally {
      coordinator.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
