import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import fc from "fast-check";
import {
  SyncEngine,
  seqBigInt,
  type ChatMessage,
  type ConversationState,
  type ConversationType,
  type SyncDataSource,
  type SyncState,
  type TypingEvent,
} from "../index.js";

const CONV_SPECS = [
  { id: "c1", type: "dm" as ConversationType, ref: "200", key: "dm:200" },
  { id: "c2", type: "room" as ConversationType, ref: "900", key: "room:900" },
] as const;

type ConvSpec = (typeof CONV_SPECS)[number];

interface ServerConv {
  spec: ConvSpec;
  messages: ChatMessage[];
  readSeq: number;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeMessage(
  spec: ConvSpec,
  seq: number,
  sentAtMs: number,
  unreadDelta = 1,
): ChatMessage {
  return {
    messageId: `${spec.key}-m${seq}`,
    conversationId: spec.id,
    convSeq: String(seq),
    senderId: spec.ref,
    clientMessageId: null,
    text: `msg-${seq}`,
    sentAt: new Date(sentAtMs).toISOString(),
    unreadDelta,
    conversationType: spec.type,
    conversationRef: spec.ref,
    replyTo: null,
  };
}

function makeState(
  conv: ServerConv,
  overrideReadSeq?: number,
): ConversationState {
  const latest = conv.messages.length;
  const readSeq = Math.min(overrideReadSeq ?? conv.readSeq, latest);
  return {
    conversationId: conv.spec.id,
    conversationType: conv.spec.type,
    conversationRef: conv.spec.ref,
    readSeq: String(readSeq),
    latestSeq: String(latest),
    unreadCount: Math.max(0, latest - readSeq),
    latestMessage: latest > 0 ? conv.messages[latest - 1] : null,
  };
}

function assertLegalTransition(prev: SyncState, next: SyncState): void {
  assert.notEqual(prev, next, `Duplicate transition ${prev} -> ${next}`);
  assert.ok(
    !(prev === "DISCONNECTED" && next === "LIVE"),
    "DISCONNECTED must never jump directly to LIVE",
  );
  if (next === "LIVE") {
    assert.equal(prev, "SYNCING", `LIVE must come from SYNCING, got ${prev}`);
  }
  if (next === "SYNCING") {
    assert.ok(
      prev === "READY" || prev === "LIVE",
      `SYNCING must come from READY or LIVE, got ${prev}`,
    );
  }
}

interface SyncModel {
  clockMs: number;
  convs: Map<string, ServerConv>;
  snapshotMode: "normal" | "fail" | "regress";
  nextSnapshotGate: Deferred<ConversationState[]> | null;
  lastDeliveredSeq: Map<string, bigint>;
  maxObservedReadSeq: Map<string, bigint>;
  readJumpedAhead: Set<string>;
  lastMessageSentMsBySender: Map<string, number>;
  transitions: Array<{ from: SyncState; to: SyncState }>;
  deliveredTyping: TypingEvent[];
  errors: Error[];
  bufferOverflows: number;
}

function createHarness(options?: {
  maxBufferSize?: number;
  backlogThresholdMs?: number;
  coldStartTailLimit?: number;
  onMessageDelivered?: (msg: ChatMessage) => void;
}): { engine: SyncEngine; model: SyncModel } {
  const convs = new Map<string, ServerConv>();
  for (const spec of CONV_SPECS) {
    convs.set(spec.key, { spec, messages: [], readSeq: 0 });
  }
  const model: SyncModel = {
    clockMs: 1_700_000_000_000,
    convs,
    snapshotMode: "normal",
    nextSnapshotGate: null,
    lastDeliveredSeq: new Map(),
    maxObservedReadSeq: new Map(),
    readJumpedAhead: new Set(),
    lastMessageSentMsBySender: new Map(),
    transitions: [],
    deliveredTyping: [],
    errors: [],
    bufferOverflows: 0,
  };

  let currentState: SyncState = "DISCONNECTED";

  const dataSource: SyncDataSource = {
    async getUnreadSnapshot(): Promise<ConversationState[]> {
      if (model.nextSnapshotGate) {
        const gate = model.nextSnapshotGate;
        model.nextSnapshotGate = null;
        return gate.promise;
      }
      if (model.snapshotMode === "fail") {
        model.snapshotMode = "normal";
        throw new Error("injected snapshot failure");
      }
      const regress = model.snapshotMode === "regress";
      model.snapshotMode = "normal";
      return CONV_SPECS.map((spec) => {
        const conv = model.convs.get(spec.key)!;
        if (!regress) return makeState(conv);
        const regressedLatest = Math.max(0, conv.messages.length - 1);
        const regressedRead = Math.max(0, conv.readSeq - 1);
        return {
          ...makeState(conv),
          latestSeq: String(regressedLatest),
          readSeq: String(Math.min(regressedRead, regressedLatest)),
          unreadCount: Math.max(0, regressedLatest - regressedRead),
        };
      });
    },
    async getHistory(type, ref, query): Promise<ChatMessage[]> {
      const conv = model.convs.get(`${type}:${ref}`);
      if (!conv) return [];
      const after = seqBigInt(query?.afterSeq ?? "0");
      const limit = query?.limit ?? 50;
      return conv.messages
        .filter((m) => seqBigInt(m.convSeq) > after)
        .slice(0, limit);
    },
  };

  const engine = new SyncEngine({
    dataSource,
    periodicSnapshotMs: 0,
    syncRetryDelayMs: 60_000,
    maxBufferSize: options?.maxBufferSize ?? 64,
    backlogThresholdMs: options?.backlogThresholdMs ?? 30 * 60 * 1000,
    coldStartTailLimit: options?.coldStartTailLimit ?? 100,
    now: () => model.clockMs,
    onStateChange(next) {
      assertLegalTransition(currentState, next);
      model.transitions.push({ from: currentState, to: next });
      currentState = next;
    },
    onMessage(msg) {
      const key = `${msg.conversationType}:${msg.conversationRef}`;
      const seq = seqBigInt(msg.convSeq);
      const prev = model.lastDeliveredSeq.get(key) ?? 0n;
      assert.ok(
        seq > prev,
        `Delivered convSeq must strictly increase for ${key}: prev=${prev}, got=${seq}`,
      );
      if (prev > 0n && !model.readJumpedAhead.has(key)) {
        assert.equal(
          seq,
          prev + 1n,
          `Silent convSeq skip detected for ${key}: prev=${prev}, got=${seq}`,
        );
      }
      model.lastDeliveredSeq.set(key, seq);
      const conv = model.convs.get(key);
      assert.ok(conv, `Unknown conversation ${key}`);
      assert.ok(
        seq <= BigInt(conv.messages.length),
        `Delivered phantom seq=${seq} beyond server latest=${conv.messages.length} for ${key}`,
      );
      model.readJumpedAhead.delete(key);
      options?.onMessageDelivered?.(msg);
    },
    onConversationRead(state) {
      const key = `${state.conversationType}:${state.conversationRef}`;
      const readSeq = seqBigInt(state.readSeq);
      const prevMax = model.maxObservedReadSeq.get(key) ?? 0n;
      assert.ok(
        readSeq >= prevMax,
        `onConversationRead regressed for ${key}: prev=${prevMax}, got=${readSeq}`,
      );
      model.maxObservedReadSeq.set(key, readSeq);
    },
    onTyping(event) {
      model.deliveredTyping.push(event);
    },
    onBufferOverflow() {
      model.bufferOverflows += 1;
    },
    onError(err) {
      model.errors.push(err);
    },
  });

  return { engine, model };
}

function checkCursorInvariants(engine: SyncEngine, model: SyncModel): void {
  const cursors = engine.getCursors();
  for (const [key, cursor] of Object.entries(cursors)) {
    const readSeq = seqBigInt(cursor.lastReadSeq);
    const prevMax = model.maxObservedReadSeq.get(key) ?? 0n;
    assert.ok(
      readSeq >= prevMax,
      `Cursor readSeq regressed for ${key}: prev=${prevMax}, got=${readSeq}`,
    );
    model.maxObservedReadSeq.set(key, readSeq);
  }
}

function appendServerMessages(
  model: SyncModel,
  spec: ConvSpec,
  count: number,
): ChatMessage[] {
  const conv = model.convs.get(spec.key)!;
  const created: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    model.clockMs += 1_000;
    const msg = makeMessage(spec, conv.messages.length + 1, model.clockMs);
    conv.messages.push(msg);
    created.push(msg);
  }
  return created;
}

function recordInboundSenderTime(model: SyncModel, msg: ChatMessage): void {
  const sentMs = Date.parse(msg.sentAt);
  const prev = model.lastMessageSentMsBySender.get(msg.senderId) ?? 0;
  if (sentMs > prev) {
    model.lastMessageSentMsBySender.set(msg.senderId, sentMs);
  }
}

class ConnectCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    if (engine.state === "DISCONNECTED") {
      engine.setConnecting();
      assert.equal(engine.state, "CONNECTING");
    }
    checkCursorInvariants(engine, model);
  }
  toString(): string {
    return "Connect";
  }
}

class ReadyCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  constructor(private readonly mode: "normal" | "fail" | "regress") {}
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    // Regressed snapshots only trigger a retry loop; cap retries by returning normal on subsequent polls.
    model.snapshotMode = this.mode;
    await engine.handleReady();
    if (this.mode === "normal") {
      assert.equal(engine.state, "LIVE");
    }
    checkCursorInvariants(engine, model);
  }
  toString(): string {
    return `Ready(${this.mode})`;
  }
}

class DisconnectCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  constructor(private readonly deltaMs: number) {}
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    model.clockMs += this.deltaMs;
    engine.handleDisconnected("pbt-drop");
    assert.equal(engine.state, "DISCONNECTED");
    checkCursorInvariants(engine, model);
  }
  toString(): string {
    return `Disconnect(+${this.deltaMs}ms)`;
  }
}

class MessageEventCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  constructor(
    private readonly convIdx: number,
    private readonly kind: "in_order" | "duplicate" | "gap",
  ) {}
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    const spec = CONV_SPECS[this.convIdx];
    const conv = model.convs.get(spec.key)!;

    let msg: ChatMessage;
    if (this.kind === "duplicate" && conv.messages.length > 0) {
      msg = conv.messages[conv.messages.length - 1];
    } else if (this.kind === "gap") {
      const appended = appendServerMessages(model, spec, 2);
      // Skip the first message to force a convSeq gap relative to the engine.
      msg = appended[1];
    } else {
      msg = appendServerMessages(model, spec, 1)[0];
    }

    recordInboundSenderTime(model, msg);
    engine.handleMessageCreated(msg);

    // Drain any gap-repair sync triggered from LIVE before asserting settled cursors.
    if (this.kind === "gap" && engine.state === "SYNCING") {
      await new Promise((r) => setImmediate(r));
    }
    checkCursorInvariants(engine, model);
  }
  toString(): string {
    return `Message(${CONV_SPECS[this.convIdx].key},${this.kind})`;
  }
}

class ReadEventCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  constructor(
    private readonly convIdx: number,
    private readonly kind: "forward" | "regress",
  ) {}
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    const spec = CONV_SPECS[this.convIdx];
    const conv = model.convs.get(spec.key)!;
    const latest = conv.messages.length;

    if (this.kind === "forward") {
      if (latest === 0) {
        appendServerMessages(model, spec, 1);
      }
      const nextRead = Math.min(conv.readSeq + 1, conv.messages.length);
      const prevApplied = model.lastDeliveredSeq.get(spec.key) ?? 0n;
      if (
        BigInt(nextRead) > prevApplied &&
        (engine.state === "LIVE" ||
          engine.state === "SYNCING" ||
          engine.state === "READY")
      ) {
        model.readJumpedAhead.add(spec.key);
      }
      conv.readSeq = nextRead;
      engine.handleConversationRead(makeState(conv));
    } else {
      const beforeCount = model.maxObservedReadSeq.get(spec.key) ?? 0n;
      const regressed = Math.max(0, Number(beforeCount) - 1);
      const stateBefore = engine.state;
      engine.handleConversationRead(makeState(conv, regressed));
      if (stateBefore === "LIVE" && BigInt(regressed) < beforeCount) {
        await new Promise((r) => setImmediate(r));
      }
    }

    checkCursorInvariants(engine, model);
  }
  toString(): string {
    return `Read(${CONV_SPECS[this.convIdx].key},${this.kind})`;
  }
}

class TypingEventCmd implements fc.AsyncCommand<SyncModel, SyncEngine> {
  constructor(
    private readonly convIdx: number,
    private readonly stale: boolean,
  ) {}
  check(): boolean {
    return true;
  }
  async run(model: SyncModel, engine: SyncEngine): Promise<void> {
    const spec = CONV_SPECS[this.convIdx];
    const lastMsgMs = model.lastMessageSentMsBySender.get(spec.ref) ?? 0;
    const sentAtMs = this.stale
      ? Math.max(0, lastMsgMs - 1_000)
      : Math.max(model.clockMs + 1_000, lastMsgMs + 1_000);
    const beforeState = engine.state;
    const beforeCount = model.deliveredTyping.length;

    engine.handleTyping({
      senderId: spec.ref,
      sentAt: new Date(sentAtMs).toISOString(),
      expiresInMs: 5_000,
    });

    assert.equal(
      engine.state,
      beforeState,
      "Typing must never trigger SYNC state transitions",
    );
    if (this.stale && lastMsgMs > 0) {
      assert.equal(
        model.deliveredTyping.length,
        beforeCount,
        "Stale typing event must be dropped",
      );
    } else {
      assert.equal(
        model.deliveredTyping.length,
        beforeCount + 1,
        "Fresh typing event must bypass SYNC buffer and deliver immediately",
      );
    }
  }
  toString(): string {
    return `Typing(${CONV_SPECS[this.convIdx].key},stale=${this.stale})`;
  }
}

describe("L1 Transport: SyncEngine property-based invariants", () => {
  it("preserves state transitions, strict convSeq ordering, monotonic readSeq, and typing rules under random commands", async () => {
    const commandArb = fc.commands(
      [
        fc.constant(new ConnectCmd()),
        fc
          .constantFrom<"normal" | "fail" | "regress">(
            "normal",
            "fail",
            "regress",
          )
          .map((mode) => new ReadyCmd(mode)),
        fc
          .integer({ min: 0, max: 60 * 60 * 1000 })
          .map((ms) => new DisconnectCmd(ms)),
        fc
          .tuple(
            fc.integer({ min: 0, max: CONV_SPECS.length - 1 }),
            fc.constantFrom<"in_order" | "duplicate" | "gap">(
              "in_order",
              "duplicate",
              "gap",
            ),
          )
          .map(([idx, kind]) => new MessageEventCmd(idx, kind)),
        fc
          .tuple(
            fc.integer({ min: 0, max: CONV_SPECS.length - 1 }),
            fc.constantFrom<"forward" | "regress">("forward", "regress"),
          )
          .map(([idx, kind]) => new ReadEventCmd(idx, kind)),
        fc
          .tuple(
            fc.integer({ min: 0, max: CONV_SPECS.length - 1 }),
            fc.boolean(),
          )
          .map(([idx, stale]) => new TypingEventCmd(idx, stale)),
      ],
      { maxCommands: 25 },
    );

    await fc.assert(
      fc.asyncProperty(commandArb, async (cmds) => {
        const { engine, model } = createHarness();
        try {
          await fc.asyncModelRun(() => ({ model, real: engine }), cmds);
        } finally {
          engine.handleDisconnected("teardown");
        }
      }),
      { numRuns: 100 },
    );
  });

  it("clears buffered events on disconnect and preserves initial disconnectedAt across failed reconnects", async () => {
    const thresholdMs = 30 * 60 * 1000;
    const scenarioArb = fc.record({
      failedAttempts: fc.integer({ min: 1, max: 6 }),
      bufferedCount: fc.integer({ min: 1, max: 5 }),
      gapFraction: fc.double({ min: 0.25, max: 0.9, noNaN: true }),
    });

    await fc.assert(
      fc.asyncProperty(
        scenarioArb,
        async ({ failedAttempts, bufferedCount, gapFraction }) => {
          const spec = CONV_SPECS[0];
          const backlogFlags: Array<{ seq: string; isBacklog: boolean }> = [];
          const { engine, model } = createHarness({
            backlogThresholdMs: thresholdMs,
            onMessageDelivered(msg) {
              backlogFlags.push({
                seq: msg.convSeq,
                isBacklog: Boolean(msg.isBacklog),
              });
            },
          });

          try {
            // Establish LIVE baseline with seq=1.
            appendServerMessages(model, spec, 1);
            await engine.handleReady();
            assert.equal(engine.state, "LIVE");

            // Buffer events during an in-flight SYNCING pass, then disconnect before it resolves.
            const gate = createDeferred<ConversationState[]>();
            model.nextSnapshotGate = gate;
            const abandonedSync = engine.handleReady();
            for (let i = 0; i < bufferedCount; i += 1) {
              // Synthesize messages absent from the server to prove disconnect clears the buffer.
              engine.handleMessageCreated(
                makeMessage(spec, 100 + i, model.clockMs + i + 1),
              );
            }
            engine.handleDisconnected("drop-while-syncing");
            gate.resolve([makeState(model.convs.get(spec.key)!)]);
            await abandonedSync;

            // Advance past threshold across multiple failed reconnects while each hop stays below threshold.
            const perHopMs = Math.ceil(
              (thresholdMs * (1 + gapFraction)) / (failedAttempts + 1),
            );
            assert.ok(
              perHopMs < thresholdMs,
              "Each individual reconnect gap must stay below threshold",
            );
            for (let i = 0; i < failedAttempts; i += 1) {
              model.clockMs += perHopMs;
              engine.setConnecting();
              engine.handleDisconnected(`reconnect-fail-${i}`);
            }
            model.clockMs += perHopMs;

            // Re-establish LIVE with server seq=2; total elapsed time since initial drop exceeds threshold.
            appendServerMessages(model, spec, 1);
            backlogFlags.length = 0;
            await engine.handleReady();

            assert.equal(engine.state, "LIVE");
            assert.deepEqual(
              backlogFlags.map((f) => f.seq),
              ["2"],
              "Pre-disconnect buffered events must not leak after reconnect",
            );
            assert.equal(
              backlogFlags[0].isBacklog,
              true,
              "Initial disconnectedAt must survive repeated failed reconnects",
            );
          } finally {
            engine.handleDisconnected("teardown");
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("triggers onBufferOverflow once buffered events exceed maxBufferSize while SYNCING", async () => {
    const arb = fc.record({
      maxBufferSize: fc.integer({ min: 1, max: 12 }),
      events: fc.array(fc.constantFrom<"message" | "read">("message", "read"), {
        minLength: 1,
        maxLength: 30,
      }),
    });

    await fc.assert(
      fc.asyncProperty(arb, async ({ maxBufferSize, events }) => {
        const { engine, model } = createHarness({ maxBufferSize });
        const spec = CONV_SPECS[0];
        const gate = createDeferred<ConversationState[]>();
        model.nextSnapshotGate = gate;

        try {
          const syncPromise = engine.handleReady();
          assert.equal(engine.state, "SYNCING");

          for (let i = 0; i < events.length; i += 1) {
            if (events[i] === "message") {
              engine.handleMessageCreated(
                makeMessage(spec, i + 1, model.clockMs + i + 1),
              );
            } else {
              engine.handleConversationRead({
                conversationId: spec.id,
                conversationType: spec.type,
                conversationRef: spec.ref,
                readSeq: "0",
                latestSeq: String(i + 1),
                unreadCount: i + 1,
                latestMessage: null,
              });
            }
          }

          // Each (maxBufferSize + 1) events overflows and resets the buffer to empty.
          const expectedOverflows = Math.floor(
            events.length / (maxBufferSize + 1),
          );
          assert.equal(model.bufferOverflows, expectedOverflows);

          engine.handleDisconnected("cleanup");
          gate.resolve([]);
          await syncPromise;
        } finally {
          engine.handleDisconnected("teardown");
        }
      }),
      { numRuns: 100 },
    );
  });

  it("advances latestSeq to finalApplied when cold-start history outruns snapshot targetLatest", async () => {
    const spec = CONV_SPECS[0];
    const delivered: ChatMessage[] = [];
    const { engine, model } = createHarness({
      onMessageDelivered(msg) {
        delivered.push(msg);
      },
    });
    // Server has m1 and m2, while snapshot regresses latestSeq to 1.
    const [, m2] = appendServerMessages(model, spec, 2);
    model.snapshotMode = "regress";

    try {
      await engine.handleReady();
      assert.equal(engine.state, "LIVE");
      assert.deepEqual(
        delivered.map((m) => m.convSeq),
        ["1", "2"],
      );
      const cursor = engine.getCursors()[spec.key];
      assert.equal(cursor.lastAppliedSeq, "2");
      assert.equal(cursor.latestSeq, "2");
      const unreadBefore = cursor.unreadCount;

      engine.handleMessageCreated(m2);
      assert.equal(delivered.length, 2);
      assert.equal(engine.getCursors()[spec.key].unreadCount, unreadBefore);
    } finally {
      engine.handleDisconnected("teardown");
    }
  });

  it("does not re-deliver or double-count unread when persisted cursor has latestSeq < lastAppliedSeq", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-sync-corrupt-"));
    const cursorsFile = path.join(tmpDir, "sync-cursors.json");
    const spec = CONV_SPECS[0];
    const delivered: ChatMessage[] = [];

    fs.writeFileSync(
      cursorsFile,
      JSON.stringify({
        [spec.key]: {
          conversationId: spec.id,
          conversationType: spec.type,
          conversationRef: spec.ref,
          lastAppliedSeq: "2",
          lastReadSeq: "0",
          latestSeq: "1",
          unreadCount: 1,
          lastSnapshotAt: new Date(1_700_000_000_000).toISOString(),
        },
      }),
      "utf8",
    );

    const engine = new SyncEngine({
      cursorsFile,
      periodicSnapshotMs: 0,
      dataSource: {
        async getUnreadSnapshot() {
          return [];
        },
        async getHistory() {
          return [];
        },
      },
      onMessage(msg) {
        delivered.push(msg);
      },
    });

    try {
      await engine.handleReady();
      assert.equal(engine.state, "LIVE");
      assert.equal(engine.getCursors()[spec.key].latestSeq, "1");
      assert.equal(engine.getCursors()[spec.key].lastAppliedSeq, "2");

      engine.handleMessageCreated(makeMessage(spec, 2, 1_700_000_002_000));
      assert.equal(delivered.length, 0);
      assert.equal(engine.getCursors()[spec.key].unreadCount, 1);

      engine.handleMessageCreated(makeMessage(spec, 3, 1_700_000_003_000));
      assert.deepEqual(
        delivered.map((m) => m.convSeq),
        ["3"],
      );
      assert.equal(engine.getCursors()[spec.key].latestSeq, "3");
      assert.equal(engine.getCursors()[spec.key].lastAppliedSeq, "3");
      assert.equal(engine.getCursors()[spec.key].unreadCount, 2);
    } finally {
      engine.handleDisconnected("teardown");
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
