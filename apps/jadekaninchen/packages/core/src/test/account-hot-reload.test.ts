import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AccountManager,
  ConfigStore,
  type ConversationRuntime,
  type TransportEvents,
  type TransportPort,
} from "../index.js";

function createFakeTransport(options?: {
  friends?: Array<{ peerAccountId: string; displayName: string }>;
  rooms?: Array<{ roomId: string; name: string }>;
}): TransportPort & {
  stopCalls: number;
  emitMessage: (text: string, seq: string) => void;
  emitError: (err: Error) => void;
  emitRateLimited: (retryAfterMs: number) => void;
  emitState: (state: TransportPort["state"]) => void;
} {
  let events: TransportEvents = {};
  let currentState: TransportPort["state"] = "DISCONNECTED";
  return {
    stopCalls: 0,
    emitMessage(text: string, seq: string) {
      events.onMessage?.({
        messageId: `in-${seq}`,
        conversationId: "c1",
        convSeq: seq,
        senderId: "200",
        clientMessageId: null,
        text,
        sentAt: new Date().toISOString(),
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      });
    },
    emitError(err: Error) {
      events.onError?.(err);
    },
    emitRateLimited(retryAfterMs: number) {
      events.onRateLimited?.(retryAfterMs);
    },
    emitState(state: TransportPort["state"]) {
      currentState = state;
      events.onStateChange?.(state);
    },
    get state() {
      return currentState;
    },
    accountId: "100",
    displayName: "Bunny",
    async start(ev) {
      events = ev;
      currentState = "LIVE";
      events.onStateChange?.("LIVE");
    },
    async stop() {
      this.stopCalls += 1;
      currentState = "DISCONNECTED";
    },
    async sendMessage(_type, _ref, input) {
      return {
        messageId: "m1",
        conversationId: "c1",
        convSeq: "1",
        senderId: "100",
        clientMessageId: input.clientMessageId ?? null,
        text: input.text,
        sentAt: new Date().toISOString(),
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      };
    },
    sendTyping: () => true,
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
    getHistory: async () => [],
    getUnreadSnapshot: async () => [],
    getMyProfile: async () => ({
      accountId: "100",
      displayName: "Bunny",
      avatar: null,
    }),
    getProfile: async (id) => ({
      accountId: id,
      displayName: "User",
      avatar: null,
    }),
    listFriends: async () =>
      (options?.friends ?? []).map((f) => ({
        peerAccountId: f.peerAccountId,
        displayName: f.displayName,
        avatar: null,
        status: "accepted",
        incoming: false,
        requestedAt: new Date().toISOString(),
      })),
    listRooms: async () =>
      (options?.rooms ?? []).map((r) => ({
        roomId: r.roomId,
        name: r.name,
        ownerAccountId: "1",
      })),
    getRoomInfo: async (id) => ({
      roomId: id,
      name: "Room",
      ownerAccountId: "1",
    }),
    getRoomMembers: async () => [],
    getCursors: () => ({
      "dm:200": {
        conversationId: "c1",
        conversationType: "dm",
        conversationRef: "200",
        lastAppliedSeq: "1",
        lastReadSeq: "1",
        latestSeq: "1",
        unreadCount: 0,
        lastSnapshotAt: new Date().toISOString(),
      },
    }),
  };
}

describe("AccountManager hot runtime reload", () => {
  it("swaps runtime without disconnecting transport, resets sessions, and rolls back atomically on failure", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-hot-reload-"));
    try {
      const store = new ConfigStore(tmpHome);
      store.addAccount({
        id: "acc1",
        label: "Bunny",
        presetId: "opencode",
        accountKey: "secret-key",
      });

      const transport = createFakeTransport();
      const shutdownLog: string[] = [];
      let failCodex = false;

      const manager = new AccountManager({
        store,
        transportFactory: () => transport,
        runtimeFactory: ({ preset }) => {
          if (failCodex && preset.id === "codex") {
            throw new Error("Simulated codex init failure");
          }
          const runtime: ConversationRuntime = {
            type: preset.brand === "codex" ? "codex-app-server" : "acp",
            brand: preset.brand,
            async runTurn() {
              return {
                sentViaTool: false,
                sentCount: 0,
                silent: true,
                durationMs: 1,
                runtimeSessionId: `sid-${preset.id}`,
              };
            },
            async resetConversation() {},
            getSessionId: () => `sid-${preset.id}`,
            async shutdown() {
              shutdownLog.push(preset.id);
            },
          };
          return runtime;
        },
      });

      await manager.startAccount("acc1");
      assert.equal(manager.getAccountStatus("acc1")?.harnessBrand, "opencode");
      assert.equal(manager.getAccountStatus("acc1")?.syncState, "LIVE");

      // Switch to DSH while running -> transport stays LIVE, old runtime shut down!
      store.updateAccount("acc1", { presetId: "dsh" });
      const res = await manager.reloadAccountRuntime("acc1");
      assert.equal(res.runtimeReloaded, true);
      assert.equal(res.resetSessions, 1);
      assert.equal(transport.stopCalls, 0);
      assert.equal(manager.getAccountStatus("acc1")?.syncState, "LIVE");
      assert.equal(manager.getAccountStatus("acc1")?.harnessBrand, "dsh");
      assert.deepEqual(shutdownLog, ["opencode"]);

      // Attempt switch to Codex when factory throws -> atomic rollback keeps DSH active!
      failCodex = true;
      store.updateAccount("acc1", { presetId: "codex" });
      await assert.rejects(
        () => manager.reloadAccountRuntime("acc1"),
        /Simulated codex init failure/,
      );
      assert.equal(transport.stopCalls, 0);
      assert.equal(manager.getAccountStatus("acc1")?.harnessBrand, "dsh");
      assert.deepEqual(shutdownLog, ["opencode"]);

      await manager.stopAll();
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("defers old runtime shutdown until in-flight turn finishes, prevents stale session pollution, and routes next turn to new runtime", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-hot-inflight-"));
    try {
      const store = new ConfigStore(tmpHome);
      store.addAccount({
        id: "acc1",
        label: "Bunny",
        presetId: "opencode",
        accountKey: "secret-key",
        debounceMs: 0,
      });

      const transport = createFakeTransport();
      const shutdownLog: string[] = [];
      const turnLog: Array<{ presetId: string; text: string }> = [];

      let oldTurnStarted!: () => void;
      const oldTurnStartedPromise = new Promise<void>((r) => {
        oldTurnStarted = r;
      });
      let finishOldTurn!: () => void;
      const oldTurnGate = new Promise<void>((r) => {
        finishOldTurn = r;
      });
      let newTurnDone!: () => void;
      const newTurnDonePromise = new Promise<void>((r) => {
        newTurnDone = r;
      });

      const manager = new AccountManager({
        store,
        transportFactory: () => transport,
        runtimeFactory: ({ preset }) => {
          const sessions = new Map<string, string>();
          return {
            type: preset.brand === "codex" ? "codex-app-server" : "acp",
            brand: preset.brand,
            async runTurn(params) {
              const text = params.context.messages.map((m) => m.text).join(",");
              turnLog.push({ presetId: preset.id, text });
              if (preset.id === "opencode") {
                oldTurnStarted();
                await oldTurnGate;
                sessions.set(params.conversationKey, "stale-opencode-sid");
                return {
                  sentViaTool: false,
                  sentCount: 0,
                  silent: true,
                  durationMs: 10,
                  runtimeSessionId: "stale-opencode-sid",
                };
              }
              sessions.set(params.conversationKey, `fresh-${preset.id}-sid`);
              newTurnDone();
              return {
                sentViaTool: false,
                sentCount: 0,
                silent: true,
                durationMs: 1,
                runtimeSessionId: `fresh-${preset.id}-sid`,
              };
            },
            async resetConversation() {},
            getSessionId: (_accountId, convKey) =>
              sessions.get(convKey) ?? null,
            async shutdown() {
              shutdownLog.push(preset.id);
            },
          };
        },
      });

      await manager.startAccount("acc1");

      // Kick off a slow turn on the initial opencode runtime.
      transport.emitMessage("first-on-opencode", "10");
      await oldTurnStartedPromise;

      // Hot-swap to dsh while opencode turn is still in-flight.
      store.updateAccount("acc1", { presetId: "dsh" });
      const reloadRes = await manager.reloadAccountRuntime("acc1");
      assert.equal(reloadRes.runtimeReloaded, true);
      assert.equal(manager.getAccountStatus("acc1")?.harnessBrand, "dsh");
      // Old runtime MUST NOT be killed while its turn is still running.
      assert.deepEqual(shutdownLog, []);

      // Queue a follow-up message while the old turn is still draining.
      transport.emitMessage("second-on-dsh", "11");

      // Let the slow opencode turn complete.
      finishOldTurn();
      await newTurnDonePromise;
      // Allow deferred shutdown microtask to settle.
      await new Promise((r) => setImmediate(r));

      // Old runtime was cleanly shut down after its turn completed.
      assert.deepEqual(shutdownLog, ["opencode"]);
      // Both turns ran on their expected runtimes in order.
      assert.deepEqual(turnLog, [
        { presetId: "opencode", text: "first-on-opencode" },
        { presetId: "dsh", text: "second-on-dsh" },
      ]);
      // Active conversation session belongs strictly to the new runtime (no stale opencode session).
      const conv = manager
        .getConversations("acc1")
        .find((c) => c.conversationKey === "dm:200");
      assert.equal(conv?.runtimeSessionId, "fresh-dsh-sid");

      await manager.stopAll();
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("auto-clears lastError on LIVE recovery and turn success, and attaches conversation displayName", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-error-clear-"));
    try {
      const store = new ConfigStore(tmpHome);
      store.addAccount({
        id: "acc1",
        label: "Bunny",
        presetId: "opencode",
        accountKey: "secret-key",
        debounceMs: 0,
      });

      const transport = createFakeTransport({
        friends: [{ peerAccountId: "200", displayName: "Alice" }],
        rooms: [{ roomId: "88", name: "Tea Party" }],
      });
      let replyMode: "fail" | "silent" | "reply" = "fail";
      let turnDone!: () => void;
      let turnPromise = new Promise<void>((r) => {
        turnDone = r;
      });

      const manager = new AccountManager({
        store,
        transportFactory: () => transport,
        runtimeFactory: ({ preset }) => ({
          type: "acp",
          brand: preset.brand,
          async runTurn(input) {
            try {
              if (replyMode === "fail") {
                throw new Error("OpenCode CLI failed");
              }
              if (replyMode === "silent") {
                return {
                  sentViaTool: false,
                  sentCount: 0,
                  silent: true,
                  durationMs: 1,
                };
              }
              const sent = await input.tools.sendMessage({ text: "recovered" });
              return {
                sentViaTool: true,
                sentCount: sent.sentCount,
                silent: false,
                durationMs: 1,
              };
            } finally {
              turnDone();
            }
          },
          async resetConversation() {},
          async shutdown() {},
        }),
      });

      await manager.startAccount("acc1");
      await new Promise((r) => setImmediate(r));

      // Display names cached from listFriends / listRooms on LIVE transition.
      const conv = manager
        .getConversations("acc1")
        .find((c) => c.conversationKey === "dm:200");
      assert.equal(conv?.displayName, "Alice");
      assert.equal(
        manager.getConversationDisplayName("acc1", "room:88"),
        "Tea Party",
      );

      // Transport error clears automatically when transport returns to LIVE.
      transport.emitState("CONNECTING");
      transport.emitError(new Error("Dispatch WS disconnected"));
      assert.match(
        manager.getAccountStatus("acc1")?.lastError ?? "",
        /Dispatch WS/,
      );
      transport.emitState("LIVE");
      assert.equal(manager.getAccountStatus("acc1")?.lastError, null);

      // Rate-limit error clears on LIVE or successful turn.
      transport.emitRateLimited(1000);
      assert.match(manager.getAccountStatus("acc1")?.lastError ?? "", /429/);
      transport.emitState("LIVE");
      assert.equal(manager.getAccountStatus("acc1")?.lastError, null);

      // Turn error persists across LIVE transitions until a turn succeeds.
      transport.emitMessage("fail-turn", "2");
      await turnPromise;
      await new Promise((r) => setImmediate(r));
      assert.match(
        manager.getAccountStatus("acc1")?.lastError ?? "",
        /OpenCode/,
      );
      transport.emitState("LIVE");
      assert.match(
        manager.getAccountStatus("acc1")?.lastError ?? "",
        /OpenCode/,
      );

      // Silent success does not clear a previously failed turn.
      replyMode = "silent";
      turnPromise = new Promise<void>((r) => {
        turnDone = r;
      });
      transport.emitMessage("silent-turn", "3");
      await turnPromise;
      await new Promise((r) => setImmediate(r));
      assert.match(
        manager.getAccountStatus("acc1")?.lastError ?? "",
        /OpenCode/,
      );

      // A real outbound reply clears the turn error and records the first reply.
      replyMode = "reply";
      turnPromise = new Promise<void>((r) => {
        turnDone = r;
      });
      transport.emitMessage("recover-turn", "4");
      await turnPromise;
      await new Promise((r) => setImmediate(r));
      assert.equal(manager.getAccountStatus("acc1")?.lastError, null);
      assert.ok(manager.getAccountStatus("acc1")?.firstReplyAt);

      await manager.stopAll();
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it("persists firstReplyAt when the first outbound chunk succeeds before a later chunk fails", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-partial-reply-"));
    try {
      const store = new ConfigStore(tmpHome);
      store.addAccount({
        id: "acc1",
        label: "Bunny",
        presetId: "opencode",
        accountKey: "secret-key",
        debounceMs: 0,
        chunkPauseMs: 0,
      });
      const transport = createFakeTransport();
      const originalSend = transport.sendMessage.bind(transport);
      let sends = 0;
      transport.sendMessage = async (type, ref, input) => {
        sends += 1;
        if (sends === 2) throw new Error("second chunk failed");
        return originalSend(type, ref, input);
      };
      let done!: () => void;
      const turnPromise = new Promise<void>((r) => {
        done = r;
      });
      const manager = new AccountManager({
        store,
        transportFactory: () => transport,
        runtimeFactory: ({ preset }) => ({
          type: "acp",
          brand: preset.brand,
          async runTurn(input) {
            try {
              await input.tools.sendMessage({
                text: "a".repeat(501),
              });
              return {
                sentViaTool: true,
                sentCount: 1,
                silent: false,
                durationMs: 1,
              };
            } finally {
              done();
            }
          },
          async resetConversation() {},
          async shutdown() {},
        }),
      });
      await manager.startAccount("acc1");
      transport.emitMessage("hello", "1");
      await turnPromise;
      let status = manager.getAccountStatus("acc1");
      for (
        let i = 0;
        i < 50 && !(status?.firstReplyAt && status?.lastErrorSource === "turn");
        i += 1
      ) {
        await new Promise((r) => setTimeout(r, 10));
        status = manager.getAccountStatus("acc1");
      }
      assert.ok(status?.firstReplyAt);
      assert.equal(status?.lastErrorSource, "turn");
      assert.equal(status?.stats?.outboundSent, 1);
      assert.equal(status?.stats?.replyOutboundSent, 1);
      assert.match(status?.lastError ?? "", /second chunk failed/);
      await manager.stopAll();
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
