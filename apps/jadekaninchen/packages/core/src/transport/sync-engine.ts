import { readJsonSafe, writeJsonAtomic } from '../storage/atomic-fs.js';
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
} from '../types.js';

export function seqBigInt(seq: string | number | bigint | null | undefined): bigint {
  if (seq === null || seq === undefined || seq === '') return 0n;
  try {
    return BigInt(seq);
  } catch {
    return 0n;
  }
}

type BufferedEvent =
  | { kind: 'message'; message: ChatMessage }
  | { kind: 'read'; state: ConversationState };

export interface SyncDataSource {
  getUnreadSnapshot(): Promise<ConversationState[]>;
  getHistory(type: ConversationType, ref: string, query?: HistoryQuery): Promise<ChatMessage[]>;
}

export interface SyncEngineOptions {
  cursorsFile?: string;
  dataSource: SyncDataSource;
  maxBufferSize?: number;
  backlogThresholdMs?: number;
  periodicSnapshotMs?: number;
  maxHistoryPagesPerConv?: number;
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
  private readonly now: () => number;
  private readonly callbacks: Pick<
    SyncEngineOptions,
    | 'onStateChange'
    | 'onMessage'
    | 'onConversationRead'
    | 'onTyping'
    | 'onBufferOverflow'
    | 'onError'
  >;

  private _state: SyncState = 'DISCONNECTED';
  private cursors: SyncCursorMap = {};
  private buffer: BufferedEvent[] = [];
  private syncInFlight: Promise<void> | null = null;
  private pendingResync = false;
  private generation = 0;
  private disconnectedAt: number | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private lastMessageTimeBySender = new Map<string, number>();

  constructor(options: SyncEngineOptions) {
    this.cursorsFile = options.cursorsFile;
    this.dataSource = options.dataSource;
    this.maxBufferSize = options.maxBufferSize ?? 500;
    this.backlogThresholdMs = options.backlogThresholdMs ?? 30 * 60 * 1000;
    this.periodicSnapshotMs = options.periodicSnapshotMs ?? 60_000;
    this.maxHistoryPagesPerConv = options.maxHistoryPagesPerConv ?? 20;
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
    this.transition('CONNECTING');
  }

  /**
   * Called synchronously from Dispatch READY handler.
   * Enters READY -> SYNCING immediately, opens the bounded event buffer,
   * and starts `unread-snapshot` + `after_seq` reconciliation.
   */
  handleReady(): Promise<void> {
    this.generation += 1;
    this.buffer = [];
    this.transition('READY');
    this.transition('SYNCING', 'initial-sync');
    return this.triggerSync(this.generation);
  }

  handleDisconnected(reason?: string): void {
    this.generation += 1;
    this.stopPeriodicSnapshot();
    this.buffer = [];
    this.pendingResync = false;
    if (this._state !== 'DISCONNECTED') {
      this.disconnectedAt = this.now();
    }
    this.transition('DISCONNECTED', reason);
  }

  handleMessageCreated(message: ChatMessage): void {
    const sentMs = Date.parse(message.sentAt);
    if (Number.isFinite(sentMs)) {
      const prev = this.lastMessageTimeBySender.get(message.senderId) ?? 0;
      if (sentMs > prev) {
        this.lastMessageTimeBySender.set(message.senderId, sentMs);
      }
    }

    if (this._state === 'SYNCING' || this._state === 'READY') {
      this.pushToBuffer({ kind: 'message', message });
      return;
    }

    if (this._state !== 'LIVE') {
      return;
    }

    const result = this.applyRealtimeMessage(message, false);
    if (result === 'gap') {
      // Gap detected (conv_seq > latest_seq + 1): enter SYNCING, buffer this event, repair.
      this.transition('SYNCING', `gap:${message.conversationType}:${message.conversationRef}`);
      this.pushToBuffer({ kind: 'message', message });
      void this.triggerSync(this.generation);
    }
  }

  handleConversationRead(state: ConversationState): void {
    if (this._state === 'SYNCING' || this._state === 'READY') {
      this.pushToBuffer({ kind: 'read', state });
      return;
    }

    if (this._state !== 'LIVE') {
      return;
    }

    const ok = this.applyConversationRead(state);
    if (!ok) {
      // Regressed state: discard and resync.
      this.transition('SYNCING', `read-regression:${state.conversationType}:${state.conversationRef}`);
      void this.triggerSync(this.generation);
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
    const key = makeConversationKey(message.conversationType, message.conversationRef);
    const existing = this.cursors[key];
    const seq = seqBigInt(message.convSeq);
    if (!existing) {
      this.cursors[key] = {
        conversationId: message.conversationId,
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        lastAppliedSeq: message.convSeq,
        lastReadSeq: '0',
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
        new Error(`SYNC event buffer overflow (limit=${this.maxBufferSize}); forcing reconnect`),
      );
      this.callbacks.onBufferOverflow?.();
      return;
    }
    this.buffer.push(event);
  }

  private triggerSync(gen: number): Promise<void> {
    if (this.syncInFlight) {
      this.pendingResync = true;
      return this.syncInFlight;
    }
    this.syncInFlight = this.runSyncLoop(gen).finally(() => {
      this.syncInFlight = null;
    });
    return this.syncInFlight;
  }

  private async runSyncLoop(gen: number): Promise<void> {
    let attempts = 0;
    const maxSyncLoops = 5;

    while (gen === this.generation && attempts < maxSyncLoops) {
      attempts += 1;
      this.pendingResync = false;

      // Capture committed baseline (never advanced by buffered events).
      const baseline = this.getCursors();
      const disconnectDuration =
        this.disconnectedAt !== null ? Math.max(0, this.now() - this.disconnectedAt) : 0;
      const isLongDisconnect =
        this.disconnectedAt !== null && disconnectDuration > this.backlogThresholdMs;

      let snapshot: ConversationState[];
      try {
        snapshot = await this.dataSource.getUnreadSnapshot();
      } catch (err) {
        if (gen !== this.generation) return;
        this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      if (gen !== this.generation) return;

      let needsRetry = false;
      const snapshotAt = new Date(this.now()).toISOString();

      for (const state of snapshot) {
        const key = makeConversationKey(state.conversationType, state.conversationRef);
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

        const prevApplied = base ? seqBigInt(base.lastAppliedSeq) : 0n;
        const targetLatest = seqBigInt(state.latestSeq);

        // Repair missing messages if snapshot.latest_seq > local lastAppliedSeq.
        let repairedThrough = prevApplied;
        if (targetLatest > prevApplied) {
          repairedThrough = await this.repairGap(
            gen,
            state.conversationType,
            state.conversationRef,
            prevApplied,
            targetLatest,
            isLongDisconnect,
          );
          if (gen !== this.generation) return;
        }

        const finalApplied = repairedThrough > prevApplied ? repairedThrough : prevApplied;
        this.cursors[key] = {
          conversationId: state.conversationId,
          conversationType: state.conversationType,
          conversationRef: state.conversationRef,
          lastAppliedSeq: finalApplied.toString(),
          lastReadSeq: state.readSeq,
          latestSeq: state.latestSeq,
          unreadCount: state.unreadCount,
          lastSnapshotAt: snapshotAt,
        };
      }

      this.saveCursors();

      if (needsRetry) {
        // Keep buffer intact and re-run snapshot.
        continue;
      }

      // Drain buffered events accrued during SYNCING.
      const queued = this.buffer.splice(0, this.buffer.length);
      let gapDuringDrain = false;

      for (const item of queued) {
        if (gen !== this.generation) return;
        if (item.kind === 'read') {
          const ok = this.applyConversationRead(item.state);
          if (!ok) {
            gapDuringDrain = true;
          }
        } else {
          const res = this.applyRealtimeMessage(item.message, false);
          if (res === 'gap') {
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
      this.transition('LIVE');
      this.startPeriodicSnapshot(gen);
      return;
    }

    if (gen === this.generation && this._state !== 'LIVE') {
      this.callbacks.onError?.(new Error('SYNC failed to converge after max retries'));
    }
  }

  private async repairGap(
    gen: number,
    type: ConversationType,
    ref: string,
    afterSeq: bigint,
    targetLatest: bigint,
    isBacklog: boolean,
  ): Promise<bigint> {
    let cursor = afterSeq;
    for (let page = 0; page < this.maxHistoryPagesPerConv; page += 1) {
      if (gen !== this.generation) return cursor;
      const fetched = await this.dataSource.getHistory(type, ref, {
        afterSeq: cursor.toString(),
        limit: 50,
      });
      if (gen !== this.generation) return cursor;
      if (!fetched.length) {
        // New room member may have visibility_start_seq > 1 so no messages visible before join;
        // advance applied seq to targetLatest so we don't spin forever.
        return targetLatest > cursor ? targetLatest : cursor;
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

      if (!progressed || cursor >= targetLatest || fetched.length < 50) {
        break;
      }
    }
    return cursor;
  }

  private applyRealtimeMessage(
    message: ChatMessage,
    isBacklog: boolean,
  ): 'applied' | 'duplicate' | 'gap' {
    const key = makeConversationKey(message.conversationType, message.conversationRef);
    const existing = this.cursors[key];
    const msgSeq = seqBigInt(message.convSeq);

    if (!existing) {
      if (msgSeq > 1n) {
        return 'gap';
      }
      this.cursors[key] = {
        conversationId: message.conversationId,
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        lastAppliedSeq: message.convSeq,
        lastReadSeq: '0',
        latestSeq: message.convSeq,
        unreadCount: Math.max(0, message.unreadDelta),
        lastSnapshotAt: new Date(this.now()).toISOString(),
      };
      this.saveCursors();
      this.callbacks.onMessage?.({ ...message, isBacklog });
      return 'applied';
    }

    const localLatest = seqBigInt(existing.latestSeq);
    if (msgSeq <= localLatest) {
      // Duplicate or already covered by snapshot.
      return 'duplicate';
    }
    if (msgSeq === localLatest + 1n) {
      existing.latestSeq = message.convSeq;
      if (msgSeq > seqBigInt(existing.lastAppliedSeq)) {
        existing.lastAppliedSeq = message.convSeq;
      }
      existing.unreadCount = Math.max(0, existing.unreadCount + message.unreadDelta);
      this.saveCursors();
      this.callbacks.onMessage?.({ ...message, isBacklog });
      return 'applied';
    }
    // msgSeq > localLatest + 1 -> gap!
    return 'gap';
  }

  private applyConversationRead(state: ConversationState): boolean {
    const key = makeConversationKey(state.conversationType, state.conversationRef);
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
      lastAppliedSeq: (readSeqBi > prevApplied ? readSeqBi : prevApplied).toString(),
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
      if (gen !== this.generation || this._state !== 'LIVE') return;
      void this.calibrateFromPeriodicSnapshot(gen);
    }, this.periodicSnapshotMs);
    this.periodicTimer.unref?.();
  }

  private async calibrateFromPeriodicSnapshot(gen: number): Promise<void> {
    try {
      const snapshot = await this.dataSource.getUnreadSnapshot();
      if (gen !== this.generation || this._state !== 'LIVE') return;
      for (const state of snapshot) {
        const key = makeConversationKey(state.conversationType, state.conversationRef);
        const existing = this.cursors[key];
        const localLatest = existing ? seqBigInt(existing.latestSeq) : 0n;
        if (seqBigInt(state.latestSeq) > localLatest) {
          // Missed tail event exposed by periodic snapshot -> enter SYNCING to repair!
          this.transition('SYNCING', `periodic-gap:${key}`);
          void this.triggerSync(gen);
          return;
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
    const loaded = readJsonSafe<SyncCursorMap>(this.cursorsFile, {});
    if (loaded && typeof loaded === 'object') {
      this.cursors = loaded;
    }
  }

  private saveCursors(): void {
    if (!this.cursorsFile) return;
    writeJsonAtomic(this.cursorsFile, this.cursors);
  }
}
