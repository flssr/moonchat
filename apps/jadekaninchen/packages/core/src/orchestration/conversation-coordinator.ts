import { randomUUID } from "node:crypto";
import { getAccountPaths } from "../storage/paths.js";
import {
  makeConversationKey,
  parseConversationKey,
  type CallPort,
  type ChatMessage,
  type CompanionPort,
  type ConversationKey,
  type ConversationRuntime,
  type GroupPolicyConfig,
  type LogEntry,
  type OutboundPriority,
  type TransportPort,
} from "../types.js";
import {
  AiToAiGuard,
  aiToAiPolicyFromGroupPolicy,
  type AiToAiPolicyConfig,
} from "./ai-to-ai-guard.js";
import {
  ConversationPeopleDirectory,
  type ManagedAiAccount,
} from "./conversation-people.js";
import { GroupGate } from "./group-gate.js";
import { OwnSentRing } from "./own-sent-ring.js";
import { OutboundRateLimiter } from "./rate-limiter.js";
import { RuntimeGenerationTracker } from "./runtime-generation-tracker.js";
import {
  sendOutboundMessage,
  type SendOutboundOptions,
} from "./outbound-sender.js";
import { describeStickerText } from "./stickers.js";
import { createMemoryTools } from "./summarize-tool.js";
import { sleep } from "../sleep.js";

export interface ConversationCoordinatorOptions {
  accountId: string;
  homeDir: string;
  workspaceRoot?: string;
  transport: TransportPort;
  runtime: ConversationRuntime;
  companion: CompanionPort;
  calls?: CallPort;
  rateLimiter: OutboundRateLimiter;
  groupPolicy: GroupPolicyConfig;
  ownAccountIds?: Set<string>;
  /** All running managed accounts, used for names and for who is an AI. */
  managedAccounts?: () => ManagedAiAccount[];
  aiToAiPolicy?: Partial<AiToAiPolicyConfig>;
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

/** Unaddressed room messages kept as context for the next turn. */
const MAX_OVERHEARD = 10;

interface ConvQueueState {
  inFlight: boolean;
  pending: ChatMessage[];
  overheard: ChatMessage[];
  staggerMs: number;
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
 * - Echo filter (never replies to self; sibling managed AIs are allowed under AiToAiGuard)
 * - Group chat gate (mention/reply default + 3-turn consecutive auto-reply circuit breaker)
 *   Sibling AIs in a room are limited by AiToAiGuard instead; any human message resets it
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
  private readonly calls?: CallPort;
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
  private readonly aiToAiGuard: AiToAiGuard;
  private readonly aiToAiPolicy: AiToAiPolicyConfig;
  private readonly people: ConversationPeopleDirectory;
  private readonly ownSentRing = new OwnSentRing();
  private readonly queues = new Map<ConversationKey, ConvQueueState>();
  private stopped = false;

  // Observable counters
  private stats = {
    inboundReceived: 0,
    inboundFilteredEcho: 0,
    inboundFilteredAiToAiGuard: 0,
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
    this.calls = options.calls;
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
    this.aiToAiGuard = new AiToAiGuard({
      ...aiToAiPolicyFromGroupPolicy(options.groupPolicy),
      ...options.aiToAiPolicy,
    });
    this.people = new ConversationPeopleDirectory(
      options.transport,
      options.managedAccounts ?? (() => []),
    );
    this.aiToAiPolicy = this.aiToAiGuard.policy;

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

    // 1. Echo filter: only true self echoes are dropped; sibling managed AIs may converse.
    if (message.senderId === selfId) {
      if (
        !this.ownSentRing.wasSentByUs(
          message.messageId,
          message.clientMessageId,
        )
      ) {
        // Backlog replay or room echoes are not manual takeovers of a DM guard state.
        if (message.isBacklog !== true && message.conversationType === "dm") {
          this.aiToAiGuard.resetConversation(convKey);
          this.log(
            "info",
            "orchestrator",
            `Detected manual self message (${convKey}); reset AI-to-AI guard`,
          );
        }
      }
      this.stats.inboundFilteredEcho += 1;
      return;
    }
    const isPeerAgent = this.ownAccountIds.has(message.senderId);
    let guardBlocked = false;
    let proactiveSuppressedUntil: number | undefined;
    if (
      !isPeerAgent &&
      message.conversationType === "room" &&
      !message.isBacklog
    ) {
      this.aiToAiGuard.resetConversation(convKey);
    }
    if (isPeerAgent) {
      const decision = this.aiToAiGuard.evaluate(convKey, Date.now());
      if (!decision.allow) {
        guardBlocked = true;
        proactiveSuppressedUntil = decision.retryAt;
      }
    }
    const effectiveMessage: ChatMessage = {
      ...message,
      ...(isPeerAgent ? { fromPeerAgent: true } : {}),
      ...(proactiveSuppressedUntil !== undefined
        ? { proactiveSuppressedUntil }
        : {}),
    };

    // Always persist inbound message to raw JSONL via L3 CompanionPort immediately.
    try {
      await this.companion.recordInbound(
        this.accountId,
        convKey,
        effectiveMessage,
      );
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
        if (decision.reason === "blocked_not_mentioned_or_reply") {
          this.overhear(queue, effectiveMessage);
        }
        return;
      }
      if (!isPeerAgent) {
        queue.staggerMs =
          this.aiToAiPolicy.mentionStaggerMs *
          this.people.peersNamedBefore(
            message.text,
            this.transport.displayName ?? "",
          );
      }
    }

    // 4. AI-to-AI guard pause: history is already persisted above, only the auto-reply is skipped.
    if (guardBlocked) {
      this.stats.inboundFilteredAiToAiGuard += 1;
      if (message.conversationType === "room") {
        this.overhear(queue, effectiveMessage);
      }
      this.log(
        "info",
        "orchestrator",
        `AI-to-AI guard paused reply (${convKey}, peer=${message.senderId}): cooldown/daily cap`,
      );
      return;
    }

    // 5. Enqueue for per-conversation serial execution + inbound debounce batching.
    queue.pending.push(effectiveMessage);

    if (queue.inFlight) {
      // Turn currently running: stay queued and flush after turn completes.
      return;
    }

    this.scheduleDebounce(convKey, queue);
  }

  private overhear(queue: ConvQueueState, message: ChatMessage): void {
    queue.overheard = [...queue.overheard, message].slice(-MAX_OVERHEARD);
  }

  private getQueue(convKey: ConversationKey): ConvQueueState {
    let q = this.queues.get(convKey);
    if (!q) {
      q = {
        inFlight: false,
        pending: [],
        overheard: [],
        staggerMs: 0,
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
    const delayMs = queue.pending.some((m) => m.fromPeerAgent)
      ? Math.max(this.debounceMs, this.aiToAiPolicy.minReplyDelayMs)
      : this.debounceMs + queue.staggerMs;
    if (delayMs <= 0) {
      void this.drainConversation(convKey);
      return;
    }
    queue.debounceTimer = setTimeout(() => {
      queue.debounceTimer = null;
      void this.drainConversation(convKey);
    }, delayMs);
    queue.debounceTimer.unref?.();
  }

  private async drainConversation(convKey: ConversationKey): Promise<void> {
    if (this.stopped) return;
    const queue = this.getQueue(convKey);
    if (queue.inFlight || queue.pending.length === 0) return;

    queue.inFlight = true;
    let batch = queue.pending.splice(0, queue.pending.length);
    queue.staggerMs = 0;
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
      if (type === "room") {
        // Messages queued just before the breaker tripped must re-check cooldown at drain time.
        batch = batch.filter(
          (m) =>
            this.groupGate.evaluate(m).allow &&
            (!m.fromPeerAgent ||
              this.aiToAiGuard.evaluate(convKey, Date.now()).allow),
        );
        if (batch.length === 0) return;
      }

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
      const overheard = queue.overheard.splice(0);
      const context = {
        ...(await this.companion.buildContext({
          accountId: this.accountId,
          selfDisplayName: this.transport.displayName ?? this.accountId,
          conversationKey: convKey,
          conversationType: type,
          conversationRef: ref,
          messages: batch,
        })),
        people: await this.describePeople(convKey, [...overheard, ...batch]),
        overheard,
        calls: this.calls?.awareness(this.accountId, convKey) ?? null,
      };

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
              ...createMemoryTools(this.companion, this.accountId, convKey),
              call: this.calls?.tool(this.accountId, convKey, batch),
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
      } else if (type === "room" && !batch.every((m) => m.fromPeerAgent)) {
        const breaker = this.groupGate.recordBotReply(ref);
        if (breaker.tripped) {
          this.log(
            "warn",
            "group-gate",
            `Room ${ref} reached ${breaker.consecutiveAutoReplies} consecutive auto-replies; entering silent cooldown`,
          );
        }
      } else if (batch.some((m) => m.fromPeerAgent)) {
        this.aiToAiGuard.recordReply(convKey, Date.now());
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

  private describePeople(convKey: ConversationKey, messages: ChatMessage[]) {
    const { type, ref } = parseConversationKey(convKey);
    return this.people.describe(
      type,
      ref,
      messages,
      this.aiToAiGuard.remainingTurns(convKey, Date.now()),
    );
  }

  /**
   * Executes a proactive wake turn (Phase 1 ProactiveEngine) through the same per-conversation
   * serial lock, priority token bucket (`P1` reminder / `P2` silence), and silence semantics.
   */
  async triggerProactiveTurn(params: {
    convKey: ConversationKey;
    priority: OutboundPriority;
    promptHint: string;
    /** Lets the agent ring its owner instead of writing. */
    mayCall?: boolean;
    /** Messages the agent may send in this turn; unlimited by default. */
    maxSends?: number;
  }): Promise<{ sentCount: number; skippedBusy: boolean; called: boolean }> {
    if (this.stopped) return { sentCount: 0, skippedBusy: true, called: false };
    const queue = this.getQueue(params.convKey);
    if (queue.inFlight || queue.pending.length > 0) {
      return { sentCount: 0, skippedBusy: true, called: false };
    }
    let called = false;
    let sends = 0;
    const ring = params.mayCall
      ? this.calls?.tool(this.accountId, params.convKey, [])
      : undefined;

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
      const awareness = this.calls?.awareness(this.accountId, params.convKey);
      const context = {
        ...baseContext,
        calls: awareness ?? null,
        isProactive: true,
        people: await this.describePeople(params.convKey, []),
      };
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
              if (params.maxSends !== undefined && sends >= params.maxSends) {
                throw new Error("No more messages in this turn; finish now");
              }
              sends += 1;
              const res = await this.sendOutbound(params.convKey, input.text, {
                replyToMessageId: input.replyToMessageId,
                priority: params.priority,
              });
              sentInTurn += res.sentCount;
              return res;
            },
            call:
              ring &&
              (async (reason) => {
                const result = await ring(reason);
                called ||= result.ringing;
                return result;
              }),
            ...createMemoryTools(
              this.companion,
              this.accountId,
              params.convKey,
            ),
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
      return { sentCount: sentInTurn, skippedBusy: false, called };
    } finally {
      queue.inFlight = false;
      if (!this.stopped && queue.pending.length > 0) {
        this.scheduleDebounce(params.convKey, queue);
      }
    }
  }

  async sendOutbound(
    convKey: ConversationKey,
    text: string,
    options: SendOutboundOptions = {},
  ): Promise<{
    sentCount: number;
    messageIds: string[];
    unknownStickers?: string[];
  }> {
    return sendOutboundMessage(
      {
        accountId: this.accountId,
        transport: this.transport,
        companion: this.companion,
        rateLimiter: this.rateLimiter,
        ownSentRing: this.ownSentRing,
        chunkPauseMs: this.chunkPauseMs,
        rateLimitMaxWaitMs: this.rateLimitMaxWaitMs,
        sendTotalBudgetMs: this.sendTotalBudgetMs,
        sleep: this.sleep,
        onOutboundSent: () => {
          this.stats.outboundSent += 1;
        },
        log: (level, scope, message) => this.log(level, scope, message),
      },
      convKey,
      text,
      options,
    );
  }

  private log(level: LogEntry["level"], scope: string, message: string): void {
    this.onLog?.({ level, accountId: this.accountId, scope, message });
  }
}
