export type ConversationType = "dm" | "room";

export type ConversationKey = `${ConversationType}:${string}`;

export function makeConversationKey(
  type: ConversationType,
  ref: string,
): ConversationKey {
  return `${type}:${ref}`;
}

export function parseConversationKey(key: ConversationKey): {
  type: ConversationType;
  ref: string;
} {
  const idx = key.indexOf(":");
  if (idx <= 0) {
    throw new Error(`Invalid conversation key: ${key}`);
  }
  const type = key.slice(0, idx);
  const ref = key.slice(idx + 1);
  if (type !== "dm" && type !== "room") {
    throw new Error(`Invalid conversation type in key: ${key}`);
  }
  return { type, ref };
}

export interface MessageReply {
  messageId: string;
  senderId: string;
  text: string;
}

export interface ChatMessage {
  messageId: string;
  conversationId: string;
  convSeq: string;
  senderId: string;
  clientMessageId: string | null;
  text: string;
  sentAt: string;
  unreadDelta: number;
  conversationType: ConversationType;
  conversationRef: string;
  replyTo: MessageReply | null;
  /** True when recovered during SYNC after a long disconnect (> backlogThresholdMs). */
  isBacklog?: boolean;
}

export interface ConversationState {
  conversationId: string;
  conversationType: ConversationType;
  conversationRef: string;
  readSeq: string;
  latestSeq: string;
  unreadCount: number;
  latestMessage: ChatMessage | null;
}

export interface TypingEvent {
  senderId: string;
  sentAt: string;
  expiresInMs: number;
}

export interface SessionInfo {
  accountId: string;
  displayName: string;
  type: string;
  avatar: string | null;
  loginToken: string;
  loginExpiresAt: string;
  dispatch: {
    gatewayUrl: string;
    credential: string;
  };
  expiresAt: string;
}

export interface AccountProfile {
  accountId: string;
  displayName: string;
  avatar: string | null;
  isFriend?: boolean;
  gender?: string;
  birthday?: string | null;
  updatedAt?: string;
}

export interface FriendItem {
  peerAccountId: string;
  displayName: string;
  avatar: string | null;
  status: string;
  incoming: boolean;
  requestedAt: string;
  online?: boolean;
}

export interface RoomItem {
  roomId: string;
  name: string;
  ownerAccountId: string;
  joinedAt?: string;
  description?: string | null;
  memberCount?: number;
}

export interface RoomMemberItem {
  accountId: string;
  displayName: string;
  avatar: string | null;
  isFriend: boolean;
  joinedAt: string;
}

export type SyncState =
  "DISCONNECTED" | "CONNECTING" | "READY" | "SYNCING" | "LIVE";

export interface SyncCursorRecord {
  conversationId: string;
  conversationType: ConversationType;
  conversationRef: string;
  lastAppliedSeq: string;
  lastReadSeq: string;
  latestSeq: string;
  unreadCount: number;
  lastSnapshotAt: string;
  /** Set when visible history exhausted before snapshot latest_seq (e.g. invisible pre-join room range). */
  historyExhaustedTargetSeq?: string;
}

export type SyncCursorMap = Record<string, SyncCursorRecord>;

export interface SendMessageInput {
  text: string;
  clientMessageId?: string;
  replyToMessageId?: string;
}

export interface SendMessageResult {
  messageId: string;
  conversationId: string;
  convSeq: string;
  senderId: string;
  clientMessageId: string | null;
  text: string;
  sentAt: string;
  conversationType: ConversationType;
  conversationRef: string;
  replyTo: MessageReply | null;
}

export interface HistoryQuery {
  beforeSeq?: string;
  afterSeq?: string;
  limit?: number;
}

/**
 * Layer 1 Transport Port.
 * Explicitly omits `leaveGroup` (MondChat returns 403 for agent accounts).
 */
export interface TransportEvents {
  onStateChange?: (state: SyncState, detail?: string) => void;
  onMessage?: (message: ChatMessage) => void;
  onConversationRead?: (state: ConversationState) => void;
  onTyping?: (event: TypingEvent) => void;
  onError?: (error: Error) => void;
  onRateLimited?: (retryAfterMs: number) => void;
}

export interface TransportPort {
  readonly state: SyncState;
  readonly accountId: string | null;
  readonly displayName: string | null;
  start(events: TransportEvents): Promise<void>;
  stop(): Promise<void>;
  sendMessage(
    type: ConversationType,
    ref: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult>;
  sendTyping(peerAccountId: string): boolean;
  markRead(
    type: ConversationType,
    ref: string,
    readSeq: string,
    readMessageId: string,
  ): Promise<ConversationState>;
  getHistory(
    type: ConversationType,
    ref: string,
    query?: HistoryQuery,
  ): Promise<ChatMessage[]>;
  getUnreadSnapshot(): Promise<ConversationState[]>;
  getMyProfile(): Promise<AccountProfile>;
  getProfile(accountId: string): Promise<AccountProfile>;
  listFriends(status?: string): Promise<FriendItem[]>;
  listRooms(): Promise<RoomItem[]>;
  getRoomInfo(roomId: string): Promise<RoomItem>;
  getRoomMembers(
    roomId: string,
    page?: number,
    size?: number,
  ): Promise<RoomMemberItem[]>;
  getCursors(): SyncCursorMap;
}

// ============================================================================
// Layer 3 Companion / Product-Services Ports (Phase 1 placeholders)
// ============================================================================

export type MoodLevel = "bright" | "good" | "normal" | "low" | "sad";
export type MoodToneTag = "playful" | "touched" | "annoyed" | "hurt" | null;

export interface MoodSnapshot {
  value: number;
  level: MoodLevel;
  toneTag: MoodToneTag;
  reason: string | null;
  updatedAt: string;
}

export interface MemorySnippet {
  source: "summary" | "memory" | "topic" | "raw";
  text: string;
  score?: number;
}

export interface PersonaCard {
  id: string;
  name: string;
  content: string;
}

export interface TurnContext {
  accountId: string;
  selfDisplayName: string;
  conversationKey: ConversationKey;
  conversationType: ConversationType;
  conversationRef: string;
  messages: ChatMessage[];
  persona: PersonaCard | null;
  mood: MoodSnapshot | null;
  memorySummary: string | null;
  memoryFacts: string[];
  recentRawLines: string[];
  /** True for proactive wakes (Phase 1); false for reactive user messages. */
  isProactive: boolean;
}

export interface BackgroundLlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Narrow LLM port injected into Phase 1 Product-Services (MemoryService / MoodService).
 * Implemented by `@jadekaninchen/runtime-direct-llm`.
 */
export interface BackgroundLlmPort {
  complete(input: {
    messages: BackgroundLlmMessage[];
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
  }): Promise<{
    text: string;
    usage?: { promptTokens?: number; completionTokens?: number };
  }>;
}

/**
 * Phase 1 Companion Port.
 * Zero dependency on ACP, WebSocket, or MondChat protocol.
 * Phase 0 mounts `NoopCompanionService` which persists raw JSONL and returns neutral context.
 */
export interface CompanionPort {
  recordInbound(
    accountId: string,
    convKey: ConversationKey,
    message: ChatMessage,
  ): Promise<void>;
  recordOutbound(
    accountId: string,
    convKey: ConversationKey,
    message: SendMessageResult,
  ): Promise<void>;
  buildContext(input: {
    accountId: string;
    selfDisplayName: string;
    conversationKey: ConversationKey;
    conversationType: ConversationType;
    conversationRef: string;
    messages: ChatMessage[];
  }): Promise<TurnContext>;
  recall?(
    accountId: string,
    convKey: ConversationKey,
    query: string,
    limit?: number,
  ): Promise<MemorySnippet[]>;
  remember?(
    accountId: string,
    convKey: ConversationKey,
    fact: string,
    topic?: string,
  ): Promise<void>;
  getMood?(accountId: string): Promise<MoodSnapshot>;
}

// ============================================================================
// Layer 4 Agent Runtime Port
// ============================================================================

export type RuntimeType = "acp" | "direct-llm";

export interface AcpPresetConfig {
  id: string;
  name: string;
  type: "acp";
  description?: string;
  command: string;
  args: string[];
  /** Optional ACP model id selected via session/set_config_option after session/new; blank uses the agent default. */
  model?: string;
  /** Optional working directory override for ACP subprocess; defaults to isolated per-conversation workspace. */
  cwd?: string;
  env?: Record<string, string>;
  /** Explicit host env var names allowed to pass through to this ACP preset (e.g. ["GEMINI_API_KEY"]). */
  passEnv?: string[];
  handshakeTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  allowInBandFallback?: boolean;
}

export interface DirectLlmPresetConfig {
  id: string;
  name: string;
  type: "direct-llm";
  description?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  apiKeyEnv?: string;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

export type AgentPresetConfig = AcpPresetConfig | DirectLlmPresetConfig;

export interface RuntimeToolHandlers {
  getUnread: () => Promise<{
    conversationKey: ConversationKey;
    conversationType: ConversationType;
    conversationRef: string;
    messages: Array<{
      messageId: string;
      convSeq: string;
      senderId: string;
      text: string;
      sentAt: string;
      replyTo: MessageReply | null;
    }>;
  }>;
  sendMessage: (input: { text: string; replyToMessageId?: string }) => Promise<{
    sentCount: number;
    messageIds: string[];
  }>;
  // Phase 1 optional narrow memory tools
  recall?: (query: string, limit?: number) => Promise<MemorySnippet[]>;
  remember?: (fact: string, topic?: string) => Promise<void>;
}

export interface RuntimeTurnInput {
  accountId: string;
  conversationKey: ConversationKey;
  workspaceDir: string;
  context: TurnContext;
  tools: RuntimeToolHandlers;
}

export interface RuntimeTurnResult {
  sentViaTool: boolean;
  sentCount: number;
  /** Only populated when runtime ran in-band fallback (no MCP tool call). */
  inBandText?: string | null;
  silent: boolean;
  durationMs: number;
  runtimeSessionId?: string;
  stderrTail?: string[];
}

export interface ConversationRuntime {
  readonly type: RuntimeType;
  runTurn(input: RuntimeTurnInput): Promise<RuntimeTurnResult>;
  resetConversation(
    accountId: string,
    conversationKey: ConversationKey,
  ): Promise<void>;
  getSessionId?(
    accountId: string,
    conversationKey: ConversationKey,
  ): string | null;
  shutdown(): Promise<void>;
}

// ============================================================================
// Account, Group Policy & Control Plane Models
// ============================================================================

export type OutboundPriority = "P0" | "P1" | "P2";

export interface GroupPolicyConfig {
  /** Default true: only reply in group when @mentioned or replying to self. */
  requireMentionOrReply: boolean;
  /** Optional allowlist of room IDs; empty/undefined allows all joined rooms. */
  allowedRoomIds?: string[];
  /** Sender IDs to ignore (e.g., known external bots). */
  ignoreSenderIds?: string[];
  /** Max consecutive auto-replies in a group before silent cooldown (default 3). */
  maxConsecutiveAutoReplies?: number;
  /** Cooldown duration in ms after circuit breaker trips (default 300000 = 5m). */
  cooldownMs?: number;
}

export interface AccountConfig {
  id: string;
  label: string;
  apiBase: string;
  presetId: string;
  enabled: boolean;
  persona?: string;
  groupPolicy: GroupPolicyConfig;
  debounceMs?: number;
  chunkPauseMs?: number;
  createdAt: string;
  updatedAt: string;
}

/** Public view of an account; NEVER exposes secrets. */
export interface AccountPublicView extends AccountConfig {
  hasAccountKey: boolean;
  hasLlmApiKey: boolean;
}

export interface AccountSecrets {
  accountKey: string;
  llmApiKey?: string;
}

export interface GlobalConfig {
  controlHost: string;
  controlPort: number;
  timezone: string;
  language: string;
  defaultApiBase: string;
  workspaceRoot?: string;
  backlogThresholdMs: number;
  debounceMs: number;
  chunkPauseMs: number;
}

export interface LogEntry {
  ts: string;
  level: "debug" | "info" | "warn" | "error";
  accountId?: string;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}
