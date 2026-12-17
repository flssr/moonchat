import { appendJsonl } from "../storage/atomic-fs.js";
import { getAccountPaths } from "../storage/paths.js";
import type {
  ChatMessage,
  CompanionPort,
  ConversationKey,
  ConversationType,
  SendMessageResult,
  TurnContext,
} from "../types.js";

/**
 * Phase 0 default CompanionPort implementation:
 * - Appends inbound/outbound messages to `accounts/<accountId>/memory/raw/<convKey>.jsonl`
 *   so raw logs are already collected in the exact Phase 1 directory layout.
 * - Returns neutral context (no summary/memory/mood injection) with zero LLM overhead.
 * Phase 1 replaces this with MemoryService + MoodService + PersonaService without changing L2.
 */
export class NoopCompanionService implements CompanionPort {
  private readonly homeDir: string;

  constructor(homeDir: string) {
    this.homeDir = homeDir;
  }

  async recordInbound(
    accountId: string,
    convKey: ConversationKey,
    message: ChatMessage,
  ): Promise<void> {
    const rawFile = getAccountPaths(this.homeDir, accountId).rawFileFor(
      convKey,
    );
    appendJsonl(rawFile, {
      dir: "in",
      ts: message.sentAt || new Date().toISOString(),
      messageId: message.messageId,
      convSeq: message.convSeq,
      senderId: message.senderId,
      text: message.text,
      replyTo: message.replyTo,
      isBacklog: Boolean(message.isBacklog),
    });
  }

  async recordOutbound(
    accountId: string,
    convKey: ConversationKey,
    message: SendMessageResult,
  ): Promise<void> {
    const rawFile = getAccountPaths(this.homeDir, accountId).rawFileFor(
      convKey,
    );
    appendJsonl(rawFile, {
      dir: "out",
      ts: message.sentAt || new Date().toISOString(),
      messageId: message.messageId,
      convSeq: message.convSeq,
      senderId: message.senderId,
      text: message.text,
      replyTo: message.replyTo,
    });
  }

  async buildContext(input: {
    accountId: string;
    selfDisplayName: string;
    conversationKey: ConversationKey;
    conversationType: ConversationType;
    conversationRef: string;
    messages: ChatMessage[];
  }): Promise<TurnContext> {
    return {
      accountId: input.accountId,
      selfDisplayName: input.selfDisplayName,
      conversationKey: input.conversationKey,
      conversationType: input.conversationType,
      conversationRef: input.conversationRef,
      messages: input.messages,
      persona: null,
      mood: null,
      memorySummary: null,
      memoryFacts: [],
      recentRawLines: [],
      isProactive: false,
    };
  }
}
