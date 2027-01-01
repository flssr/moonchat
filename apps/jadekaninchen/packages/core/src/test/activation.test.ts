import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ConversationCoordinator,
  type ChatMessage,
  type ConversationRuntime,
  type RuntimeTurnInput,
  type TransportPort,
  type TurnSuccessOutcome,
} from "@jadekaninchen/core";
import { NoopCompanionService } from "../companion/noop-companion.js";
import { OutboundRateLimiter } from "../orchestration/rate-limiter.js";
import {
  recordFirstReply,
  readActivation,
} from "../storage/activation-store.js";

function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    messageId: "m1",
    conversationId: "c1",
    convSeq: "1",
    senderId: "300",
    clientMessageId: null,
    text: "hello",
    sentAt: new Date().toISOString(),
    unreadDelta: 1,
    conversationType: "dm",
    conversationRef: "300",
    replyTo: null,
    ...overrides,
  };
}

function makeTransport(sent: string[]): TransportPort {
  return {
    state: "LIVE",
    accountId: "100",
    displayName: "Bunny",
    async start() {},
    async stop() {},
    async sendMessage(_type, _ref, input) {
      sent.push(input.text);
      return {
        messageId: `sent_${sent.length}`,
        conversationId: "c1",
        convSeq: String(100 + sent.length),
        senderId: "100",
        clientMessageId: input.clientMessageId ?? null,
        text: input.text,
        sentAt: new Date().toISOString(),
        conversationType: "dm",
        conversationRef: "300",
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
    async getProfile() {
      return { accountId: "300", displayName: "User", avatar: null };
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 4000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("ConversationCoordinator activation stats and outcomes", () => {
  it("counts only accepted inbound, exposes pending/in-flight, and reports send outcome", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-activation-coord-"),
    );
    try {
      const sent: string[] = [];
      const outcomes: Array<TurnSuccessOutcome | undefined> = [];
      let turnStarted = false;
      const gate = deferred();
      const runtime: ConversationRuntime = {
        type: "acp",
        async runTurn(input: RuntimeTurnInput) {
          if (!input.context.isProactive) {
            turnStarted = true;
            await gate.promise;
          }
          await input.tools.sendMessage({ text: "first chunk" });
          await input.tools.sendMessage({ text: "second chunk" });
          return {
            sentViaTool: true,
            sentCount: 2,
            silent: false,
            durationMs: 5,
          };
        },
        async resetConversation() {},
        async shutdown() {},
      };
      const coordinator = new ConversationCoordinator({
        accountId: "acc1",
        homeDir: tmpDir,
        transport: makeTransport(sent),
        runtime,
        companion: new NoopCompanionService(tmpDir),
        rateLimiter: new OutboundRateLimiter(),
        groupPolicy: { requireMentionOrReply: true },
        ownAccountIds: new Set(["100", "200"]),
        aiToAiPolicy: { enabled: false },
        debounceMs: 120,
        chunkPauseMs: 0,
        typingIntervalMs: 50,
        onTurnSuccess: (_convKey, outcome) => {
          outcomes.push(outcome);
        },
      });

      // Echo, backlog, unmentioned room message, and disabled AI-to-AI guard do not count as accepted.
      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "e1", senderId: "100", text: "self echo" }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "b1",
          convSeq: "2",
          text: "backlog",
          isBacklog: true,
        }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "g1",
          conversationType: "room",
          conversationRef: "88",
          text: "not mentioned",
        }),
      );
      await coordinator.handleInboundMessage(
        makeMsg({
          messageId: "a1",
          convSeq: "3",
          senderId: "200",
          text: "peer ai",
        }),
      );
      let stats = coordinator.getStats();
      assert.equal(stats.inboundAccepted, 0);
      assert.equal(stats.pendingInbound, 0);
      assert.equal(stats.turnsInFlight, 0);
      assert.equal(stats.turnsExecuted, 0);
      assert.equal(stats.inboundFilteredEcho, 1);
      assert.equal(stats.inboundFilteredBacklog, 1);
      assert.equal(stats.inboundFilteredGroupGate, 1);
      assert.equal(stats.inboundFilteredAiToAiGuard, 1);

      await coordinator.handleInboundMessage(
        makeMsg({ messageId: "m1", convSeq: "4", text: "ping" }),
      );
      stats = coordinator.getStats();
      assert.equal(stats.inboundReceived, 5);
      assert.equal(stats.inboundAccepted, 1);
      assert.equal(stats.pendingInbound, 1);
      assert.equal(stats.turnsInFlight, 0);

      await waitFor(() => turnStarted);
      stats = coordinator.getStats();
      assert.equal(stats.pendingInbound, 0);
      assert.equal(stats.turnsInFlight, 1);
      gate.resolve();
      await waitFor(() => outcomes.length === 1);
      assert.deepEqual(outcomes[0], { sentCount: 2, viaTool: true });
      stats = coordinator.getStats();
      assert.equal(stats.turnsExecuted, 1);
      assert.equal(stats.outboundSent, 2);
      assert.equal(stats.replyOutboundSent, 2);
      assert.equal(stats.pendingInbound, 0);
      assert.equal(stats.turnsInFlight, 0);
      assert.deepEqual(sent, ["first chunk", "second chunk"]);

      const proactive = await coordinator.triggerProactiveTurn({
        convKey: "dm:300",
        priority: "P1",
        promptHint: "check in",
      });
      assert.equal(proactive.sentCount, 2);
      assert.equal(outcomes.length, 2);
      assert.deepEqual(outcomes[1], {
        sentCount: 2,
        viaTool: true,
        proactive: true,
      });
      stats = coordinator.getStats();
      assert.equal(stats.outboundSent, 4);
      assert.equal(stats.replyOutboundSent, 2);
      coordinator.stop();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("persists only the first reply fact and tolerates corrupt files", () => {
    const tmpHome = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-activation-store-"),
    );
    try {
      assert.equal(readActivation(tmpHome, "acc1").firstReplyAt, null);
      const first = recordFirstReply(tmpHome, "acc1", {
        at: "2027-01-02T01:00:00.000Z",
        conversationKey: "dm:300",
        viaTool: true,
      });
      assert.equal(first.firstReplyAt, "2027-01-02T01:00:00.000Z");
      const second = recordFirstReply(tmpHome, "acc1", {
        at: "2027-01-02T02:00:00.000Z",
        conversationKey: "dm:400",
        viaTool: false,
      });
      assert.equal(second.firstReplyAt, "2027-01-02T01:00:00.000Z");
      assert.equal(second.firstReplyConversationKey, "dm:300");
      const file = path.join(tmpHome, "accounts", "acc1", "activation.json");
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
        string,
        unknown
      >;
      assert.equal(parsed.firstReplyAt, "2027-01-02T01:00:00.000Z");
      assert.equal("text" in parsed, false);

      fs.writeFileSync(file, "{broken", "utf8");
      assert.equal(readActivation(tmpHome, "acc1").firstReplyAt, null);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
