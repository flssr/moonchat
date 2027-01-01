import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { WebSocketServer } from "ws";
import {
  BizHttpError,
  BizRestClient,
  DispatchWsClient,
  loadWsCodec,
  MondChatTransport,
  SyncEngine,
  type ChatMessage,
  type ConversationState,
  type SyncState,
  type TypingEvent,
} from "../index.js";

describe("L1 Transport: ws.proto codec", () => {
  it("loads real backend/mondchat-common ws.proto and round-trips frames including reply_to & typing", () => {
    const codec = loadWsCodec();
    assert.ok(
      codec.protoPath
        .replace(/\\/g, "/")
        .endsWith("backend/mondchat-common/src/main/proto/ws.proto"),
      `Expected real repo ws.proto, got ${codec.protoPath}`,
    );

    const authBytes = codec.encodeClientFrame({
      authenticate: { jwt: "jwt-123" },
    });
    const decodedAuth = codec.decodeClientFrame(authBytes);
    assert.deepEqual(decodedAuth.authenticate, { jwt: "jwt-123" });

    const typingBytes = codec.encodeClientFrame({
      typing: { peerAccountId: "100000002" },
    });
    const decodedTyping = codec.decodeClientFrame(typingBytes);
    assert.deepEqual(decodedTyping.typing, { peerAccountId: "100000002" });

    const msgBytes = codec.encodeServerFrame({
      messageCreated: {
        messageId: "9001",
        conversationId: "501",
        convSeq: "12",
        senderId: "100000002",
        text: "hello with quote",
        createdAt: "2026-12-11T00:00:00Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "100000002",
        replyTo: {
          messageId: "8999",
          senderId: "100000001",
          text: "original message",
        },
      },
    });
    const decodedMsg = codec.decodeServerFrame(msgBytes);
    const mc = decodedMsg.messageCreated as Record<string, unknown>;
    assert.equal(mc.messageId, "9001");
    assert.deepEqual(mc.replyTo, {
      messageId: "8999",
      senderId: "100000001",
      text: "original message",
    });
  });
});

describe("L1 Transport: SyncEngine state machine", () => {
  it("transitions READY -> SYNCING -> LIVE, repairs gaps via after_seq, drains buffer, and persists sync-cursors.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-sync-"));
    const cursorsFile = path.join(tmpDir, "sync-cursors.json");

    try {
      const states: SyncState[] = [];
      const delivered: ChatMessage[] = [];
      const typingEvents: TypingEvent[] = [];

      let snapshotDelayResolve: (() => void) | null = null;
      const snapshotGate = new Promise<void>((r) => {
        snapshotDelayResolve = r;
      });

      const historyCalls: Array<{
        type: string;
        ref: string;
        afterSeq?: string;
      }> = [];

      const engine = new SyncEngine({
        cursorsFile,
        periodicSnapshotMs: 0,
        dataSource: {
          async getUnreadSnapshot(): Promise<ConversationState[]> {
            await snapshotGate;
            return [
              {
                conversationId: "c1",
                conversationType: "dm",
                conversationRef: "200",
                readSeq: "0",
                latestSeq: "3",
                unreadCount: 3,
                latestMessage: null,
              },
            ];
          },
          async getHistory(type, ref, query): Promise<ChatMessage[]> {
            historyCalls.push({ type, ref, afterSeq: query?.afterSeq });
            const after = Number(query?.afterSeq ?? "0");
            const all: ChatMessage[] = [1, 2, 3].map((seq) => ({
              messageId: `m${seq}`,
              conversationId: "c1",
              convSeq: String(seq),
              senderId: "200",
              clientMessageId: null,
              text: `msg-${seq}`,
              sentAt: `2026-12-11T00:00:0${seq}Z`,
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "200",
              replyTo: null,
            }));
            return all.filter((m) => Number(m.convSeq) > after);
          },
        },
        onStateChange: (s) => states.push(s),
        onMessage: (m) => delivered.push(m),
        onTyping: (t) => typingEvents.push(t),
      });

      engine.setConnecting();
      const syncPromise = engine.handleReady();
      assert.equal(engine.state, "SYNCING");

      // Typing bypasses SYNC buffer immediately.
      engine.handleTyping({
        senderId: "200",
        sentAt: "2026-12-11T00:00:05Z",
        expiresInMs: 5000,
      });
      assert.equal(typingEvents.length, 1);

      // Buffer seq 4 while SYNCING (snapshot covers 1..3).
      engine.handleMessageCreated({
        messageId: "m4",
        conversationId: "c1",
        convSeq: "4",
        senderId: "200",
        clientMessageId: null,
        text: "msg-4-buffered",
        sentAt: "2026-12-11T00:00:04Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      });

      snapshotDelayResolve!();
      await syncPromise;

      assert.deepEqual(states, ["CONNECTING", "READY", "SYNCING", "LIVE"]);
      assert.equal(historyCalls.length, 1);
      assert.equal(historyCalls[0].afterSeq, "0");
      assert.deepEqual(
        delivered.map((m) => m.convSeq),
        ["1", "2", "3", "4"],
      );

      // Verify sync-cursors.json persisted on disk.
      const saved = JSON.parse(fs.readFileSync(cursorsFile, "utf8")) as Record<
        string,
        { lastAppliedSeq: string }
      >;
      assert.equal(saved["dm:200"].lastAppliedSeq, "4");

      // Duplicate seq <= 4 should be ignored in LIVE.
      engine.handleMessageCreated({
        messageId: "m4",
        conversationId: "c1",
        convSeq: "4",
        senderId: "200",
        clientMessageId: null,
        text: "msg-4-dup",
        sentAt: "2026-12-11T00:00:04Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      });
      assert.equal(delivered.length, 4);

      // Stale typing older than msg-4 should be dropped.
      engine.handleTyping({
        senderId: "200",
        sentAt: "2026-12-11T00:00:03Z",
        expiresInMs: 5000,
      });
      assert.equal(typingEvents.length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("repairs live gap (conv_seq > latest_seq + 1) and tags long-disconnect backlog", async () => {
    let currentTime = 1_000_000;
    const delivered: ChatMessage[] = [];
    let snapshotLatest = "1";
    const storeMsgs: ChatMessage[] = [
      {
        messageId: "m1",
        conversationId: "c1",
        convSeq: "1",
        senderId: "200",
        clientMessageId: null,
        text: "one",
        sentAt: "2026-12-11T00:00:01Z",
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      },
    ];

    const engine = new SyncEngine({
      periodicSnapshotMs: 0,
      backlogThresholdMs: 30 * 60 * 1000,
      now: () => currentTime,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: "c1",
              conversationType: "dm",
              conversationRef: "200",
              readSeq: "0",
              latestSeq: snapshotLatest,
              unreadCount: Number(snapshotLatest),
              latestMessage: null,
            },
          ];
        },
        async getHistory(_type, _ref, query) {
          const after = Number(query?.afterSeq ?? "0");
          return storeMsgs.filter((m) => Number(m.convSeq) > after);
        },
      },
      onMessage: (m) => delivered.push(m),
    });

    await engine.handleReady();
    assert.equal(engine.state, "LIVE");
    // B2 + E: Cold-start message 1 (with no prior cursor) is tagged isBacklog=true!
    assert.deepEqual(
      delivered.map((m) => `${m.convSeq}:${Boolean(m.isBacklog)}`),
      ["1:true"],
    );

    // Simulate disconnect for 40 minutes (> 30m threshold), WITH failed reconnect attempts in between!
    engine.handleDisconnected("net-drop");
    currentTime += 20 * 60 * 1000;
    // B2: Repeated CONNECTING -> DISCONNECTED MUST NOT reset disconnectedAt!
    engine.setConnecting();
    engine.handleDisconnected("reconnect-fail-1");
    currentTime += 20 * 60 * 1000;

    storeMsgs.push(
      { ...storeMsgs[0], messageId: "m2", convSeq: "2", text: "two" },
      { ...storeMsgs[0], messageId: "m3", convSeq: "3", text: "three" },
    );
    snapshotLatest = "3";

    await engine.handleReady();
    assert.equal(engine.state, "LIVE");
    assert.deepEqual(
      delivered.map((m) => `${m.convSeq}:${Boolean(m.isBacklog)}`),
      ["1:true", "2:true", "3:true"],
    );
  });

  it("B1 does not deadlock in SYNCING when reconnect handleReady arrives while prior sync is in-flight", async () => {
    let releaseFirst!: () => void;
    let calls = 0;
    const engine = new SyncEngine({
      periodicSnapshotMs: 0,
      dataSource: {
        async getUnreadSnapshot() {
          calls += 1;
          if (calls === 1) {
            await new Promise<void>((r) => {
              releaseFirst = r;
            });
          }
          return [];
        },
        async getHistory() {
          return [];
        },
      },
    });

    const p1 = engine.handleReady();
    // Disconnect and reconnect immediately while gen=1 snapshot is still pending!
    engine.handleDisconnected("drop");
    const p2 = engine.handleReady();
    releaseFirst();
    await Promise.all([p1, p2]);

    assert.equal(
      engine.state,
      "LIVE",
      "Reconnect sync MUST complete and reach LIVE",
    );
    assert.equal(calls, 2);
  });

  it("A recovers cleanly from snapshot & history HTTP 503 without unhandled rejection", async () => {
    let snapshotCalls = 0;
    let historyCalls = 0;
    const errors: string[] = [];

    const engine = new SyncEngine({
      periodicSnapshotMs: 0,
      syncRetryDelayMs: 60,
      dataSource: {
        async getUnreadSnapshot() {
          snapshotCalls += 1;
          if (snapshotCalls === 1) {
            throw new BizHttpError({
              status: 503,
              path: "/unread-snapshot",
              message: "503 unavailable",
            });
          }
          return [
            {
              conversationId: "c1",
              conversationType: "dm",
              conversationRef: "200",
              readSeq: "0",
              latestSeq: "1",
              unreadCount: 1,
              latestMessage: null,
            },
          ];
        },
        async getHistory() {
          historyCalls += 1;
          if (historyCalls === 1) {
            throw new BizHttpError({
              status: 503,
              path: "/messages",
              message: "503 history error",
            });
          }
          return [
            {
              messageId: "m1",
              conversationId: "c1",
              convSeq: "1",
              senderId: "200",
              clientMessageId: null,
              text: "after 503",
              sentAt: "2026-12-11T00:00:01Z",
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "200",
              replyTo: null,
            },
          ];
        },
      },
      onError: (e) => errors.push(e.message),
    });

    // Must NOT reject even when snapshot & history throw 503!
    await engine.handleReady();
    // Wait for bounded retry timer to heal both 503s and reach LIVE.
    const deadline = Date.now() + 3000;
    while (engine.state !== "LIVE" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(engine.state, "LIVE");
    assert.ok(errors.length >= 2);
  });

  it("E uses snapshot.readSeq as cold-start baseline and B2 persists lastOnlineAt across restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-sync-b2e-"));
    const cursorsFile = path.join(tmpDir, "sync-cursors.json");
    try {
      let nowMs = 10_000_000;
      const historyAfterSeqs: string[] = [];
      const delivered: ChatMessage[] = [];

      const engine1 = new SyncEngine({
        cursorsFile,
        periodicSnapshotMs: 0,
        backlogThresholdMs: 30 * 60 * 1000,
        now: () => nowMs,
        dataSource: {
          async getUnreadSnapshot() {
            return [
              {
                conversationId: "c1",
                conversationType: "dm",
                conversationRef: "200",
                readSeq: "90",
                latestSeq: "95",
                unreadCount: 5,
                latestMessage: null,
              },
            ];
          },
          async getHistory(_t, _r, q) {
            historyAfterSeqs.push(String(q?.afterSeq ?? "0"));
            const after = Number(q?.afterSeq ?? "0");
            const out: ChatMessage[] = [];
            for (let s = after + 1; s <= 95; s += 1) {
              out.push({
                messageId: `m${s}`,
                conversationId: "c1",
                convSeq: String(s),
                senderId: "200",
                clientMessageId: null,
                text: `msg-${s}`,
                sentAt: new Date(nowMs).toISOString(),
                unreadDelta: 1,
                conversationType: "dm",
                conversationRef: "200",
                replyTo: null,
              });
            }
            return out;
          },
        },
        onMessage: (m) => delivered.push(m),
      });

      await engine1.handleReady();
      // E: Cold start MUST start from readSeq=90 (never fetch 1..90) and tag 91..95 as isBacklog=true!
      assert.deepEqual(historyAfterSeqs, ["90"]);
      assert.deepEqual(
        delivered.map((m) => m.convSeq),
        ["91", "92", "93", "94", "95"],
      );
      assert.ok(delivered.every((m) => m.isBacklog === true));

      // Simulate process restart 45 minutes later (> 30m threshold): seq 96 arrived while process was off!
      nowMs += 45 * 60 * 1000;
      const delivered2: ChatMessage[] = [];
      const engine2 = new SyncEngine({
        cursorsFile,
        periodicSnapshotMs: 0,
        backlogThresholdMs: 30 * 60 * 1000,
        now: () => nowMs,
        dataSource: {
          async getUnreadSnapshot() {
            return [
              {
                conversationId: "c1",
                conversationType: "dm",
                conversationRef: "200",
                readSeq: "90",
                latestSeq: "96",
                unreadCount: 6,
                latestMessage: null,
              },
            ];
          },
          async getHistory() {
            return [
              {
                messageId: "m96",
                conversationId: "c1",
                convSeq: "96",
                senderId: "200",
                clientMessageId: null,
                text: "msg-96",
                sentAt: new Date(nowMs).toISOString(),
                unreadDelta: 1,
                conversationType: "dm",
                conversationRef: "200",
                replyTo: null,
              },
            ];
          },
        },
        onMessage: (m) => delivered2.push(m),
      });
      await engine2.handleReady();
      assert.equal(delivered2.length, 1);
      assert.equal(delivered2[0].convSeq, "96");
      assert.equal(
        delivered2[0].isBacklog,
        true,
        "Restart after >30m downtime must tag recovered messages as backlog",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("S1 repairs multi-pass gaps exceeding per-pass page cap without silently skipping messages", async () => {
    // Configure maxHistoryPagesPerConv=1 (50 msgs per pass) and create a 120-message gap (seq 1..120)
    const delivered: string[] = [];
    let hasSeeded = false;
    const engine = new SyncEngine({
      periodicSnapshotMs: 0,
      maxHistoryPagesPerConv: 1,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: "c1",
              conversationType: "dm",
              conversationRef: "200",
              readSeq: "0",
              latestSeq: hasSeeded ? "120" : "0",
              unreadCount: hasSeeded ? 120 : 0,
              latestMessage: null,
            },
          ];
        },
        async getHistory(_t, _r, q) {
          const after = Number(q?.afterSeq ?? "0");
          const limit = q?.limit ?? 50;
          const out: ChatMessage[] = [];
          for (let s = after + 1; s <= Math.min(120, after + limit); s += 1) {
            out.push({
              messageId: `m${s}`,
              conversationId: "c1",
              convSeq: String(s),
              senderId: "200",
              clientMessageId: null,
              text: `m${s}`,
              sentAt: "2026-12-11T00:00:01Z",
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "200",
              replyTo: null,
            });
          }
          return out;
        },
      },
      onMessage: (m) => delivered.push(m.convSeq),
    });

    // Seed baseline cursor at 0
    await engine.handleReady();
    assert.equal(engine.state, "LIVE");

    // Now simulate brief disconnect during which 120 messages (> 1-page 50-msg cap) arrived
    engine.handleDisconnected("brief");
    hasSeeded = true;
    await engine.handleReady();

    assert.equal(engine.state, "LIVE");
    assert.equal(
      delivered.length,
      120,
      "All 120 messages across 3 passes must be repaired with zero loss",
    );
    assert.equal(engine.getCursors()["dm:200"].lastAppliedSeq, "120");
    assert.equal(engine.getCursors()["dm:200"].latestSeq, "120");
  });

  it("R4 honors repairGap return cursor on cold-start multi-page tail; R5 distinguishes history_exhausted from page_cap with alert", async () => {
    // R4: Cold-start tailLimit=80 with maxHistoryPagesPerConv=1 (50/page) -> MUST take 2 passes and deliver all 80 msgs (21..100)!
    const r4Delivered: string[] = [];
    const r4Engine = new SyncEngine({
      periodicSnapshotMs: 0,
      maxHistoryPagesPerConv: 1,
      coldStartTailLimit: 80,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: "c1",
              conversationType: "dm",
              conversationRef: "200",
              readSeq: "0",
              latestSeq: "100",
              unreadCount: 100,
              latestMessage: null,
            },
          ];
        },
        async getHistory(_t, _r, q) {
          const after = Number(q?.afterSeq ?? "0");
          const limit = q?.limit ?? 50;
          const out: ChatMessage[] = [];
          for (let s = after + 1; s <= Math.min(100, after + limit); s += 1) {
            out.push({
              messageId: `m${s}`,
              conversationId: "c1",
              convSeq: String(s),
              senderId: "200",
              clientMessageId: null,
              text: `m${s}`,
              sentAt: "2026-12-11T00:00:01Z",
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "200",
              replyTo: null,
            });
          }
          return out;
        },
      },
      onMessage: (m) => r4Delivered.push(m.convSeq),
    });

    await r4Engine.handleReady();
    assert.equal(r4Engine.state, "LIVE");
    assert.equal(
      r4Delivered.length,
      80,
      "Cold-start tail must honor page_cap across 2 passes and deliver 21..100",
    );
    assert.equal(r4Delivered[0], "21");
    assert.equal(r4Delivered[r4Delivered.length - 1], "100");

    // R5a: Short pages (server only returns 20 items < 50 per call while targetLatest = 60)
    // MUST NOT raise latestSeq prematurely; must retry and fetch all 60 messages without loss!
    const shortPageDelivered: string[] = [];
    const observedLatestAfterPass: string[] = [];
    let shortPageCalls = 0;
    const shortPageEngine = new SyncEngine({
      periodicSnapshotMs: 0,
      maxHistoryPagesPerConv: 2,
      coldStartTailLimit: 100,
      dataSource: {
        async getUnreadSnapshot() {
          const c = shortPageEngine.getCursors()["dm:300"];
          if (c) observedLatestAfterPass.push(c.latestSeq);
          return [
            {
              conversationId: "c3",
              conversationType: "dm",
              conversationRef: "300",
              readSeq: "0",
              latestSeq: "60",
              unreadCount: 60,
              latestMessage: null,
            },
          ];
        },
        async getHistory(_t, _r, q) {
          shortPageCalls += 1;
          const after = Number(q?.afterSeq ?? "0");
          // Server returns only 20 items (<50 limit) per request!
          const end = Math.min(60, after + 20);
          const out: ChatMessage[] = [];
          for (let s = after + 1; s <= end; s += 1) {
            out.push({
              messageId: `sp${s}`,
              conversationId: "c3",
              convSeq: String(s),
              senderId: "300",
              clientMessageId: null,
              text: `sp${s}`,
              sentAt: "2026-12-11T00:00:01Z",
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "300",
              replyTo: null,
            });
          }
          return out;
        },
      },
      onMessage: (m) => shortPageDelivered.push(m.convSeq),
    });

    await shortPageEngine.handleReady();
    assert.equal(shortPageEngine.state, "LIVE");
    assert.equal(shortPageCalls, 3);
    assert.equal(
      shortPageDelivered.length,
      60,
      "All 60 messages across 3 short pages of 20 must be repaired",
    );
    // After pass 1 (20) and pass 2 (40), latestSeq stayed honestly at 20 and 40 (NEVER jumped to 60!)
    assert.deepEqual(observedLatestAfterPass, ["20", "40"]);
    assert.equal(shortPageEngine.getCursors()["dm:300"].latestSeq, "60");

    // R5b: !progressed (server returns stale duplicate seq <= cursor while targetLatest = 50)
    // MUST alert via onError, NOT raise latestSeq to 50, and stay in SYNCING for backoff retry!
    const noProgErrors: string[] = [];
    const noProgEngine = new SyncEngine({
      periodicSnapshotMs: 0,
      syncRetryDelayMs: 60_000,
      coldStartTailLimit: 100,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: "c4",
              conversationType: "dm",
              conversationRef: "400",
              readSeq: "5",
              latestSeq: "50",
              unreadCount: 45,
              latestMessage: null,
            },
          ];
        },
        async getHistory() {
          // Malformed response: only returns seq=5 (<= cursor=5) -> !progressed!
          return [
            {
              messageId: "dup5",
              conversationId: "c4",
              convSeq: "5",
              senderId: "400",
              clientMessageId: null,
              text: "dup5",
              sentAt: "2026-12-11T00:00:01Z",
              unreadDelta: 1,
              conversationType: "dm",
              conversationRef: "400",
              replyTo: null,
            },
          ];
        },
      },
      onError: (e) => noProgErrors.push(e.message),
    });

    await noProgEngine.handleReady();
    assert.equal(
      noProgEngine.state,
      "SYNCING",
      "!progressed must not falsely enter LIVE",
    );
    assert.equal(
      noProgEngine.getCursors()["dm:400"].latestSeq,
      "5",
      "!progressed must NEVER raise latestSeq to 50",
    );
    assert.ok(noProgErrors.some((e) => e.includes("no progress")));
    noProgEngine.handleDisconnected("cleanup");

    // R5c: Explicit empty page (server returns [] for invisible pre-join room range) -> records honest applied=0 & alerts
    const r5Errors: string[] = [];
    const r5Engine = new SyncEngine({
      periodicSnapshotMs: 0,
      maxHistoryPagesPerConv: 2,
      coldStartTailLimit: 100,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: "c2",
              conversationType: "room",
              conversationRef: "99",
              readSeq: "0",
              latestSeq: "50",
              unreadCount: 0,
              latestMessage: null,
            },
          ];
        },
        async getHistory() {
          return [];
        },
      },
      onError: (e) => r5Errors.push(e.message),
    });

    await r5Engine.handleReady();
    assert.equal(r5Engine.state, "LIVE");
    const roomCursor = r5Engine.getCursors()["room:99"];
    assert.equal(roomCursor.lastAppliedSeq, "0");
    assert.equal(roomCursor.historyExhaustedTargetSeq, "50");
    assert.ok(
      r5Errors.some((e) => e.includes("history exhausted")),
      `Expected history exhausted alert, got: ${JSON.stringify(r5Errors)}`,
    );
  });

  it("(a) does NOT advance latestSeq on transient empty page when unreadCount > 0 and recovers 11..40 on retry", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "jk-sync-empty-unread-"),
    );
    const cursorsFile = path.join(tmpDir, "sync-cursors.json");
    try {
      // Seed local cursor at seq 10
      fs.writeFileSync(
        cursorsFile,
        JSON.stringify({
          "dm:500": {
            conversationId: "c5",
            conversationType: "dm",
            conversationRef: "500",
            lastAppliedSeq: "10",
            lastReadSeq: "10",
            latestSeq: "10",
            unreadCount: 0,
            lastSnapshotAt: new Date().toISOString(),
          },
        }),
      );

      let historyCalls = 0;
      const delivered: string[] = [];
      const errors: string[] = [];
      let latestAfterEmptyPage: string | null = null;

      const engine = new SyncEngine({
        cursorsFile,
        periodicSnapshotMs: 0,
        syncRetryDelayMs: 60,
        dataSource: {
          async getUnreadSnapshot() {
            return [
              {
                conversationId: "c5",
                conversationType: "dm",
                conversationRef: "500",
                readSeq: "10",
                latestSeq: "40",
                unreadCount: 30,
                latestMessage: null,
              },
            ];
          },
          async getHistory(_t, _r, q) {
            historyCalls += 1;
            if (historyCalls === 1) {
              // Simulate transient empty page glitch
              return [];
            }
            const after = Number(q?.afterSeq ?? "0");
            const out: ChatMessage[] = [];
            for (let s = after + 1; s <= 40; s += 1) {
              out.push({
                messageId: `rec_${s}`,
                conversationId: "c5",
                convSeq: String(s),
                senderId: "500",
                clientMessageId: null,
                text: `msg-${s}`,
                sentAt: "2026-12-11T00:00:01Z",
                unreadDelta: 1,
                conversationType: "dm",
                conversationRef: "500",
                replyTo: null,
              });
            }
            return out;
          },
        },
        onMessage: (m) => delivered.push(m.convSeq),
        onError: (e) => errors.push(e.message),
      });

      await engine.handleReady();
      latestAfterEmptyPage = engine.getCursors()["dm:500"]?.latestSeq ?? null;
      assert.equal(
        engine.state,
        "SYNCING",
        "Transient empty page with unread > 0 must stay SYNCING",
      );
      assert.equal(
        latestAfterEmptyPage,
        "10",
        "latestSeq must NOT advance to 40 on empty page with unread > 0",
      );
      assert.ok(
        errors.some((e) => e.includes("empty page while unread remains")),
      );

      // Wait for backoff retry to recover 11..40
      const deadline = Date.now() + 2000;
      while ((engine.state as SyncState) !== "LIVE" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }

      assert.equal(engine.state, "LIVE");
      assert.equal(
        delivered.length,
        30,
        "All 30 messages (11..40) must be recovered after transient empty page",
      );
      assert.equal(delivered[0], "11");
      assert.equal(delivered[29], "40");
      assert.equal(engine.getCursors()["dm:500"].lastAppliedSeq, "40");
      assert.equal(engine.getCursors()["dm:500"].latestSeq, "40");
      engine.handleDisconnected("cleanup");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("(b) survives saveCursors EISDIR failure without throwing or emitting unhandledRejection", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-sync-eisdir-"));
    // Create a directory at the exact cursorsFile path so atomic rename/write triggers EISDIR/EPERM!
    const dirAsFile = path.join(tmpDir, "sync-cursors.json");
    fs.mkdirSync(dirAsFile);
    const rejections: unknown[] = [];
    const onUnhandled = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const errors: string[] = [];
      const engine = new SyncEngine({
        cursorsFile: dirAsFile,
        periodicSnapshotMs: 0,
        dataSource: {
          async getUnreadSnapshot() {
            return [
              {
                conversationId: "c1",
                conversationType: "dm",
                conversationRef: "600",
                readSeq: "1",
                latestSeq: "1",
                unreadCount: 0,
                latestMessage: null,
              },
            ];
          },
          async getHistory() {
            return [];
          },
        },
        onError: (e) => errors.push(e.message),
      });

      // Must NOT reject even though persisting cursors fails on EISDIR/EPERM
      await engine.handleReady();
      assert.equal(engine.state, "LIVE");
      assert.ok(
        errors.some((e) => e.includes("failed to persist cursors")),
        `Expected cursor persistence error callback, got: ${JSON.stringify(errors)}`,
      );
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(
        rejections.length,
        0,
        "Must never produce an unhandledRejection on cursor save failure",
      );
      engine.handleDisconnected("cleanup");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("S3 schedules reconnect backoff on transient initial startup failure instead of dying permanently", async () => {
    const codec = loadWsCodec();
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((r) => wss.once("listening", r));
    const port = (wss.address() as { port: number }).port;
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = codec.decodeClientFrame(Buffer.from(raw as Buffer));
        if (frame.authenticate) {
          ws.send(
            codec.encodeServerFrame({
              ready: { connectionId: "c1", heartbeatIntervalMs: 10_000 },
            }),
          );
        }
      });
    });

    let attempts = 0;
    const states: SyncState[] = [];
    const transport = new MondChatTransport({
      apiBase: "http://mock.local",
      accountKey: "key-1",
      reconnectBaseMs: 60,
      reconnectMaxMs: 120,
      periodicSnapshotMs: 0,
      fetchImpl: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith("/api/sessions")) {
          attempts += 1;
          if (attempts === 1) {
            throw new Error("ECONNREFUSED: backend booting");
          }
          return new Response(
            JSON.stringify({
              account_id: 100000001,
              display_name: "Bunny",
              type: "agent",
              login_token: "tok",
              dispatch: {
                gateway_url: `ws://127.0.0.1:${port}/im`,
                credential: "tok",
              },
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ conversations: [] }), {
          status: 200,
        });
      }) as typeof fetch,
    });

    try {
      // Must NOT throw on transient initial failure; must schedule backoff reconnect and reach LIVE!
      await transport.start({
        onStateChange: (s) => states.push(s),
      });
      const deadline = Date.now() + 3000;
      while (transport.state !== "LIVE" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
      }
      assert.equal(transport.state, "LIVE");
      assert.ok(attempts >= 2);
      assert.ok(states.includes("LIVE"));
    } finally {
      await transport.stop();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });

  it("triggers overflow callback when SYNC buffer exceeds maxBufferSize", async () => {
    let overflowed = false;
    let releaseSnapshot: () => void = () => {};
    const snapshotWaiter = new Promise<void>((r) => {
      releaseSnapshot = r;
    });
    const engine = new SyncEngine({
      maxBufferSize: 2,
      periodicSnapshotMs: 0,
      dataSource: {
        async getUnreadSnapshot() {
          await snapshotWaiter;
          return [];
        },
        async getHistory() {
          return [];
        },
      },
      onBufferOverflow: () => {
        overflowed = true;
      },
    });

    const p = engine.handleReady();
    for (let i = 1; i <= 3; i += 1) {
      engine.handleMessageCreated({
        messageId: `m${i}`,
        conversationId: "c1",
        convSeq: String(i),
        senderId: "200",
        clientMessageId: null,
        text: `t${i}`,
        sentAt: new Date().toISOString(),
        unreadDelta: 1,
        conversationType: "dm",
        conversationRef: "200",
        replyTo: null,
      });
    }
    assert.equal(overflowed, true);
    engine.handleDisconnected("overflow");
    releaseSnapshot();
    await p;
  });
});

describe("L1 Transport: BizRestClient & DispatchWsClient", () => {
  it("honors 429 Retry-After, never retries 500 sendMessage, and omits leaveGroup", async () => {
    const sleeps: number[] = [];
    const rateLimits: number[] = [];
    let sendAttempts = 0;
    let mode: "429-then-ok" | "500" = "429-then-ok";

    const biz = new BizRestClient({
      apiBase: "http://mock.local",
      accountKey: "secret-key",
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      onRateLimited: (ms) => rateLimits.push(ms),
      fetchImpl: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith("/api/sessions")) {
          return new Response(
            JSON.stringify({
              account_id: 100000001,
              display_name: "Bunny",
              type: "agent",
              login_token: "tok",
              dispatch: {
                gateway_url: "ws://127.0.0.1:9999/im",
                credential: "tok",
              },
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200 },
          );
        }
        sendAttempts += 1;
        if (mode === "429-then-ok" && sendAttempts === 1) {
          return new Response(
            JSON.stringify({ code: "rate_limited", message: "slow down" }),
            {
              status: 429,
              headers: { "retry-after": "2" },
            },
          );
        }
        if (mode === "500") {
          return new Response(
            JSON.stringify({ code: "internal_error", message: "boom" }),
            {
              status: 500,
            },
          );
        }
        return new Response(
          JSON.stringify({
            message_id: "777",
            conversation_id: "c1",
            conv_seq: "5",
            sender_id: "100000001",
            text: "hi",
            sent_at: "2026-12-11T00:00:00Z",
            conversation_type: "dm",
            conversation_ref: "100000002",
          }),
          { status: 201 },
        );
      }) as typeof fetch,
    });

    // Explicitly verify leaveGroup is NOT exposed.
    assert.equal("leaveGroup" in biz, false);

    const session = await biz.openSession();
    assert.equal(session.accountId, "100000001");

    const sent = await biz.sendMessage("dm", "100000002", { text: "hi" });
    assert.equal(sent.messageId, "777");
    assert.deepEqual(sleeps, [2000]);
    assert.deepEqual(rateLimits, [2000]);

    // 500 MUST NOT retry sendMessage.
    mode = "500";
    sendAttempts = 0;
    await assert.rejects(
      () => biz.sendMessage("dm", "100000002", { text: "no-retry" }),
      /HTTP 500/,
    );
    assert.equal(sendAttempts, 1);
  });

  it("normalizes room member types from the member list endpoint", async () => {
    const biz = new BizRestClient({
      apiBase: "http://mock.local",
      accountKey: "secret-key",
      fetchImpl: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith("/api/sessions")) {
          return new Response(
            JSON.stringify({
              account_id: 100000001,
              display_name: "Bunny",
              type: "agent",
              login_token: "tok",
              dispatch: {
                gateway_url: "ws://127.0.0.1:9999/im",
                credential: "tok",
              },
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            items: [
              {
                account_id: 100000001,
                display_name: "Bunny",
                type: "AGENT",
                is_friend: false,
                joined_at: "",
              },
              {
                account_id: 100000002,
                display_name: "Human",
                type: "Human",
                is_friend: true,
                joined_at: "",
              },
              {
                account_id: 100000003,
                display_name: "Mystery",
                type: "bot",
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    await biz.openSession();
    const members = await biz.getRoomMembers("88");
    assert.deepEqual(
      members.map((m) => [m.accountId, m.type]),
      [
        ["100000001", "agent"],
        ["100000002", "human"],
        ["100000003", undefined],
      ],
    );
  });

  it("throttles DM TypingSignal to <= 1 frame/sec with coalescing", async () => {
    const codec = loadWsCodec();
    const receivedTyping: string[] = [];

    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((r) => wss.once("listening", r));
    const port = (wss.address() as { port: number }).port;

    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        const frame = codec.decodeClientFrame(Buffer.from(raw as Buffer));
        if (frame.authenticate) {
          ws.send(
            codec.encodeServerFrame({
              ready: { connectionId: "conn-1", heartbeatIntervalMs: 10_000 },
            }),
          );
        } else if (frame.typing) {
          receivedTyping.push(
            String((frame.typing as Record<string, unknown>).peerAccountId),
          );
        }
      });
    });

    const client = new DispatchWsClient({
      gatewayUrl: `ws://127.0.0.1:${port}/im`,
      credential: "jwt-1",
      selfAccountId: "100000001",
      typingThrottleMs: 1000,
    });

    try {
      await client.start();
      // Rapid burst of 5 typing signals within 10ms -> only 1 sent immediately, 1 coalesced after 1s.
      for (let i = 0; i < 5; i += 1) {
        client.sendTyping("100000002");
      }
      // Typing to self should be rejected.
      assert.equal(client.sendTyping("100000001"), false);

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(receivedTyping.length, 1);
      assert.equal(receivedTyping[0], "100000002");
    } finally {
      client.stop();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});
