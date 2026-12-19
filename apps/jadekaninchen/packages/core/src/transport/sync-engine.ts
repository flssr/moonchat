import { readJsonSafe, writeJsonAtomic } from "../storage/atomic-fs.js";
import {
  makeConversationKey,
  type ChatMessage,
  type ConversationState,
  type ConversationType,
  type HistoryQuery,
  type SyncCursorMap,
  type SyncCursorRecord,
  type SyncState,
  type TypingEvent,
} from "../types.js";

export function seqBigInt(
  seq: string | number | bigint | null | undefined,
): bigint {
  if (seq === null || seq === undefined || seq === "") return 0n;
  try {
    return BigInt(seq);
  } catch {
    return 0n;
  }
}

type BufferedEvent =
  | { kind: "message"; message: ChatMessage }
  | { kind: "read"; state: ConversationState };

export interface SyncDataSource {
  getUnreadSnapshot(): Promise<ConversationState[]>;
  getHistory(
    type: ConversationType,
    ref: string,
    query?: HistoryQuery,
  ): Promise<ChatMessage[]>;
}

export interface SyncEngineOptions {
  cursorsFile?: string;
  dataSource: SyncDataSource;
  maxBufferSize?: number;
  backlogThresholdMs?: number;
  periodicSnapshotMs?: number;
  maxHistoryPagesPerConv?: number;
  /** Max recent messages fetched on cold-start when no cursor exists yet (all tagged isBacklog=true). */
  coldStartTailLimit?: number;
  /** Initial retry delay in ms if SYNC fails to converge (doubles up to 30s). */
  syncRetryDelayMs?: number;
  now?: () => number;
  onStateChange?: (state: SyncState, detail?: string) => void;
  onMessage?: (message: ChatMessage) => void;
  onConversationRead?: (state: ConversationState) => void;
  onTyping?: (event: TypingEvent) => void;
  onBufferOverflow?: () => void;
  onError?: (error: Error) => void;
}

/**
 * Implements the MondChat Dispatch SYNC contract (`docs/truth/frontend/dispatch-sync.md`):
 *   DISCONNECTED -> CONNECTING -> READY -> SYNCING -> LIVE
 * - Bounded realtime event buffer during SYNCING (MessageCreated & ConversationRead only)
 * - Monotonic full-state replacement (discards regressed snapshots/reads and resyncs)
 * - Gap repair via `unread-snapshot` + `after_seq`
 * - Atomic persistence to `sync-cursors.json`
 * - Typing bypasses SYNC buffer and drops stale events
 */
export class SyncEngine {
  private readonly cursorsFile?: string;
  private readonly dataSource: SyncDataSource;
  private readonly maxBufferSize: number;
  private readonly backlogThresholdMs: number;
  private readonly periodicSnapshotMs: number;
  private readonly maxHistoryPagesPerConv: number;
  private readonly coldStartTailLimit: number;
  private readonly syncRetryDelayMs: number;
  private readonly now: () => number;
  private readonly callbacks: Pick<
    SyncEngineOptions,
    | "onStateChange"
    | "onMessage"
    | "onConversationRead"
    | "onTyping"
    | "onBufferOverflow"
    | "onError"
  >;

  private _state: SyncState = "DISCONNECTED";
  private cursors: SyncCursorMap = {};
  private lastOnlineAtMs: number | null = null;
  private buffer: BufferedEvent[] = [];
  private syncInFlight: Promise<void> | null = null;
  private pendingResync = false;
  private generation = 0;
  private disconnectedAt: number | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private syncRetryTimer: NodeJS.Timeout | null = null;
  private syncRetryAttempt = 0;
  private lastMessageTimeBySender = new Map<string, number>();
  private recheckedExhausted = new Set<string>();

  constructor(options: SyncEngineOptions) {
    this.cursorsFile = options.cursorsFile;
    this.dataSource = options.dataSource;
    this.maxBufferSize = options.maxBufferSize ?? 500;
    this.backlogThresholdMs = options.backlogThresholdMs ?? 30 * 60 * 1000;
    this.periodicSnapshotMs = options.periodicSnapshotMs ?? 60_000;
    this.maxHistoryPagesPerConv = options.maxHistoryPagesPerConv ?? 20;
    this.coldStartTailLimit = Math.max(0, options.coldStartTailLimit ?? 20);
    this.syncRetryDelayMs = Math.max(50, options.syncRetryDelayMs ?? 2_000);
    this.now = options.now ?? (() => Date.now());
    this.callbacks = {
      onStateChange: options.onStateChange,
      onMessage: options.onMessage,
      onConversationRead: options.onConversationRead,
      onTyping: options.onTyping,
      onBufferOverflow: options.onBufferOverflow,
      onError: options.onError,
    };
    this.loadCursors();
  }

  get state(): SyncState {
    return this._state;
  }

  getCursors(): SyncCursorMap {
    return JSON.parse(JSON.stringify(this.cursors)) as SyncCursorMap;
  }

  setConnecting(): void {
    this.transition("CONNECTING");
  }

  /**
   * Called synchronously from Dispatch READY handler.
   * Enters READY -> SYNCING immediately, opens the bounded event buffer,
   * and starts `unread-snapshot` + `after_seq` reconciliation.
   */
  handleReady(): Promise<void> {
    this.generation += 1;
    this.stopSyncRetryTimer();
    this.syncRetryAttempt = 0;
    this.buffer = [];
    this.transition("READY");
    this.transition("SYNCING", "initial-sync");
    return this.triggerSync(this.generation);
  }

  handleDisconnected(reason?: string): void {
    this.generation += 1;
    this.stopPeriodicSnapshot();
    this.stopSyncRetryTimer();
    this.buffer = [];
    this.pendingResync = false;
    this.recheckedExhausted.clear();
    // B2: Only record the initial drop timestamp when leaving LIVE/SYNCING/READY;
    // NEVER overwrite `disconnectedAt` on repeated CONNECTING -> DISCONNECTED reconnect failures!
    if (
      (this._state === "LIVE" ||
        this._state === "SYNCING" ||
        this._state === "READY") &&
      this.disconnectedAt === null
    ) {
      this.disconnectedAt = this.now();
    }
    this.transition("DISCONNECTED", reason);
  }

  handleMessageCreated(message: ChatMessage): void {
    const sentMs = Date.parse(message.sentAt);
    if (Number.isFinite(sentMs)) {
      const prev = this.lastMessageTimeBySender.get(message.senderId) ?? 0;
      if (sentMs > prev) {
        this.lastMessageTimeBySender.set(message.senderId, sentMs);
      }
    }

    if (this._state === "SYNCING" || this._state === "READY") {
      this.pushToBuffer({ kind: "message", message });
      return;
    }

    if (this._state !== "LIVE") {
      return;
    }

    const result = this.applyRealtimeMessage(message, false);
    if (result === "gap") {
      // Gap detected (conv_seq > latest_seq + 1): enter SYNCING, buffer this event, repair.
      this.transition(
        "SYNCING",
        `gap:${message.conversationType}:${message.conversationRef}`,
      );
      this.pushToBuffer({ kind: "message", message });
      this.safeTriggerSync(this.generation);
    }
  }

  handleConversationRead(state: ConversationState): void {
    if (this._state === "SYNCING" || this._state === "READY") {
      this.pushToBuffer({ kind: "read", state });
      return;
    }

    if (this._state !== "LIVE") {
      return;
    }

    const ok = this.applyConversationRead(state);
    if (!ok) {
      // Regressed state: discard and resync.
      this.transition(
        "SYNCING",
        `read-regression:${state.conversationType}:${state.conversationRef}`,
      );
      this.safeTriggerSync(this.generation);
    }
  }

  handleTyping(event: TypingEvent): void {
    // Typing bypasses SYNC buffer and never triggers gap repair.
    const sentMs = Date.parse(event.sentAt);
    const lastMsgMs = this.lastMessageTimeBySender.get(event.senderId) ?? 0;
    if (Number.isFinite(sentMs) && lastMsgMs > 0 && sentMs <= lastMsgMs) {
      return;
    }
    this.callbacks.onTyping?.(event);
  }

  /**
   * Records a local outbound message or REST read update so local cursor stays consistent.
   */
  recordLocalSentMessage(message: {
    conversationId: string;
    conversationType: ConversationType;
    conversationRef: string;
    convSeq: string;
  }): void {
    const key = makeConversationKey(
      message.conversationType,
      message.conversationRef,
    );
    const existing = this.cursors[key];
    const seq = seqBigInt(message.convSeq);
    if (!existing) {
      this.cursors[key] = {
        conversationId: message.conversationId,
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        lastAppliedSeq: message.convSeq,
        lastReadSeq: "0",
        latestSeq: message.convSeq,
        unreadCount: 0,
        lastSnapshotAt: new Date(this.now()).toISOString(),
      };
      this.saveCursors();
      return;
    }
    if (seq === seqBigInt(existing.latestSeq) + 1n) {
      existing.latestSeq = message.convSeq;
      if (seq > seqBigInt(existing.lastAppliedSeq)) {
        existing.lastAppliedSeq = message.convSeq;
      }
      this.saveCursors();
    }
  }

  recordLocalReadState(state: ConversationState): void {
    this.applyConversationRead(state);
  }

  private pushToBuffer(event: BufferedEvent): void {
    if (this.buffer.length >= this.maxBufferSize) {
      this.buffer = [];
      this.callbacks.onError?.(
        new Error(
          `SYNC event buffer overflow (limit=${this.maxBufferSize}); forcing reconnect`,
        ),
      );
      this.callbacks.onBufferOverflow?.();
      return;
    }
    this.buffer.push(event);
  }

  private triggerSync(gen: number): Promise<void> {
    // B1: If an older generation's sync is still in flight, wait for it to unwind
    // and guarantee the latest generation runs to completion (never drop a reconnect sync!).
    if (this.syncInFlight) {
      this.pendingResync = true;
      return this.syncInFlight.then(() => {
        if (this._state === "SYNCING" && gen === this.generation) {
          return this.triggerSync(this.generation);
        }
      });
    }

    const run = this.runSyncLoop(gen).finally(() => {
      if (this.syncInFlight === run) {
        this.syncInFlight = null;
      }
      if (
        this._state === "SYNCING" &&
        (this.pendingResync || gen !== this.generation)
      ) {
        this.pendingResync = false;
        this.safeTriggerSync(this.generation);
      }
    });
    this.syncInFlight = run;
    return run;
  }

  private safeTriggerSync(gen: number): void {
    void this.triggerSync(gen).catch((err) => {
      this.callbacks.onError?.(
        err instanceof Error ? err : new Error(String(err)),
      );
    });
  }

  private scheduleSyncRetry(gen: number): void {
    if (
      gen !== this.generation ||
      this._state !== "SYNCING" ||
      this.syncRetryTimer
    ) {
      return;
    }
    const delay = Math.min(
      30_000,
      this.syncRetryDelayMs * Math.pow(2, this.syncRetryAttempt),
    );
    this.syncRetryAttempt += 1;
    this.syncRetryTimer = setTimeout(() => {
      this.syncRetryTimer = null;
      if (gen === this.generation && this._state === "SYNCING") {
        this.safeTriggerSync(gen);
      }
    }, delay);
    this.syncRetryTimer.unref?.();
  }

  private stopSyncRetryTimer(): void {
    if (this.syncRetryTimer) {
      clearTimeout(this.syncRetryTimer);
      this.syncRetryTimer = null;
    }
  }

  private async runSyncLoop(gen: number): Promise<void> {
    let attempts = 0;
    const maxSyncLoops = 5;

    while (gen === this.generation && attempts < maxSyncLoops) {
      attempts += 1;
      this.pendingResync = false;

      // Capture committed baseline (never advanced by buffered events).
      const baseline = this.getCursors();
      const effectiveDisconnectedAt =
        this.disconnectedAt ?? this.lastOnlineAtMs;
      const disconnectDuration =
        effectiveDisconnectedAt !== null
          ? Math.max(0, this.now() - effectiveDisconnectedAt)
          : 0;
      const isLongDisconnect =
        effectiveDisconnectedAt !== null &&
        disconnectDuration > this.backlogThresholdMs;

      let snapshot: ConversationState[];
      try {
        snapshot = await this.dataSource.getUnreadSnapshot();
      } catch (err) {
        if (gen !== this.generation) return;
        this.callbacks.onError?.(
          err instanceof Error ? err : new Error(String(err)),
        );
        // B1 + A: Never reject handleReady or stay stuck in SYNCING; schedule bounded retry.
        this.scheduleSyncRetry(gen);
        return;
      }

      if (gen !== this.generation) return;

      let needsRetry = false;
      let needsBackoffRetry = false;
      const snapshotAt = new Date(this.now()).toISOString();

      try {
        for (const state of snapshot) {
          const key = makeConversationKey(
            state.conversationType,
            state.conversationRef,
          );
          const base = baseline[key];
          if (base) {
            // Monotonic check against committed baseline.
            if (
              seqBigInt(state.latestSeq) < seqBigInt(base.latestSeq) ||
              seqBigInt(state.readSeq) < seqBigInt(base.lastReadSeq)
            ) {
              // Discard regressed conversation snapshot; preserve buffer and retry.
              needsRetry = true;
              continue;
            }
          }

          const isColdStart = !base;
          const snapshotReadSeq = seqBigInt(state.readSeq);
          // E: On cold-start without local cursor, use snapshot's readSeq as the baseline
          // so already-read messages are NEVER fetched or replayed.
          const prevApplied = base
            ? seqBigInt(base.lastAppliedSeq)
            : snapshotReadSeq;
          const targetLatest = seqBigInt(state.latestSeq);
          const pageBudgetMsgs = BigInt(this.maxHistoryPagesPerConv * 50);

          // Repair missing messages if snapshot.latest_seq > local lastAppliedSeq.
          let repair: {
            cursor: bigint;
            status:
              | "caught_up"
              | "page_cap"
              | "short_page"
              | "no_progress"
              | "empty_gap";
          } = {
            cursor: prevApplied,
            status: "caught_up",
          };
          if (targetLatest > prevApplied) {
            if (isColdStart) {
              // B2 + E + R4: Cold-start without cursor -> anchor at max(readSeq, latest - tailLimit),
              // pull recent unread tail tagged `isBacklog: true`, and ALWAYS honor repairGap's returned cursor/status!
              if (this.coldStartTailLimit > 0) {
                const tailFloor =
                  targetLatest > BigInt(this.coldStartTailLimit)
                    ? targetLatest - BigInt(this.coldStartTailLimit)
                    : 0n;
                const tailStart =
                  tailFloor > snapshotReadSeq ? tailFloor : snapshotReadSeq;
                repair = await this.repairGap(
                  gen,
                  state.conversationType,
                  state.conversationRef,
                  tailStart,
                  targetLatest,
                  true,
                );
                if (gen !== this.generation) return;
              } else {
                repair = { cursor: targetLatest, status: "caught_up" };
              }
            } else if (
              isLongDisconnect &&
              targetLatest - prevApplied > pageBudgetMsgs
            ) {
              // B2 + S1 + R4: Long disconnect with huge backlog (> pageBudgetMsgs) -> pull recent tail as backlog
              // and honor repairGap's returned cursor/status.
              const tailStart =
                this.coldStartTailLimit > 0 &&
                targetLatest > BigInt(this.coldStartTailLimit)
                  ? targetLatest - BigInt(this.coldStartTailLimit)
                  : prevApplied;
              repair = await this.repairGap(
                gen,
                state.conversationType,
                state.conversationRef,
                tailStart,
                targetLatest,
                true,
              );
              if (gen !== this.generation) return;
            } else {
              repair = await this.repairGap(
                gen,
                state.conversationType,
                state.conversationRef,
                prevApplied,
                targetLatest,
                isLongDisconnect,
              );
              if (gen !== this.generation) return;
            }
          }

          const finalApplied =
            repair.cursor > prevApplied ? repair.cursor : prevApplied;
          let committedLatest: bigint;
          let historyExhaustedTargetSeq: string | undefined;

          if (repair.status === "page_cap" || repair.status === "short_page") {
            // S1 + R5: Hit per-pass page cap OR short page (<50) while cursor < targetLatest ->
            // NEVER advance latestSeq past finalApplied; keep retrying until caught up!
            committedLatest = finalApplied;
            needsRetry = true;
          } else if (repair.status === "no_progress") {
            // Anomaly: server returned rows without advancing cursor while cursor < targetLatest.
            // NEVER advance latestSeq to targetLatest; alert and schedule backoff retry.
            this.callbacks.onError?.(
              new Error(
                `SYNC history made no progress for ${key}: applied=${finalApplied.toString()}, snapshot_latest=${targetLatest.toString()}`,
              ),
            );
            committedLatest = finalApplied;
            needsBackoffRetry = true;
          } else if (repair.status === "empty_gap") {
            if (state.unreadCount > 0) {
              // (a) Transient empty page while snapshot still reports unread messages:
              // NEVER advance latestSeq to targetLatest; keep latestSeq at finalApplied and retry with backoff.
              this.callbacks.onError?.(
                new Error(
                  `SYNC empty page while unread remains for ${key}: applied=${finalApplied.toString()}, snapshot_latest=${targetLatest.toString()}, unread=${state.unreadCount}`,
                ),
              );
              committedLatest = finalApplied;
              needsBackoffRetry = true;
            } else {
              // Explicit 0-unread empty gap (e.g. invisible pre-join room history):
              // Keep honest lastAppliedSeq, record historyExhaustedTargetSeq for periodic re-verification, and alert.
              this.callbacks.onError?.(
                new Error(
                  `SYNC visible history exhausted (empty page) for ${key}: applied=${finalApplied.toString()}, snapshot_latest=${targetLatest.toString()}`,
                ),
              );
              historyExhaustedTargetSeq = targetLatest.toString();
              committedLatest = targetLatest;
            }
          } else {
            // 'caught_up': repairGap may advance past snapshot targetLatest.
            committedLatest =
              finalApplied > targetLatest ? finalApplied : targetLatest;
          }

          const committedRead =
            snapshotReadSeq > committedLatest
              ? committedLatest
              : snapshotReadSeq;

          this.cursors[key] = {
            conversationId: state.conversationId,
            conversationType: state.conversationType,
            conversationRef: state.conversationRef,
            lastAppliedSeq: finalApplied.toString(),
            lastReadSeq: committedRead.toString(),
            latestSeq: committedLatest.toString(),
            unreadCount: state.unreadCount,
            lastSnapshotAt: snapshotAt,
            ...(historyExhaustedTargetSeq ? { historyExhaustedTargetSeq } : {}),
          };
        }
      } catch (err) {
        if (gen !== this.generation) return;
        this.callbacks.onError?.(
          err instanceof Error ? err : new Error(String(err)),
        );
        // A: Catch repairGap/getHistory 503/network errors so daemon never dies on unhandledRejection.
        this.scheduleSyncRetry(gen);
        return;
      }

      this.saveCursors();

      if (needsBackoffRetry) {
        this.scheduleSyncRetry(gen);
        return;
      }

      if (needsRetry) {
        // Keep buffer intact and continue repairing/re-snapshotting.
        continue;
      }

      // Drain buffered events accrued during SYNCING.
      const queued = this.buffer.splice(0, this.buffer.length);
      let gapDuringDrain = false;

      for (const item of queued) {
        if (gen !== this.generation) return;
        if (item.kind === "read") {
          const ok = this.applyConversationRead(item.state);
          if (!ok) {
            gapDuringDrain = true;
          }
        } else {
          const res = this.applyRealtimeMessage(item.message, false);
          if (res === "gap") {
            // Put back into buffer for the next repair cycle.
            this.buffer.push(item);
            gapDuringDrain = true;
          }
        }
      }

      if (gapDuringDrain || this.pendingResync || this.buffer.length > 0) {
        continue;
      }

      // All snapshots applied, buffer drained, zero unresolved gaps -> LIVE!
      this.disconnectedAt = null;
      this.lastOnlineAtMs = this.now();
      this.syncRetryAttempt = 0;
      this.stopSyncRetryTimer();
      this.saveCursors();
      this.transition("LIVE");
      this.startPeriodicSnapshot(gen);
      return;
    }

    if (gen === this.generation && this._state !== "LIVE") {
      this.callbacks.onError?.(
        new Error(
          "SYNC failed to converge after max retries; scheduling retry",
        ),
      );
      this.scheduleSyncRetry(gen);
    }
  }

  private async repairGap(
    gen: number,
    type: ConversationType,
    ref: string,
    afterSeq: bigint,
    targetLatest: bigint,
    isBacklog: boolean,
  ): Promise<{
    cursor: bigint;
    status:
      | "caught_up"
      | "page_cap"
      | "short_page"
      | "no_progress"
      | "empty_gap";
  }> {
    let cursor = afterSeq;
    for (let page = 0; page < this.maxHistoryPagesPerConv; page += 1) {
      if (gen !== this.generation) {
        return {
          cursor,
          status: cursor >= targetLatest ? "caught_up" : "page_cap",
        };
      }
      const fetched = await this.dataSource.getHistory(type, ref, {
        afterSeq: cursor.toString(),
        limit: 50,
      });
      if (gen !== this.generation) {
        return {
          cursor,
          status: cursor >= targetLatest ? "caught_up" : "page_cap",
        };
      }
      if (!fetched.length) {
        return {
          cursor,
          status: cursor >= targetLatest ? "caught_up" : "empty_gap",
        };
      }

      // Sort ascending by conv_seq to ensure strict visible ordering.
      const sorted = [...fetched].sort((a, b) => {
        const diff = seqBigInt(a.convSeq) - seqBigInt(b.convSeq);
        return diff < 0n ? -1 : diff > 0n ? 1 : 0;
      });

      let progressed = false;
      for (const msg of sorted) {
        const seq = seqBigInt(msg.convSeq);
        if (seq <= cursor) continue;
        cursor = seq;
        progressed = true;
        this.callbacks.onMessage?.({ ...msg, isBacklog });
      }

      if (cursor >= targetLatest) {
        return { cursor, status: "caught_up" };
      }
      if (!progressed) {
        // Anomaly: non-empty response did not advance cursor; do NOT treat as exhausted!
        return { cursor, status: "no_progress" };
      }
      if (fetched.length < 50) {
        // Short page while cursor < targetLatest: save progress and retry, NEVER jump latestSeq!
        return { cursor, status: "short_page" };
      }
    }
    return {
      cursor,
      status: cursor >= targetLatest ? "caught_up" : "page_cap",
    };
  }

  private applyRealtimeMessage(
    message: ChatMessage,
    isBacklog: boolean,
  ): "applied" | "duplicate" | "gap" {
    const key = makeConversationKey(
      message.conversationType,
      message.conversationRef,
    );
    const existing = this.cursors[key];
    const msgSeq = seqBigInt(message.convSeq);

    if (!existing) {
      if (msgSeq > 1n) {
        return "gap";
      }
      this.cursors[key] = {
        conversationId: message.conversationId,
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        lastAppliedSeq: message.convSeq,
        lastReadSeq: "0",
        latestSeq: message.convSeq,
        unreadCount: Math.max(0, message.unreadDelta),
        lastSnapshotAt: new Date(this.now()).toISOString(),
      };
      this.saveCursors();
      this.callbacks.onMessage?.({ ...message, isBacklog });
      return "applied";
    }

    const localLatest = seqBigInt(existing.latestSeq);
    const localApplied = seqBigInt(existing.lastAppliedSeq);
    // Guard against persisted cursors where latestSeq lagged behind lastAppliedSeq.
    const watermark = localApplied > localLatest ? localApplied : localLatest;
    if (msgSeq <= watermark) return "duplicate";
    if (msgSeq === watermark + 1n) {
      existing.latestSeq = message.convSeq;
      existing.lastAppliedSeq = message.convSeq;
      existing.unreadCount = Math.max(
        0,
        existing.unreadCount + message.unreadDelta,
      );
      this.lastOnlineAtMs = this.now();
      this.saveCursors();
      this.callbacks.onMessage?.({ ...message, isBacklog });
      return "applied";
    }
    // msgSeq > localLatest + 1 -> gap!
    return "gap";
  }

  private applyConversationRead(state: ConversationState): boolean {
    const key = makeConversationKey(
      state.conversationType,
      state.conversationRef,
    );
    const existing = this.cursors[key];
    if (existing) {
      if (
        seqBigInt(state.readSeq) < seqBigInt(existing.lastReadSeq) ||
        seqBigInt(state.latestSeq) < seqBigInt(existing.latestSeq)
      ) {
        return false;
      }
    }
    const prevApplied = existing ? seqBigInt(existing.lastAppliedSeq) : 0n;
    const readSeqBi = seqBigInt(state.readSeq);
    this.cursors[key] = {
      conversationId: state.conversationId,
      conversationType: state.conversationType,
      conversationRef: state.conversationRef,
      lastAppliedSeq: (readSeqBi > prevApplied
        ? readSeqBi
        : prevApplied
      ).toString(),
      lastReadSeq: state.readSeq,
      latestSeq: state.latestSeq,
      unreadCount: state.unreadCount,
      lastSnapshotAt: new Date(this.now()).toISOString(),
    };
    this.saveCursors();
    this.callbacks.onConversationRead?.(state);
    return true;
  }

  private startPeriodicSnapshot(gen: number): void {
    this.stopPeriodicSnapshot();
    if (this.periodicSnapshotMs <= 0) return;
    this.periodicTimer = setInterval(() => {
      if (gen !== this.generation || this._state !== "LIVE") return;
      void this.calibrateFromPeriodicSnapshot(gen);
    }, this.periodicSnapshotMs);
    this.periodicTimer.unref?.();
  }

  private async calibrateFromPeriodicSnapshot(gen: number): Promise<void> {
    try {
      const snapshot = await this.dataSource.getUnreadSnapshot();
      if (gen !== this.generation || this._state !== "LIVE") return;
      for (const state of snapshot) {
        const key = makeConversationKey(
          state.conversationType,
          state.conversationRef,
        );
        const existing = this.cursors[key];
        const localLatest = existing ? seqBigInt(existing.latestSeq) : 0n;
        const localApplied = existing ? seqBigInt(existing.lastAppliedSeq) : 0n;
        const remoteLatest = seqBigInt(state.latestSeq);

        if (remoteLatest > localLatest) {
          // Missed tail event exposed by periodic snapshot -> enter SYNCING to repair!
          this.transition("SYNCING", `periodic-gap:${key}`);
          this.safeTriggerSync(gen);
          return;
        }

        if (existing && remoteLatest > localApplied && state.unreadCount > 0) {
          // Unread messages exist beyond lastAppliedSeq -> roll latestSeq back and repair.
          existing.latestSeq = existing.lastAppliedSeq;
          delete existing.historyExhaustedTargetSeq;
          this.saveCursors();
          this.transition("SYNCING", `periodic-unread-mismatch:${key}`);
          this.safeTriggerSync(gen);
          return;
        }

        if (
          existing?.historyExhaustedTargetSeq &&
          remoteLatest > localApplied
        ) {
          // (a) Re-verify historyExhaustedTargetSeq once in LIVE so a transient 0-unread empty page still recovers.
          const checkKey = `${key}@${existing.historyExhaustedTargetSeq}`;
          if (!this.recheckedExhausted.has(checkKey)) {
            this.recheckedExhausted.add(checkKey);
            const probe = await this.dataSource.getHistory(
              state.conversationType,
              state.conversationRef,
              { afterSeq: existing.lastAppliedSeq, limit: 1 },
            );
            if (gen !== this.generation || this._state !== "LIVE") return;
            if (probe.length > 0) {
              existing.latestSeq = existing.lastAppliedSeq;
              delete existing.historyExhaustedTargetSeq;
              this.saveCursors();
              this.transition("SYNCING", `periodic-exhausted-recheck:${key}`);
              this.safeTriggerSync(gen);
              return;
            }
          }
        }
      }
    } catch {
      // Best-effort calibration; next tick retries.
    }
  }

  private stopPeriodicSnapshot(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  private transition(next: SyncState, detail?: string): void {
    if (this._state === next) return;
    this._state = next;
    this.callbacks.onStateChange?.(next, detail);
  }

  private loadCursors(): void {
    if (!this.cursorsFile) return;
    const loaded = readJsonSafe<Record<string, unknown>>(this.cursorsFile, {});
    if (!loaded || typeof loaded !== "object") return;
    const meta = loaded.__meta as { lastOnlineAt?: string } | undefined;
    if (meta?.lastOnlineAt) {
      const parsed = Date.parse(meta.lastOnlineAt);
      if (Number.isFinite(parsed)) {
        this.lastOnlineAtMs = parsed;
      }
    }
    const clean: SyncCursorMap = {};
    for (const [k, v] of Object.entries(loaded)) {
      if (k === "__meta" || !v || typeof v !== "object") continue;
      clean[k] = v as SyncCursorRecord;
    }
    this.cursors = clean;
  }

  private saveCursors(): void {
    if (!this.cursorsFile) return;
    const payload: Record<string, unknown> = { ...this.cursors };
    if (this.lastOnlineAtMs !== null) {
      payload.__meta = {
        lastOnlineAt: new Date(this.lastOnlineAtMs).toISOString(),
      };
    }
    try {
      writeJsonAtomic(this.cursorsFile, payload);
    } catch (err) {
      // (b) Never let disk/EISDIR/ENOSPC cursor save failures reject triggerSync and crash the daemon.
      const error = err instanceof Error ? err : new Error(String(err));
      this.callbacks.onError?.(
        new Error(
          `SYNC failed to persist cursors (${this.cursorsFile}): ${error.message}`,
        ),
      );
    }
  }
}
