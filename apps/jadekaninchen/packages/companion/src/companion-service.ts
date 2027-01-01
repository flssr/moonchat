import type {
  BackgroundLlmPort,
  ChatMessage,
  CompanionPort,
  ConversationKey,
  ConversationType,
  LogEntry,
  MemoryCompactionResult,
  MemorySnippet,
  MoodSnapshot,
  SendMessageResult,
  TurnContext,
} from "@jadekaninchen/core";
import { CostGuard, type CostGuardConfig } from "./cost-guard.js";
import { parseSummaryMarkdown } from "./memory-compactor.js";
import { MemoryService } from "./memory-service.js";
import { MoodService } from "./mood-service.js";
import { PersonaService } from "./persona-service.js";
import { ProactiveEngine, type ProactiveConfig } from "./proactive-engine.js";

export interface CompanionServiceOptions {
  homeDir: string;
  backgroundLlmProvider?: (accountId: string) => BackgroundLlmPort | null;
  personaIdProvider?: (accountId: string) => string;
  selfDisplayNameProvider?: (accountId: string) => string | undefined;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
  costGuardConfig?: Partial<CostGuardConfig>;
  proactiveConfig?: Partial<ProactiveConfig>;
  compactThresholdMessages?: number;
  compactThresholdChars?: number;
  now?: () => number;
}

/**
 * Full Layer 3 Product-Services implementation of `CompanionPort`:
 * Combines MemoryService (4-tier text + FTS5), MoodService (scalar + half-life + toneTag),
 * PersonaService, ProactiveEngine, and CostGuard with ZERO coupling to ACP or MondChat protocol.
 */
export class CompanionService implements CompanionPort {
  readonly costGuard: CostGuard;
  readonly memory: MemoryService;
  readonly mood: MoodService;
  readonly persona: PersonaService;
  readonly proactive: ProactiveEngine;

  private readonly backgroundLlmProvider?: (
    accountId: string,
  ) => BackgroundLlmPort | null;
  private readonly personaIdProvider?: (accountId: string) => string;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;
  private readonly lastPrunedAt = new Map<string, number>();

  constructor(options: CompanionServiceOptions) {
    this.backgroundLlmProvider = options.backgroundLlmProvider;
    this.personaIdProvider = options.personaIdProvider;
    this.onLog = options.onLog;
    this.costGuard = new CostGuard({
      homeDir: options.homeDir,
      config: options.costGuardConfig,
      now: options.now,
    });
    this.mood = new MoodService({
      homeDir: options.homeDir,
      now: options.now,
    });
    this.persona = new PersonaService(options.homeDir);
    this.proactive = new ProactiveEngine({
      homeDir: options.homeDir,
      config: options.proactiveConfig,
      moodService: this.mood,
      now: options.now,
    });
    this.memory = new MemoryService({
      homeDir: options.homeDir,
      costGuard: this.costGuard,
      compactThresholdMessages: options.compactThresholdMessages,
      compactThresholdChars: options.compactThresholdChars,
      selfDisplayNameProvider: options.selfDisplayNameProvider,
      now: options.now,
      onReminderExtracted: (accountId, convKey, rem) => {
        this.proactive.addReminder(accountId, convKey, rem);
      },
      onMoodExtracted: (accountId, delta) => {
        this.mood.applyJudgeDelta(accountId, delta);
      },
    });
  }

  private logCompactionResult(
    accountId: string,
    convKey: ConversationKey,
    result: MemoryCompactionResult,
    trigger: "auto" | "manual",
  ): void {
    const failed = result.status.startsWith("failed_");
    const skipped = result.status.startsWith("skipped_");
    const level: LogEntry["level"] = failed
      ? result.status === "failed_llm" || result.status === "failed_parse"
        ? "error"
        : "warn"
      : skipped
        ? result.status === "skipped_threshold"
          ? "debug"
          : "info"
        : "info";
    const detail = result.compacted
      ? `messagesCompacted=${result.messagesCompacted} throughSeq=${result.throughSeq} factsAdded=${result.factsAdded} remaining=${result.remainingUncompacted}`
      : result.error
        ? `error=${result.error}`
        : `throughSeq=${result.throughSeq} remaining=${result.remainingUncompacted}`;
    this.onLog?.({
      level,
      accountId,
      scope: "memory",
      message: `Memory compaction ${trigger} ${result.status} (${convKey}): ${detail}`,
      meta: {
        status: result.status,
        trigger,
        conversationKey: convKey,
        factsAdded: result.factsAdded,
        messagesCompacted: result.messagesCompacted,
        throughSeq: result.throughSeq,
      },
    });
  }

  async recordInbound(
    accountId: string,
    convKey: ConversationKey,
    message: ChatMessage,
  ): Promise<void> {
    this.memory.appendInbound(accountId, convKey, message);

    // Fast-path zero-cost keyword mood scoring; backlog replay must not rewrite current mood.
    if (!message.isBacklog) {
      const weight = message.conversationType === "dm" ? 1.0 : 0.5;
      this.mood.applyInboundMessage(accountId, message.text, weight);
      this.proactive.recordUserActivity(accountId, convKey);
    }
    if (
      message.proactiveSuppressedUntil !== undefined &&
      message.proactiveSuppressedUntil > Date.now()
    ) {
      this.proactive.deferConversation(
        accountId,
        convKey,
        message.proactiveSuppressedUntil,
      );
    }

    if (message.isBacklog) return;

    // Trigger non-blocking background compaction when threshold reached.
    const llm = this.backgroundLlmProvider?.(accountId) ?? null;
    void this.memory
      .maybeCompact(accountId, convKey, llm)
      .then((result) =>
        this.logCompactionResult(accountId, convKey, result, "auto"),
      )
      .catch((err) => {
        this.onLog?.({
          level: "error",
          accountId,
          scope: "memory",
          message: `Background memory compaction crashed (${convKey}): ${err instanceof Error ? err.message : String(err)}`,
        });
      });
  }

  async summarize(
    accountId: string,
    convKey: ConversationKey,
    options: { force?: boolean } = {},
  ): Promise<MemoryCompactionResult> {
    try {
      const llm = this.backgroundLlmProvider?.(accountId) ?? null;
      const result = await this.memory.maybeCompact(accountId, convKey, llm, {
        force: options.force ?? true,
        includeTail: true,
        priority: options.force === false ? "auto" : "manual",
      });
      this.logCompactionResult(accountId, convKey, result, "manual");
      return result;
    } catch (err) {
      let throughSeq = 0;
      let remainingUncompacted = 0;
      try {
        const files = this.memory.readEditableFiles(accountId, convKey);
        throughSeq = parseSummaryMarkdown(files.summaryMd).throughSeq;
        remainingUncompacted = this.memory
          .readRawLines(accountId, convKey)
          .filter((m) => (Number(m.convSeq) || 0) > throughSeq).length;
      } catch {
        // Best-effort progress snapshot when the failure itself is an I/O error.
      }
      const result: MemoryCompactionResult = {
        compacted: false,
        status: "failed_llm",
        factsAdded: 0,
        messagesCompacted: 0,
        throughSeq,
        previousThroughSeq: throughSeq,
        remainingUncompacted,
        error: err instanceof Error ? err.message : String(err),
      };
      this.logCompactionResult(accountId, convKey, result, "manual");
      return result;
    }
  }

  async recordOutbound(
    accountId: string,
    convKey: ConversationKey,
    message: SendMessageResult,
  ): Promise<void> {
    this.memory.appendOutbound(accountId, convKey, message);
  }

  async buildContext(input: {
    accountId: string;
    selfDisplayName: string;
    conversationKey: ConversationKey;
    conversationType: ConversationType;
    conversationRef: string;
    messages: ChatMessage[];
  }): Promise<TurnContext> {
    const personaId = this.personaIdProvider?.(input.accountId) ?? "default";
    const persona = this.persona.getPersona(input.accountId, personaId);
    const mood = this.mood.getSnapshot(input.accountId);
    const latestText = input.messages[input.messages.length - 1]?.text ?? "";
    const mem = this.memory.buildPromptMemory(
      input.accountId,
      input.conversationKey,
      latestText,
      input.messages.map((m) => m.messageId),
    );

    return {
      accountId: input.accountId,
      selfDisplayName: input.selfDisplayName,
      conversationKey: input.conversationKey,
      conversationType: input.conversationType,
      conversationRef: input.conversationRef,
      messages: input.messages,
      persona,
      mood,
      memorySummary: mem.summary,
      memoryFacts: mem.facts,
      memoryStateHash: mem.stateHash,
      recentRawLines: mem.recentRawLines,
      callNews: mem.callNews,
      isProactive: false,
    };
  }

  async recall(
    accountId: string,
    convKey: ConversationKey,
    query: string,
    limit = 6,
  ): Promise<MemorySnippet[]> {
    return this.memory.recall(accountId, convKey, query, limit);
  }

  async remember(
    accountId: string,
    convKey: ConversationKey,
    fact: string,
    topic?: string,
  ): Promise<void> {
    this.memory.remember(accountId, convKey, fact, { topic, source: "agent" });
  }

  async getMood(accountId: string): Promise<MoodSnapshot> {
    return this.mood.getSnapshot(accountId);
  }

  /**
   * N5: Periodic maintenance enforcing 30-day raw JSONL retention (throttled to every 6h per account).
   */
  runPeriodicMaintenance(accountId: string, force = false): number {
    const now = Date.now();
    const prev = this.lastPrunedAt.get(accountId) ?? 0;
    if (!force && now - prev < 6 * 3_600_000) {
      return 0;
    }
    this.lastPrunedAt.set(accountId, now);
    return this.memory.pruneAllConversations(accountId, 30);
  }

  shutdown(): void {
    this.memory.closeAll();
  }
}
