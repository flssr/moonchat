import type {
  BackgroundLlmPort,
  ChatMessage,
  CompanionPort,
  ConversationKey,
  ConversationType,
  MemorySnippet,
  MoodSnapshot,
  SendMessageResult,
  TurnContext,
} from "@jadekaninchen/core";
import { CostGuard, type CostGuardConfig } from "./cost-guard.js";
import { MemoryService } from "./memory-service.js";
import { MoodService } from "./mood-service.js";
import { PersonaService } from "./persona-service.js";
import { ProactiveEngine, type ProactiveConfig } from "./proactive-engine.js";

export interface CompanionServiceOptions {
  homeDir: string;
  backgroundLlmProvider?: (accountId: string) => BackgroundLlmPort | null;
  personaIdProvider?: (accountId: string) => string;
  costGuardConfig?: Partial<CostGuardConfig>;
  proactiveConfig?: Partial<ProactiveConfig>;
  compactThresholdMessages?: number;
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
  private readonly lastPrunedAt = new Map<string, number>();

  constructor(options: CompanionServiceOptions) {
    this.backgroundLlmProvider = options.backgroundLlmProvider;
    this.personaIdProvider = options.personaIdProvider;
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
      now: options.now,
      onReminderExtracted: (accountId, convKey, rem) => {
        this.proactive.addReminder(accountId, convKey, rem);
      },
      onMoodExtracted: (accountId, delta) => {
        this.mood.applyJudgeDelta(accountId, delta);
      },
    });
  }

  async recordInbound(
    accountId: string,
    convKey: ConversationKey,
    message: ChatMessage,
  ): Promise<void> {
    this.memory.appendInbound(accountId, convKey, message);

    // Fast-path zero-cost keyword mood scoring
    const weight = message.conversationType === "dm" ? 1.0 : 0.5;
    this.mood.applyInboundMessage(accountId, message.text, weight);

    // Reset unanswered proactive streak on real human inbound message
    if (!message.isBacklog) {
      this.proactive.recordUserActivity(accountId, convKey);
    }

    // Trigger non-blocking background compaction when threshold reached
    const llm = this.backgroundLlmProvider?.(accountId) ?? null;
    void this.memory.maybeCompact(accountId, convKey, llm).catch(() => {});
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
      recentRawLines: mem.recentRawLines,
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
