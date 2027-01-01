import { randomUUID } from "node:crypto";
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
import {
  AiToAiGuard,
  aiToAiPolicyFromGroupPolicy,
  type AiToAiPolicyConfig,
} from "./ai-to-ai-guard.js";
import { ConversationPeopleDirectory } from "./conversation-people.js";
import type {
  ConversationCoordinatorOptions,
  ConversationRuntimeInfo,
  ConvQueueState,
  OutboundSentOutcome,
  ProactiveTurnResult,
  TurnSuccessOutcome,
} from "./conversation-coordinator-types.js";
import {
  clearSessionsOnSwap,
  collectConversationStates,
  computeDebounceDelay,
  getOrCreateQueue,
  normalizeInboundMessage,
  resetQueuesOnStop,
} from "./conversation-coordinator-helpers.js";
import { classifySender } from "./conversation-sender.js";
import { GroupGate } from "./group-gate.js";
import { KeyedSerialQueue } from "./keyed-serial-queue.js";
import { OwnSentRing } from "./own-sent-ring.js";
import { OutboundRateLimiter } from "./rate-limiter.js";
import { runProactiveTurn } from "./conversation-coordinator-proactive.js";
import { RuntimeGenerationTracker } from "./runtime-generation-tracker.js";
import {
  sendOutboundMessage,
  type SendOutboundOptions,
} from "./outbound-sender.js";
import { createMemoryTools } from "./summarize-tool.js";
import { sleep } from "../sleep.js";

export type {
  ConversationCoordinatorOptions,
  ConversationRuntimeInfo,
  OutboundSentOutcome,
  ProactiveTurnResult,
  TurnSuccessOutcome,
} from "./conversation-coordinator-types.js";

/** Unaddressed room messages kept as context for the next turn. */
const MAX_OVERHEARD = 10;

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
  private readonly onTurnSuccess?: (
    convKey: ConversationKey,
    outcome?: TurnSuccessOutcome,
  ) => void;
  private readonly onOutboundSent?: (
    convKey: ConversationKey,
    outcome: OutboundSentOutcome,
  ) => void;

  private groupGate: GroupGate;
  private readonly aiToAiGuard: AiToAiGuard;
  private readonly aiToAiPolicy: AiToAiPolicyConfig;
  private readonly aiToAiPolicyOverrides?: Partial<AiToAiPolicyConfig>;
  private readonly people: ConversationPeopleDirectory;
  private readonly ownSentRing = new OwnSentRing();
  private readonly queues = new Map<ConversationKey, ConvQueueState>();
  private readonly inboundQueue = new KeyedSerialQueue<ConversationKey>();
  private stopped = false;

  // Observable counters
  private stats = {
    inboundReceived: 0,
    inboundAccepted: 0,
    inboundFilteredEcho: 0,
    inboundFilteredAiToAiGuard: 0,
    inboundFilteredBacklog: 0,
    inboundFilteredGroupGate: 0,
    turnsExecuted: 0,
    turnsFailed: 0,
    turnsSilent: 0,
    outboundSent: 0,
    replyOutboundSent: 0,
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
    this.onOutboundSent = options.onOutboundSent;
    this.aiToAiPolicyOverrides = options.aiToAiPolicy;
    this.aiToAiGuard = new AiToAiGuard({
      ...aiToAiPolicyFromGroupPolicy(options.groupPolicy),
      ...this.aiToAiPolicyOverrides,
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
      isKnownAgent: (roomId, accountId) =>
        this.people.isKnownAgent(roomId, accountId),
      isConfirmedHuman: (roomId, accountId) =>
        this.people.isConfirmedHuman(roomId, accountId),
    });
  }

  syncIdentity(selfAccountId: string, selfDisplayName: string): void {
    this.ownAccountIds.add(selfAccountId);
    // N1: Update GroupGate in place without wiping consecutiveAutoReplies / cooldown state.
    this.groupGate.updateIdentity(selfAccountId, selfDisplayName);
  }

  /** Hot-applies owner group/AI-chat policy without recreating the coordinator. */
  updateGroupPolicy(groupPolicy: GroupPolicyConfig): void {
    this.groupGate.updatePolicy(groupPolicy);
    this.aiToAiGuard.updatePolicy({
      ...aiToAiPolicyFromGroupPolicy(groupPolicy),
      ...this.aiToAiPolicyOverrides,
    });
  }

  getGroupGateState(roomId: string): {
    consecutiveAutoReplies: number;
    cooldownUntil: number;
  } {
    return this.groupGate.getRoomState(roomId);
  }

  getStats() {
    const queues = [...this.queues.values()];
    return {
      ...this.stats,
      pendingInbound: queues.reduce((n, q) => n + q.pending.length, 0),
      turnsInFlight: queues.filter((q) => q.inFlight).length,
    };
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
    return { clearedSessions: clearSessionsOnSwap(this.queues), ...swap };
  }

  /**
   * Forces shutdown of any swapped-out runtimes still draining in-flight turns.
   */
  async shutdownRetiredRuntimes(): Promise<void> {
    await this.runtimeTracker.shutdownRetired();
  }

  getConversationStates(): ConversationRuntimeInfo[] {
    return collectConversationStates(
      this.queues,
      this.accountId,
      this.runtimeTracker.current,
    );
  }

  stop(): void {
    this.stopped = true;
    resetQueuesOnStop(this.queues);
  }

  /**
   * Entry point for every inbound message delivered by L1 Transport.
   */
  async handleInboundMessage(incoming: ChatMessage): Promise<void> {
    if (this.stopped) return;
    const message = normalizeInboundMessage(incoming);
    this.stats.inboundReceived += 1;
    const convKey = makeConversationKey(
      message.conversationType,
      message.conversationRef,
    );
    // Keep per-conversation state transitions ordered even when callers do not await.
    await this.inboundQueue.run(convKey, () =>
      this.processInboundMessage(message, convKey),
    );
  }

  private async processInboundMessage(
    message: ChatMessage,
    convKey: ConversationKey,
  ): Promise<void> {
    if (this.stopped) return;
    const selfId = this.transport.accountId ?? this.accountId;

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
    if (message.conversationType === "room" && !message.isBacklog) {
      await this.people.ensureRoomMembers(
        message.conversationRef,
        message.senderId,
      );
      if (this.stopped) return;
    }
    const sender = classifySender(message, this.ownAccountIds, this.people);
    let guardBlocked = false;
    let proactiveSuppressedUntil: number | undefined;
    if (sender.confirmedHuman && !message.isBacklog) {
      this.aiToAiGuard.resetConversation(convKey);
    }
    if (sender.knownAgent) {
      const decision = this.aiToAiGuard.evaluate(convKey, Date.now());
      if (!decision.allow) {
        guardBlocked = true;
        proactiveSuppressedUntil = decision.retryAt;
      }
    }
    const effectiveMessage: ChatMessage = {
      ...message,
      ...(sender.knownAgent ? { fromPeerAgent: true } : {}),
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
    if (this.stopped) return;

    // 2. Long-disconnect backlog messages are recorded only, not auto-replied.
    const queue = getOrCreateQueue(this.queues, convKey);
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
      if (!sender.knownAgent) {
        const staggerMs =
          this.aiToAiPolicy.mentionStaggerMs *
          this.people.peersNamedBefore(
            message.text,
            this.transport.displayName ?? "",
            message.conversationRef,
          );
        if (staggerMs > 0) {
          queue.staggerUntilMs = Math.max(
            queue.staggerUntilMs,
            Date.now() + staggerMs,
          );
        }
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
    this.stats.inboundAccepted += 1;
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

  private scheduleDebounce(
    convKey: ConversationKey,
    queue: ConvQueueState,
  ): void {
    if (queue.debounceTimer) {
      clearTimeout(queue.debounceTimer);
      queue.debounceTimer = null;
    }
    const delayMs = computeDebounceDelay(
      queue,
      this.debounceMs,
      this.aiToAiPolicy.minReplyDelayMs,
      Date.now(),
    );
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
    const queue = getOrCreateQueue(this.queues, convKey);
    if (queue.inFlight || queue.pending.length === 0) return;

    queue.inFlight = true;
    let batch = queue.pending.splice(0, queue.pending.length);
    queue.staggerUntilMs = 0;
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
        batch = batch.filter((m) => this.groupGate.evaluate(m).allow);
      }
      // Hot policy updates must also stop queued peer messages in DMs before they run.
      const guardFiltered: ChatMessage[] = [];
      batch = batch.filter((m) => {
        if (!m.fromPeerAgent) return true;
        if (this.aiToAiGuard.evaluate(convKey, Date.now()).allow) return true;
        guardFiltered.push(m);
        return false;
      });
      for (const m of guardFiltered) {
        this.stats.inboundFilteredAiToAiGuard += 1;
        this.log(
          "debug",
          "orchestrator",
          `AI-to-AI guard paused queued reply (${convKey}, peer=${m.senderId}): cooldown/daily cap`,
        );
        if (type === "room") this.overhear(queue, m);
      }
      if (batch.length === 0) return;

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
        people: await this.people.describeConversation(
          convKey,
          [...overheard, ...batch],
          this.aiToAiGuard.remainingTurns(convKey, Date.now()),
        ),
        overheard,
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
                  viaTool: true,
                });
                sentInTurn += res.sentCount;
                return res;
              },
              ...createMemoryTools(this.companion, this.accountId, convKey),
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
      } else {
        if (batch.some((m) => m.fromPeerAgent)) {
          this.aiToAiGuard.recordReply(convKey, Date.now());
        }
        if (type === "room" && batch.some((m) => !m.fromPeerAgent)) {
          const breaker = this.groupGate.recordBotReply(ref);
          if (breaker.tripped) {
            this.log(
              "warn",
              "group-gate",
              `Room ${ref} reached ${breaker.consecutiveAutoReplies} consecutive auto-replies; entering silent cooldown`,
            );
          }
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
      this.onTurnSuccess?.(convKey, {
        sentCount: sentInTurn,
        viaTool: Boolean(result.sentViaTool),
      });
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

  /** Runs a proactive wake turn through the shared serial queue and token bucket. */
  async triggerProactiveTurn(params: {
    convKey: ConversationKey;
    priority: OutboundPriority;
    promptHint: string;
  }): Promise<ProactiveTurnResult> {
    return runProactiveTurn(
      {
        isStopped: () => this.stopped,
        queues: this.queues,
        aiToAiGuard: this.aiToAiGuard,
        people: this.people,
        transport: this.transport,
        accountId: this.accountId,
        ownAccountIds: this.ownAccountIds,
        companion: this.companion,
        homeDir: this.homeDir,
        workspaceRoot: this.workspaceRoot,
        runtimeTracker: this.runtimeTracker,
        scheduleDebounce: (convKey, queue) =>
          this.scheduleDebounce(convKey, queue),
        sendOutbound: (convKey, text, options) =>
          this.sendOutbound(convKey, text, options),
        onTurnSuccess: (convKey, outcome) =>
          this.onTurnSuccess?.(convKey, outcome),
        log: (level, scope, message) => this.log(level, scope, message),
      },
      params,
    );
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
          const proactive = Boolean(options.proactive);
          if (!proactive) this.stats.replyOutboundSent += 1;
          this.onOutboundSent?.(convKey, {
            proactive,
            viaTool: Boolean(options.viaTool),
          });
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
