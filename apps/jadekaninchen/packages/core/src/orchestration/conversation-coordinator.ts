import { createHash, randomUUID } from "node:crypto";
import { getAccountPaths } from "../storage/paths.js";
import {
  makeConversationKey,
  parseConversationKey,
  type ChatMessage,
  type CompanionPort,
  type ConversationKey,
  type ConversationRuntime,
  type GroupPolicyConfig,
  type LogEntry,
  type OutboundPriority,
  type TransportPort,
} from "../types.js";
import { GroupGate } from "./group-gate.js";
import { OutboundRateLimiter } from "./rate-limiter.js";
import { RuntimeGenerationTracker } from "./runtime-generation-tracker.js";
import { describeStickerText, splitOutboundMessages } from "./stickers.js";
import { sleep } from "../sleep.js";

export interface ConversationCoordinatorOptions {
  accountId: string;
  homeDir: string;
  workspaceRoot?: string;
  transport: TransportPort;
  runtime: ConversationRuntime;
  companion: CompanionPort;
  rateLimiter: OutboundRateLimiter;
  groupPolicy: GroupPolicyConfig;
  ownAccountIds?: Set<string>;
  debounceMs?: number;
  chunkPauseMs?: number;
  typingIntervalMs?: number;
  rateLimitMaxWaitMs?: number;
  /** Unified wall-clock budget for a single sendOutbound call across all chunks (default 120s, strictly < 150s MCP bridge timeout < 180s ACP turn limit). */
  sendTotalBudgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
  onTurnError?: (convKey: ConversationKey, error: Error) => void;
  onTurnSuccess?: (convKey: ConversationKey) => void;
}

interface ConvQueueState {
  inFlight: boolean;
  pending: ChatMessage[];
  debounceTimer: NodeJS.Timeout | null;
  lastActivityAt: string | null;
  hasBacklog: boolean;
  lastSessionId: string | null;
}

export interface ConversationRuntimeInfo {
  conversationKey: ConversationKey;
  inFlight: boolean;
  pendingCount: number;
  lastActivityAt: string | null;
  hasBacklog: boolean;
  runtimeSessionId: string | null;
  acpSessionId: string | null;
}

/**
 * Layer 2 per-account ConversationCoordinator:
 * - Echo filter (never replies to self or other managed accounts)
 * - Group chat gate (mention/reply default + 3-turn consecutive auto-reply circuit breaker)
 * - Per-conversation serial lock + 3s inbound debounce batching
 * - DM TypingSignal keepalive while runtime executes
 * - Outbound semantic/120 soft split + 500 UTF-16 hard split + 400ms pause + token bucket
 * - STRICTLY NEVER retries `session/prompt` (`runtime.runTurn`) on failure/timeout
 */
export class ConversationCoordinator {
  private readonly accountId: string;
  private readonly homeDir: string;
  private readonly workspaceRoot?: string;
  private readonly transport: TransportPort;
  private readonly runtimeTracker: RuntimeGenerationTracker;
  private readonly companion: CompanionPort;
  private readonly rateLimiter: OutboundRateLimiter;
  private readonly ownAccountIds: Set<string>;
  private readonly debounceMs: number;
  private readonly chunkPauseMs: number;
  private readonly typingIntervalMs: number;
  private readonly rateLimitMaxWaitMs: number;
  private readonly sendTotalBudgetMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;
  private readonly onTurnError?: (
    convKey: ConversationKey,
    error: Error,
  ) => void;
  private readonly onTurnSuccess?: (convKey: ConversationKey) => void;

  private groupGate: GroupGate;
  private readonly queues = new Map<ConversationKey, ConvQueueState>();
  private stopped = false;

  // Observable counters
  private stats = {
    inboundReceived: 0,
    inboundFilteredEcho: 0,
    inboundFilteredBacklog: 0,
    inboundFilteredGroupGate: 0,
    turnsExecuted: 0,
    turnsFailed: 0,
    turnsSilent: 0,
    outboundSent: 0,
  };

  constructor(options: ConversationCoordinatorOptions) {
    this.accountId = options.accountId;
    this.homeDir = options.homeDir;
    this.workspaceRoot = options.workspaceRoot?.trim() || undefined;
    this.transport = options.transport;
    this.runtimeTracker = new RuntimeGenerationTracker(options.runtime);
    this.companion = options.companion;
    this.rateLimiter = options.rateLimiter;
    this.ownAccountIds = options.ownAccountIds ?? new Set();
    this.debounceMs = options.debounceMs ?? 3000;
    this.chunkPauseMs = options.chunkPauseMs ?? 400;
    this.typingIntervalMs = options.typingIntervalMs ?? 1500;
    this.rateLimitMaxWaitMs = options.rateLimitMaxWaitMs ?? 65_000;
    this.sendTotalBudgetMs = options.sendTotalBudgetMs ?? 120_000;
    this.sleep = options.sleep ?? sleep;
    this.onLog = options.onLog;
    this.onTurnError = options.onTurnError;
    this.onTurnSuccess = options.onTurnSuccess;

    this.groupGate = new GroupGate({
      policy: options.groupPolicy,
      selfAccountId: options.transport.accountId ?? options.accountId,
      selfDisplayName: options.transport.displayName ?? "",
      ownAccountIds: this.ownAccountIds,
    });
  }

  syncIdentity(selfAccountId: string, selfDisplayName: string): void {
    this.ownAccountIds.add(selfAccountId);
    // N1: Update GroupGate in place without wiping consecutiveAutoReplies / cooldown state.
    this.groupGate.updateIdentity(selfAccountId, selfDisplayName);
  }

  getGroupGateState(roomId: string): {
    consecutiveAutoReplies: number;
    cooldownUntil: number;
  } {
    return this.groupGate.getRoomState(roomId);
  }

  getStats() {
    return { ...this.stats };
  }

  swapRuntime(
    nextRuntime: ConversationRuntime,
    onPreviousShutdownError?: (err: unknown) => void,
  ): {
    clearedSessions: number;
    previousRuntime: ConversationRuntime;
    inFlightOnPrevious: number;
    deferredShutdown: boolean;
  } {
    const swap = this.runtimeTracker.swap(nextRuntime, onPreviousShutdownError);
    let clearedSessions = 0;
    for (const q of this.queues.values()) {
      if (q.lastSessionId !== null) {
        q.lastSessionId = null;
        clearedSessions += 1;
      }
    }
    return { clearedSessions, ...swap };
  }

  /**
   * Forces shutdown of any swapped-out runtimes still draining in-flight turns.
   */
  async shutdownRetiredRuntimes(): Promise<void> {
    await this.runtimeTracker.shutdownRetired();
  }

  getConversationStates(): ConversationRuntimeInfo[] {
    const out: ConversationRuntimeInfo[] = [];
    for (const [convKey, q] of this.queues.entries()) {
      const liveSid =
        this.runtimeTracker.current.getSessionId?.(this.accountId, convKey) ??
        null;
      const sessionId = liveSid ?? q.lastSessionId;
      out.push({
        conversationKey: convKey,
        inFlight: q.inFlight,
        pendingCount: q.pending.length,
        lastActivityAt: q.lastActivityAt,
        hasBacklog: q.hasBacklog,
        runtimeSessionId: sessionId,
        acpSessionId: sessionId,
      });
    }
    return out;
  }

  stop(): void {
    this.stopped = true;
    for (const q of this.queues.values()) {
      if (q.debounceTimer) {
        clearTimeout(q.debounceTimer);
        q.debounceTimer = null;
      }
      q.pending = [];
    }
  }

  /**
   * Entry point for every inbound message delivered by L1 Transport.
   */
  async handleInboundMessage(incoming: ChatMessage): Promise<void> {
    if (this.stopped) return;
    // Named here once so memory, mood and prompts never see an opaque sticker id.
    const message: ChatMessage = {
      ...incoming,
      text: describeStickerText(incoming.text),
      replyTo: incoming.replyTo && {
        ...incoming.replyTo,
        text: describeStickerText(incoming.replyTo.text),
      },
    };
    this.stats.inboundReceived += 1;

    const selfId = this.transport.accountId ?? this.accountId;
    const convKey = makeConversationKey(
      message.conversationType,
      message.conversationRef,
    );

    // 1. Echo filter: never reply to own messages or other managed accounts.
    if (
      message.senderId === selfId ||
      this.ownAccountIds.has(message.senderId)
    ) {
      this.stats.inboundFilteredEcho += 1;
      return;
    }

    // Always persist inbound message to raw JSONL via L3 CompanionPort immediately.
    try {
      await this.companion.recordInbound(this.accountId, convKey, message);
    } catch (err) {
      this.log(
        "warn",
        "companion",
        `Failed to record inbound message (${convKey}): ${(err as Error).message}`,
      );
    }

    // 2. Long-disconnect backlog messages are recorded only, not auto-replied.
    const queue = this.getQueue(convKey);
    queue.lastActivityAt = message.sentAt || new Date().toISOString();
    if (message.isBacklog) {
      queue.hasBacklog = true;
      this.stats.inboundFilteredBacklog += 1;
      this.log(
        "info",
        "orchestrator",
        `Skipped auto-reply for backlog message (${convKey}, seq=${message.convSeq})`,
      );
      return;
    }
    queue.hasBacklog = false;

    // 3. Group chat gating & circuit breaker.
    if (message.conversationType === "room") {
      const decision = this.groupGate.evaluate(message);
      if (!decision.allow) {
        this.stats.inboundFilteredGroupGate += 1;
        this.log(
          "debug",
          "group-gate",
          `Group message filtered by gate (${convKey}): ${decision.reason}`,
        );
        return;
      }
    }

    // 4. Enqueue for per-conversation serial execution + 3s inbound debounce batching.
    queue.pending.push(message);

    if (queue.inFlight) {
      // Turn currently running: stay queued and flush after turn completes.
      return;
    }

    this.scheduleDebounce(convKey, queue);
  }

  private getQueue(convKey: ConversationKey): ConvQueueState {
    let q = this.queues.get(convKey);
    if (!q) {
      q = {
        inFlight: false,
        pending: [],
        debounceTimer: null,
        lastActivityAt: null,
        hasBacklog: false,
        lastSessionId: null,
      };
      this.queues.set(convKey, q);
    }
    return q;
  }

  private scheduleDebounce(
    convKey: ConversationKey,
    queue: ConvQueueState,
  ): void {
    if (queue.debounceTimer) {
      clearTimeout(queue.debounceTimer);
      queue.debounceTimer = null;
    }
    if (this.debounceMs <= 0) {
      void this.drainConversation(convKey);
      return;
    }
    queue.debounceTimer = setTimeout(() => {
      queue.debounceTimer = null;
      void this.drainConversation(convKey);
    }, this.debounceMs);
    queue.debounceTimer.unref?.();
  }

  private async drainConversation(convKey: ConversationKey): Promise<void> {
    if (this.stopped) return;
    const queue = this.getQueue(convKey);
    if (queue.inFlight || queue.pending.length === 0) return;

    queue.inFlight = true;
    const batch = queue.pending.splice(0, queue.pending.length);
    let typingTimer: NodeJS.Timeout | null = null;
    let sentInTurn = 0;

    const safeSendTyping = (peerRef: string) => {
      try {
        this.transport.sendTyping(peerRef);
      } catch (err) {
        this.log(
          "warn",
          "transport",
          `Failed to send TypingSignal (${convKey}): ${(err as Error).message}`,
        );
      }
    };

    try {
      const { type, ref } = parseConversationKey(convKey);

      // Start DM TypingSignal keepalive inside try/finally so a throwing transport never deadlocks queue.inFlight.
      if (type === "dm") {
        safeSendTyping(ref);
        typingTimer = setInterval(() => {
          if (!this.stopped) {
            safeSendTyping(ref);
          }
        }, this.typingIntervalMs);
        typingTimer.unref?.();
      }

      this.stats.turnsExecuted += 1;
      const context = await this.companion.buildContext({
        accountId: this.accountId,
        selfDisplayName: this.transport.displayName ?? this.accountId,
        conversationKey: convKey,
        conversationType: type,
        conversationRef: ref,
        messages: batch,
      });

      const workspaceDir = getAccountPaths(
        this.homeDir,
        this.accountId,
        this.workspaceRoot,
      ).workspaceDirFor(convKey);
      const turnId = randomUUID().slice(0, 12);
      // Intentional behavior: deduplicate identical reply text within the same turn via (turnId, text, chunkIndex)
      // so MCP tool retries after transient errors never double-send already delivered chunks.
      const sentInTurnKeys = new Map<string, string>();

      // STRICT RULE: Never retry runtime.runTurn (session/prompt) on failure or timeout!
      const { value: result, generation: turnGeneration } =
        await this.runtimeTracker.runTurn((runtime) =>
          runtime.runTurn({
            accountId: this.accountId,
            conversationKey: convKey,
            workspaceDir,
            context,
            tools: {
              getUnread: async () => ({
                conversationKey: convKey,
                conversationType: type,
                conversationRef: ref,
                messages: batch.map((m) => ({
                  messageId: m.messageId,
                  convSeq: m.convSeq,
                  senderId: m.senderId,
                  text: m.text,
                  sentAt: m.sentAt,
                  replyTo: m.replyTo,
                })),
              }),
              sendMessage: async (input) => {
                const res = await this.sendOutbound(convKey, input.text, {
                  replyToMessageId: input.replyToMessageId,
                  priority: "P0",
                  turnId,
                  sentInTurnKeys,
                });
                sentInTurn += res.sentCount;
                return res;
              },
              recall: this.companion.recall
                ? (query, limit) =>
                    this.companion.recall!(
                      this.accountId,
                      convKey,
                      query,
                      limit,
                    )
                : undefined,
              remember: this.companion.remember
                ? (fact, topic) =>
                    this.companion.remember!(
                      this.accountId,
                      convKey,
                      fact,
                      topic,
                    )
                : undefined,
            },
          }),
        );

      if (
        result.runtimeSessionId &&
        turnGeneration === this.runtimeTracker.generation
      ) {
        queue.lastSessionId = result.runtimeSessionId;
      }

      // Handle optional in-band text fallback only when runtime explicitly returned non-silent text
      // without having already invoked mondchat_send.
      if (!result.sentViaTool && !result.silent && result.inBandText?.trim()) {
        const res = await this.sendOutbound(convKey, result.inBandText, {
          priority: "P0",
        });
        sentInTurn += res.sentCount;
      }

      if (sentInTurn === 0) {
        this.stats.turnsSilent += 1;
      } else if (type === "room") {
        const breaker = this.groupGate.recordBotReply(ref);
        if (breaker.tripped) {
          this.log(
            "warn",
            "group-gate",
            `Room ${ref} reached ${breaker.consecutiveAutoReplies} consecutive auto-replies; entering silent cooldown`,
          );
        }
      }

      // Report read receipt for the latest message in the processed batch.
      const lastMsg = batch[batch.length - 1];
      if (lastMsg?.convSeq && lastMsg?.messageId) {
        try {
          await this.transport.markRead(
            type,
            ref,
            lastMsg.convSeq,
            lastMsg.messageId,
          );
        } catch (err) {
          this.log(
            "warn",
            "transport",
            `Failed to report read receipt (${convKey}): ${(err as Error).message}`,
          );
        }
      }
      this.onTurnSuccess?.(convKey);
    } catch (err) {
      this.stats.turnsFailed += 1;
      const error = err instanceof Error ? err : new Error(String(err));
      this.log(
        "error",
        "runtime",
        `Conversation ${convKey} turn failed (no retry per safety policy): ${error.message}`,
      );
      this.onTurnError?.(convKey, error);
    } finally {
      if (typingTimer) {
        clearInterval(typingTimer);
      }
      queue.inFlight = false;
      // If new messages arrived while inFlight, debounce and process them sequentially.
      if (!this.stopped && queue.pending.length > 0) {
        this.scheduleDebounce(convKey, queue);
      }
    }
  }

  /**
   * Executes a proactive wake turn (Phase 1 ProactiveEngine) through the same per-conversation
   * serial lock, priority token bucket (`P1` reminder / `P2` silence), and silence semantics.
   */
  async triggerProactiveTurn(params: {
    convKey: ConversationKey;
    priority: OutboundPriority;
    promptHint: string;
  }): Promise<{ sentCount: number; skippedBusy: boolean }> {
    if (this.stopped) return { sentCount: 0, skippedBusy: true };
    const queue = this.getQueue(params.convKey);
    if (queue.inFlight || queue.pending.length > 0) {
      return { sentCount: 0, skippedBusy: true };
    }

    queue.inFlight = true;
    const { type, ref } = parseConversationKey(params.convKey);
    let sentInTurn = 0;

    try {
      const baseContext = await this.companion.buildContext({
        accountId: this.accountId,
        selfDisplayName: this.transport.displayName ?? this.accountId,
        conversationKey: params.convKey,
        conversationType: type,
        conversationRef: ref,
        messages: [
          {
            messageId: `proactive_${Date.now()}`,
            conversationId: params.convKey,
            convSeq: "0",
            senderId: "system",
            clientMessageId: null,
            text: params.promptHint,
            sentAt: new Date().toISOString(),
            unreadDelta: 0,
            conversationType: type,
            conversationRef: ref,
            replyTo: null,
          },
        ],
      });
      const context = { ...baseContext, isProactive: true };
      const workspaceDir = getAccountPaths(
        this.homeDir,
        this.accountId,
        this.workspaceRoot,
      ).workspaceDirFor(params.convKey);

      const { value: result } = await this.runtimeTracker.runTurn((runtime) =>
        runtime.runTurn({
          accountId: this.accountId,
          conversationKey: params.convKey,
          workspaceDir,
          context,
          tools: {
            getUnread: async () => ({
              conversationKey: params.convKey,
              conversationType: type,
              conversationRef: ref,
              messages: [],
            }),
            sendMessage: async (input) => {
              const res = await this.sendOutbound(params.convKey, input.text, {
                replyToMessageId: input.replyToMessageId,
                priority: params.priority,
              });
              sentInTurn += res.sentCount;
              return res;
            },
            recall: this.companion.recall
              ? (query, limit) =>
                  this.companion.recall!(
                    this.accountId,
                    params.convKey,
                    query,
                    limit,
                  )
              : undefined,
            remember: this.companion.remember
              ? (fact, topic) =>
                  this.companion.remember!(
                    this.accountId,
                    params.convKey,
                    fact,
                    topic,
                  )
              : undefined,
          },
        }),
      );

      if (!result.sentViaTool && !result.silent && result.inBandText?.trim()) {
        const res = await this.sendOutbound(params.convKey, result.inBandText, {
          priority: params.priority,
        });
        sentInTurn += res.sentCount;
      }
      this.onTurnSuccess?.(params.convKey);
      return { sentCount: sentInTurn, skippedBusy: false };
    } finally {
      queue.inFlight = false;
      if (!this.stopped && queue.pending.length > 0) {
        this.scheduleDebounce(params.convKey, queue);
      }
    }
  }

  /**
   * Splits outbound text (soft 120, hard 500 UTF-16), enforces token bucket (45/min account,
   * 14/min conversation), sends via L1 with 400ms inter-chunk pause, and persists raw JSONL.
   */
  async sendOutbound(
    convKey: ConversationKey,
    text: string,
    options: {
      replyToMessageId?: string;
      priority?: OutboundPriority;
      turnId?: string;
      sentInTurnKeys?: Map<string, string>;
    } = {},
  ): Promise<{
    sentCount: number;
    messageIds: string[];
    unknownStickers?: string[];
  }> {
    const { chunks, unknownStickers } = splitOutboundMessages(text);
    const unknown = unknownStickers.length > 0 ? { unknownStickers } : {};
    if (unknownStickers.length > 0) {
      this.log(
        "warn",
        "orchestrator",
        `Dropped unknown sticker name(s) (${convKey}): ${unknownStickers.join(", ")}`,
      );
    }
    if (chunks.length === 0) {
      return { sentCount: 0, messageIds: [], ...unknown };
    }

    const { type, ref } = parseConversationKey(convKey);
    const priority = options.priority ?? "P0";
    const messageIds: string[] = [];
    // (c) Enforce a single-call wall-clock total budget across all chunks (< 150s MCP bridge timeout < 180s turn limit).
    // When using standard budgets (> 30s), reserve 25s headroom (20s REST timeout + 5s margin) before starting a chunk's REST call.
    const callDeadline = Date.now() + this.sendTotalBudgetMs;
    const restHeadroomMs = this.sendTotalBudgetMs > 30_000 ? 25_000 : 0;

    for (let i = 0; i < chunks.length; i += 1) {
      // S4: Deterministic idempotency key per (turnId, text, chunkIndex) so same-turn retries
      // reuse `client_message_id` and skip already-succeeded identical chunks locally (intentional same-turn dedup).
      const clientMessageId = options.turnId
        ? `jk_${createHash("sha256").update(`${options.turnId}:${text}:${i}`).digest("hex").slice(0, 24)}`
        : `jk_${randomUUID()}`;

      const prevSentId = options.sentInTurnKeys?.get(clientMessageId);
      if (prevSentId) {
        messageIds.push(prevSentId);
        continue;
      }

      const remainingMs = callDeadline - Date.now();
      const budgetWaitCap = Math.max(0, remainingMs - restHeadroomMs);
      if (
        remainingMs <= 0 ||
        (restHeadroomMs > 0 && remainingMs <= restHeadroomMs)
      ) {
        this.log(
          "warn",
          "rate-limiter",
          `Outbound total budget exhausted; aborting early before MCP bridge timeout (${convKey}, chunk=${i + 1}/${chunks.length}, budgetMs=${this.sendTotalBudgetMs})`,
        );
        if (priority === "P2" && i === 0) {
          return { sentCount: 0, messageIds: [] };
        }
        throw new Error(
          `Outbound send total budget (${this.sendTotalBudgetMs}ms) exceeded before chunk ${i + 1}/${chunks.length} (${convKey}); retryable with same turn idempotency key`,
        );
      }

      const maxWaitForChunk = Math.min(this.rateLimitMaxWaitMs, budgetWaitCap);
      const allowed = await this.rateLimiter.acquire(
        this.accountId,
        convKey,
        priority,
        maxWaitForChunk,
      );
      if (!allowed) {
        const hitTotalBudget = maxWaitForChunk < this.rateLimitMaxWaitMs;
        this.log(
          "warn",
          "rate-limiter",
          hitTotalBudget
            ? `Failed to acquire rate-limit token within outbound total budget (${convKey}, priority=${priority}, chunk=${i + 1}/${chunks.length}, budgetMs=${this.sendTotalBudgetMs})`
            : `Outbound rate limiter rejected send (${convKey}, priority=${priority}, chunk=${i + 1}/${chunks.length})`,
        );
        // S6: Never silently truncate a P0/P1 or mid-message multi-chunk reply!
        if (priority === "P2" && i === 0) {
          return { sentCount: 0, messageIds: [] };
        }
        if (hitTotalBudget) {
          throw new Error(
            `Outbound send total budget (${this.sendTotalBudgetMs}ms) exceeded while waiting for rate limit (${convKey}, sent ${i}/${chunks.length} chunks); retryable with same turn idempotency key`,
          );
        }
        throw new Error(
          `Outbound rate limit exhausted (${convKey}, priority=${priority}, sent ${i}/${chunks.length} chunks)`,
        );
      }

      const sent = await this.transport.sendMessage(type, ref, {
        text: chunks[i],
        clientMessageId,
        replyToMessageId: i === 0 ? options.replyToMessageId : undefined,
      });

      options.sentInTurnKeys?.set(clientMessageId, sent.messageId);
      messageIds.push(sent.messageId);
      this.stats.outboundSent += 1;

      try {
        await this.companion.recordOutbound(this.accountId, convKey, {
          ...sent,
          text: describeStickerText(sent.text),
        });
      } catch {
        // non-fatal
      }

      if (i < chunks.length - 1 && this.chunkPauseMs > 0) {
        const pauseBudget = Math.max(
          0,
          callDeadline - Date.now() - restHeadroomMs,
        );
        if (pauseBudget > 0) {
          await this.sleep(Math.min(this.chunkPauseMs, pauseBudget));
        }
      }
    }

    return { sentCount: messageIds.length, messageIds, ...unknown };
  }

  private log(level: LogEntry["level"], scope: string, message: string): void {
    this.onLog?.({ level, accountId: this.accountId, scope, message });
  }
}
