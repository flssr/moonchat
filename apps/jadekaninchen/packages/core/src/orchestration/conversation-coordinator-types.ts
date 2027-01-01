import type {
  ChatMessage,
  CompanionPort,
  ConversationKey,
  ConversationRuntime,
  GroupPolicyConfig,
  LogEntry,
  TransportPort,
} from "../types.js";
import type { AiToAiPolicyConfig } from "./ai-to-ai-guard.js";
import type { ManagedAiAccount } from "./conversation-people.js";
import type { OutboundRateLimiter } from "./rate-limiter.js";

export interface TurnSuccessOutcome {
  sentCount: number;
  viaTool: boolean;
  proactive?: boolean;
}

export interface OutboundSentOutcome {
  proactive: boolean;
  viaTool: boolean;
}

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
  onTurnSuccess?: (
    convKey: ConversationKey,
    outcome?: TurnSuccessOutcome,
  ) => void;
  onOutboundSent?: (
    convKey: ConversationKey,
    outcome: OutboundSentOutcome,
  ) => void;
}

export interface ConvQueueState {
  inFlight: boolean;
  pending: ChatMessage[];
  overheard: ChatMessage[];
  staggerUntilMs: number;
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

export interface ProactiveTurnResult {
  sentCount: number;
  skippedBusy: boolean;
  skippedSuppressed?: boolean;
}
