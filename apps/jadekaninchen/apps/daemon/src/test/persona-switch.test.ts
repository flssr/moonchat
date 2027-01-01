import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  ConversationKey,
  ConversationRuntime,
  RuntimeTurnInput,
  RuntimeTurnResult,
  SendMessageResult,
  SyncCursorMap,
  TransportEvents,
  TransportPort,
} from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";

interface SentRecord {
  type: "dm" | "room";
  ref: string;
  text: string;
}

interface HarnessOptions {
  cursors?: SyncCursorMap;
  failReset?: boolean;
  onTurn?: (
    input: RuntimeTurnInput,
  ) => Promise<RuntimeTurnResult> | RuntimeTurnResult;
}

interface PersonaSwitchHarness {
  daemon: JadekaninchenDaemon;
  url: string;
  token: string;
  headers: Record<string, string>;
  sent: SentRecord[];
  turns: RuntimeTurnInput[];
  resetKeys: ConversationKey[];
  cleanup: () => Promise<void>;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeCursor(type: "dm" | "room", ref: string): SyncCursorMap[string] {
  const key = `${type}:${ref}`;
  return {
    conversationId: `conv_${key}`,
    conversationType: type,
    conversationRef: ref,
    lastAppliedSeq: "1",
    lastReadSeq: "1",
    latestSeq: "1",
    unreadCount: 0,
    lastSnapshotAt: new Date().toISOString(),
  };
}

async function createHarness(
  options: HarnessOptions = {},
): Promise<PersonaSwitchHarness> {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "jk-persona-switch-"));
  const sent: SentRecord[] = [];
  const turns: RuntimeTurnInput[] = [];
  const resetKeys: ConversationKey[] = [];
  const cursors = options.cursors ?? {};

  const transport: TransportPort = {
    state: "DISCONNECTED",
    accountId: "900001",
    displayName: "TestBot",
    async start(events: TransportEvents) {
      events.onStateChange?.("LIVE", "mock");
    },
    async stop() {},
    async sendMessage(type, ref, input): Promise<SendMessageResult> {
      sent.push({ type, ref, text: input.text });
      return {
        messageId: `sent_${sent.length}`,
        conversationId: `conv_${type}:${ref}`,
        convSeq: String(sent.length),
        senderId: "900001",
        clientMessageId: input.clientMessageId ?? null,
        text: input.text,
        sentAt: new Date().toISOString(),
        conversationType: type,
        conversationRef: ref,
        replyTo: null,
      };
    },
    sendTyping() {
      return true;
    },
    async markRead(type, ref, readSeq) {
      return {
        conversationId: `conv_${type}:${ref}`,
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
      return { accountId: "900001", displayName: "TestBot", avatar: null };
    },
    async getProfile(accountId) {
      return { accountId, displayName: "User", avatar: null };
    },
    async listFriends() {
      return [];
    },
    async listRooms() {
      return [];
    },
    async getRoomInfo(roomId) {
      return { roomId, name: "Room", ownerAccountId: "1" };
    },
    async getRoomMembers() {
      return [];
    },
    getCursors() {
      return cursors;
    },
  };

  const runtime: ConversationRuntime = {
    type: "acp",
    async runTurn(input) {
      turns.push(input);
      if (options.onTurn) {
        return options.onTurn(input);
      }
      const personaName = input.context.persona?.name ?? "none";
      const text = input.context.isProactive
        ? `我是${personaName}，以后请多关照`
        : `回复:${input.context.messages.length}`;
      await input.tools.sendMessage({ text });
      return { sentViaTool: true, sentCount: 1, silent: false, durationMs: 1 };
    },
    async resetConversation(_accountId, conversationKey) {
      resetKeys.push(conversationKey);
      if (options.failReset) {
        throw new Error("simulated reset failure");
      }
    },
    async shutdown() {},
  };

  const daemon = new JadekaninchenDaemon({
    homeDir: tmpHome,
    host: "127.0.0.1",
    port: 0,
    autoStartAccounts: false,
    writePidFile: false,
    proactiveTickMs: 0,
    transportFactory: () => transport,
    runtimeFactory: () => runtime,
  });
  const address = await daemon.start();
  try {
    daemon.companion!.persona.savePersona(
      "acc1",
      "default",
      "name: 玉兔\n你是温柔的小兔子玉兔。",
    );
    daemon.companion!.persona.savePersona(
      "acc1",
      "dafeiyu",
      "name: 大肥鱼\n你是憨厚的大肥鱼。",
    );
    daemon.store.addAccount({
      id: "acc1",
      label: "TestBot",
      presetId: "opencode",
      accountKey: "test-account-key",
      persona: "default",
    });
    await daemon.accountManager.startAccount("acc1");
  } catch (err) {
    await daemon.stop();
    fs.rmSync(tmpHome, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
    throw err;
  }

  return {
    daemon,
    url: address.url,
    token: address.token,
    headers: {
      "content-type": "application/json",
      "x-jk-token": address.token,
    },
    sent,
    turns,
    resetKeys,
    cleanup: async () => {
      await daemon.stop();
      fs.rmSync(tmpHome, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 80,
      });
    },
  };
}

describe("Persona switch runtime reset and proactive greeting", () => {
  it("default persona switch resets tracked sessions without sending proactive messages", async () => {
    const harness = await createHarness({
      cursors: {
        "dm:alice": makeCursor("dm", "alice"),
        "room:88": makeCursor("room", "88"),
      },
    });
    try {
      const personaRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼\n你是憨厚的大肥鱼。",
            activate: true,
          }),
        },
      );
      assert.equal(personaRes.status, 200);
      assert.equal(harness.daemon.store.getAccount("acc1")?.persona, "dafeiyu");
      assert.deepEqual([...harness.resetKeys].sort(), ["dm:alice", "room:88"]);

      harness.resetKeys.length = 0;
      const accountRes = await fetch(`${harness.url}/api/accounts/acc1`, {
        method: "PUT",
        headers: harness.headers,
        body: JSON.stringify({ persona: "default" }),
      });
      assert.equal(accountRes.status, 200);
      assert.equal(harness.daemon.store.getAccount("acc1")?.persona, "default");
      assert.deepEqual([...harness.resetKeys].sort(), ["dm:alice", "room:88"]);

      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(
        harness.turns.length,
        0,
        "Default persona switch must not trigger proactive turns",
      );
      assert.equal(
        harness.sent.length,
        0,
        "Default persona switch must not send outbound messages",
      );
    } finally {
      await harness.cleanup();
    }
  });

  it("opt-in announceSwitch resets tracked sessions and proactively greets DMs with the switch hint", async () => {
    const harness = await createHarness({
      cursors: {
        "dm:alice": makeCursor("dm", "alice"),
        "room:88": makeCursor("room", "88"),
      },
    });
    try {
      assert.equal(
        harness.turns.length,
        0,
        "Account creation/start must not trigger proactive turns",
      );

      // Put the account inside quiet hours with a huge idle threshold: explicit persona-switch
      // greetings must still bypass the periodic ProactiveEngine gates.
      const localNow = new Date(Date.now() + 8 * 3_600_000);
      const quietStart = String(localNow.getUTCHours()).padStart(2, "0");
      const quietEnd = String((localNow.getUTCHours() + 1) % 24).padStart(
        2,
        "0",
      );
      harness.daemon.companion!.proactive.updateAccountConfig("acc1", {
        quietHours: `${quietStart}:00-${quietEnd}:00`,
        idleMinutes: 9999,
      });

      const res = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼\n你是憨厚的大肥鱼。",
            activate: true,
            announceSwitch: true,
          }),
        },
      );
      assert.equal(res.status, 200);
      assert.equal(harness.daemon.store.getAccount("acc1")?.persona, "dafeiyu");

      assert.deepEqual([...harness.resetKeys].sort(), ["dm:alice", "room:88"]);
      await waitFor(() => harness.turns.length >= 1);
      assert.equal(
        harness.turns.length,
        1,
        "Only the DM should receive the proactive greeting",
      );

      const turn = harness.turns[0];
      assert.equal(turn.conversationKey, "dm:alice");
      assert.equal(turn.context.isProactive, true);
      assert.equal(turn.context.persona?.id, "dafeiyu");
      assert.equal(turn.context.persona?.name, "大肥鱼");
      const promptHint = turn.context.messages.map((m) => m.text).join("\n");
      assert.match(promptHint, /玉兔/);
      assert.match(promptHint, /大肥鱼/);
      assert.match(promptHint, /dafeiyu/);
      assert.match(promptHint, /mondchat_send/);

      assert.equal(harness.sent.length, 1);
      assert.equal(harness.sent[0].type, "dm");
      assert.equal(harness.sent[0].ref, "alice");
      assert.equal(harness.sent[0].text, "我是大肥鱼，以后请多关照");
    } finally {
      await harness.cleanup();
    }
  });

  it("account PUT persona change with announceSwitch resets sessions and announces to known DMs", async () => {
    const harness = await createHarness({
      cursors: {
        "dm:bob": makeCursor("dm", "bob"),
        "dm:carol": makeCursor("dm", "carol"),
      },
    });
    try {
      const res = await fetch(`${harness.url}/api/accounts/acc1`, {
        method: "PUT",
        headers: harness.headers,
        body: JSON.stringify({ persona: "dafeiyu", announceSwitch: true }),
      });
      assert.equal(res.status, 200);

      assert.deepEqual([...harness.resetKeys].sort(), ["dm:bob", "dm:carol"]);
      await waitFor(() => harness.turns.length >= 2);
      assert.deepEqual(harness.turns.map((t) => t.conversationKey).sort(), [
        "dm:bob",
        "dm:carol",
      ]);
      assert.ok(
        harness.turns.every((t) => t.context.persona?.name === "大肥鱼"),
      );
      assert.deepEqual(harness.sent.map((s) => s.ref).sort(), ["bob", "carol"]);
    } finally {
      await harness.cleanup();
    }
  });

  it("editing a non-active persona does not reset sessions or trigger proactive messages", async () => {
    const harness = await createHarness({
      cursors: { "dm:alice": makeCursor("dm", "alice") },
    });
    try {
      const res = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼改\n修改后的大肥鱼。",
            activate: false,
          }),
        },
      );
      assert.equal(res.status, 200);
      assert.equal(harness.daemon.store.getAccount("acc1")?.persona, "default");

      // Ordinary account save (label only) is also a no-op for sessions/proactive.
      const accountRes = await fetch(`${harness.url}/api/accounts/acc1`, {
        method: "PUT",
        headers: harness.headers,
        body: JSON.stringify({ label: "RenamedBot", persona: "default" }),
      });
      assert.equal(accountRes.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.deepEqual(harness.resetKeys, []);
      assert.equal(harness.turns.length, 0);
      assert.equal(harness.sent.length, 0);
    } finally {
      await harness.cleanup();
    }
  });

  it("saving active persona content resets sessions without sending a switch announcement", async () => {
    const harness = await createHarness({
      cursors: {
        "dm:alice": makeCursor("dm", "alice"),
        "room:88": makeCursor("room", "88"),
      },
    });
    try {
      const saveRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas/default`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 玉兔\n更新后的玉兔设定。",
            activate: false,
          }),
        },
      );
      assert.equal(saveRes.status, 200);
      assert.deepEqual([...harness.resetKeys].sort(), ["dm:alice", "room:88"]);

      // activate=true for the already-active persona must reset again, but never re-announce.
      harness.resetKeys.length = 0;
      const activateRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas/default`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 玉兔\n再更新一版玉兔设定。",
            activate: true,
          }),
        },
      );
      assert.equal(activateRes.status, 200);
      assert.deepEqual([...harness.resetKeys].sort(), ["dm:alice", "room:88"]);
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert.equal(harness.turns.length, 0);
      assert.equal(harness.sent.length, 0);
    } finally {
      await harness.cleanup();
    }
  });

  it("includes rooms only when allowGroupProactive is enabled", async () => {
    const harness = await createHarness({
      cursors: {
        "dm:alice": makeCursor("dm", "alice"),
        "room:88": makeCursor("room", "88"),
      },
    });
    try {
      // Default: DM only
      const firstRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼\n大肥鱼。",
            activate: true,
            announceSwitch: true,
          }),
        },
      );
      assert.equal(firstRes.status, 200);
      await waitFor(() => harness.turns.length >= 1);
      assert.deepEqual(
        harness.turns.map((t) => t.conversationKey),
        ["dm:alice"],
      );

      // Opt in to group proactive -> rooms are also greeted
      harness.daemon.companion!.persona.savePersona(
        "acc1",
        "third",
        "name: 小三\n第三个人格。",
      );
      harness.daemon.companion!.proactive.updateAccountConfig("acc1", {
        allowGroupProactive: true,
      });
      harness.turns.length = 0;
      harness.sent.length = 0;
      harness.resetKeys.length = 0;
      const secondRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas/third`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 小三\n第三个人格。",
            activate: true,
            announceSwitch: true,
          }),
        },
      );
      assert.equal(secondRes.status, 200);
      await waitFor(() => harness.turns.length >= 2);
      assert.deepEqual(harness.turns.map((t) => t.conversationKey).sort(), [
        "dm:alice",
        "room:88",
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("returns the HTTP response before a slow proactive turn completes", async () => {
    let releaseTurn!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    let turnStarted = 0;
    let turnFinished = 0;
    const harness = await createHarness({
      cursors: { "dm:alice": makeCursor("dm", "alice") },
      onTurn: async (input) => {
        turnStarted += 1;
        await gate;
        await input.tools.sendMessage({ text: "迟到的问候" });
        turnFinished += 1;
        return {
          sentViaTool: true,
          sentCount: 1,
          silent: false,
          durationMs: 1,
        };
      },
    });
    try {
      const startedAt = Date.now();
      const res = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼\n大肥鱼。",
            activate: true,
            announceSwitch: true,
          }),
        },
      );
      const elapsedMs = Date.now() - startedAt;
      assert.equal(res.status, 200);
      assert.ok(
        elapsedMs < 1000,
        `Expected non-blocking response, took ${elapsedMs}ms`,
      );

      await waitFor(() => turnStarted === 1);
      assert.equal(
        turnFinished,
        0,
        "Proactive turn should still be pending after HTTP response",
      );
      releaseTurn();
      await waitFor(() => turnFinished === 1);
      assert.equal(harness.sent.length, 1);
    } finally {
      releaseTurn();
      await harness.cleanup();
    }
  });

  it("logs proactive turn and reset failures without breaking the endpoint", async () => {
    const harness = await createHarness({
      cursors: { "dm:alice": makeCursor("dm", "alice") },
      failReset: true,
      onTurn: () => {
        throw new Error("simulated proactive failure");
      },
    });
    try {
      const res = await fetch(
        `${harness.url}/api/accounts/acc1/personas/dafeiyu`,
        {
          method: "PUT",
          headers: harness.headers,
          body: JSON.stringify({
            content: "name: 大肥鱼\n大肥鱼。",
            activate: true,
            announceSwitch: true,
          }),
        },
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { persona: { id: string } };
      assert.equal(body.persona.id, "dafeiyu");
      assert.equal(harness.daemon.store.getAccount("acc1")?.persona, "dafeiyu");

      await waitFor(() =>
        harness.daemon.accountManager
          .getLogs({ accountId: "acc1" })
          .some(
            (entry) =>
              entry.scope === "persona" &&
              entry.level === "warn" &&
              entry.message.includes("simulated proactive failure"),
          ),
      );
      const logs = harness.daemon.accountManager.getLogs({ accountId: "acc1" });
      assert.ok(
        logs.some(
          (entry) =>
            entry.level === "warn" &&
            entry.message.includes("simulated reset failure"),
        ),
        "Reset failure should be logged",
      );

      const followUpRes = await fetch(
        `${harness.url}/api/accounts/acc1/personas`,
        {
          headers: { "x-jk-token": harness.token },
        },
      );
      assert.equal(followUpRes.status, 200);
    } finally {
      await harness.cleanup();
    }
  });

  it("does not record silent attempts or fire reminders when proactive AI targets are suppressed", async () => {
    const harness = await createHarness();
    try {
      const updateRes = await fetch(`${harness.url}/api/accounts/acc1`, {
        method: "PUT",
        headers: harness.headers,
        body: JSON.stringify({ groupPolicy: { aiChatEnabled: false } }),
      });
      assert.equal(updateRes.status, 200);
      const proactive = harness.daemon.companion!.proactive;
      proactive.updateAccountConfig("acc1", {
        quietHours: "00:00-00:00",
        idleMinutes: 9999,
      });
      proactive.recordUserActivity("acc1", "dm:900001");
      proactive.addReminder("acc1", "dm:900001", {
        id: "r-skip",
        text: "should stay pending",
        dueAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      });

      const count = await harness.daemon.runProactiveTick();
      assert.equal(count, 0);
      assert.equal(harness.turns.length, 0);
      const state =
        proactive.getStateSnapshot("acc1").conversations["dm:900001"];
      assert.equal(state?.silentStreak, 0);
      assert.equal(state?.backoffUntil, 0);
      assert.equal(
        state?.reminders.find((r) => r.id === "r-skip")?.firedAt,
        undefined,
      );
    } finally {
      await harness.cleanup();
    }
  });
});
