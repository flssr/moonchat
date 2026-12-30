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

function createFakeTransport(): TransportPort & {
  stopCalls: number;
  emitMessage: (text: string, seq: string) => void;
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
    listFriends: async () => [],
    listRooms: async () => [],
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
});
