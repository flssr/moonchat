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
  /** Marks messages sent by a sibling managed AI account on this daemon. */
  fromPeerAgent?: boolean;
  /** Proactive silence checks are deferred until this timestamp while AI-to-AI guard is paused. */
  proactiveSuppressedUntil?: number;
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
  coverRev?: string;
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
  /** Deterministic hash of persistent memory files, independent of per-turn Top-8 selection. */
  memoryStateHash?: string;
  recentRawLines: string[];
  /** Calls since the last chat message: a running session has not seen them yet. */
  callNews?: string[];
  /** Only in the private chat with the agent's owner, and only where calls exist. */
  calls?: CallAwareness | null;
  /** True for proactive wakes (Phase 1); false for reactive user messages. */
  isProactive: boolean;
  /** Who is who in this conversation, and how much talk with other AIs is left. */
  people?: ConversationPeople;
  /** Room messages since the last turn that were not addressed to this account. */
  overheard?: ChatMessage[];
}

export interface ConversationPeople {
  /** Display names by platform account id. */
  names: Record<string, string>;
  /** Other managed AI accounts in this conversation. */
  aiPeerIds: string[];
  /** Replies to other AIs left before the pause; 0 while paused or switched off. */
  aiTurnsLeft: number;
}

/** What the agent may know and say about video calls with its owner. */
export interface CallAwareness {
  /** Whether a call would connect now; null while that is not known yet. */
  ready: boolean | null;
  /** The agent may ring the owner itself. */
  mayRing: boolean;
  /** Time and length of the last call, or null without one. */
  last: string | null;
}

export interface CallRequestResult {
  ringing: boolean;
  /** For the agent: what happened and how to go on. */
  message: string;
}

/** Video calls between an agent and its owner, provided by the daemon. */
export interface CallPort {
  awareness(accountId: string, convKey: ConversationKey): CallAwareness | null;
  /** The handler of the call tool for one turn, or undefined where the agent may not call. */
  tool(
    accountId: string,
    convKey: ConversationKey,
    messages: readonly ChatMessage[],
  ): ((reason: string) => Promise<CallRequestResult>) | undefined;
}

export interface BackgroundLlmMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type MemoryCompactionStatus =
  | "compacted"
  | "skipped_threshold"
  | "skipped_empty"
  | "skipped_busy"
  | "skipped_backoff"
  | "failed_unavailable"
  | "failed_budget"
  | "failed_llm"
  | "failed_parse";

export interface MemoryCompactionResult {
  compacted: boolean;
  status: MemoryCompactionStatus;
  factsAdded: number;
  messagesCompacted: number;
  throughSeq: number;
  previousThroughSeq: number;
  remainingUncompacted: number;
  summary?: string;
  error?: string;
}

export interface SummarizeToolResult {
  ok: boolean;
  compacted: boolean;
  status: MemoryCompactionStatus;
  messagesCompacted?: number;
  throughSeq?: number;
  factsAdded?: number;
  remainingUncompacted?: number;
  summary?: string;
  error?: string;
}

/**
 * Narrow LLM port injected into Phase 1 Product-Services (MemoryService / MoodService).
 */
export interface BackgroundLlmPort {
  complete(input: {
    messages: BackgroundLlmMessage[];
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
    /** Manual user-triggered work dequeues before automatic background work. */
    priority?: "manual" | "auto";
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
  summarize?(
    accountId: string,
    convKey: ConversationKey,
    options?: { force?: boolean },
  ): Promise<MemoryCompactionResult>;
  getMood?(accountId: string): Promise<MoodSnapshot>;
}

// ============================================================================
// Layer 4 Agent Harness & Runtime Port
// ============================================================================

export type BuiltinHarnessBrand =
  "opencode" | "dsh" | "codex" | "claude" | "antigravity";

export type HarnessBrand = BuiltinHarnessBrand | "custom";

export type HarnessTransportKind =
  "acp" | "codex-app-server" | "claude-stream-json";

export type RuntimeType = HarnessTransportKind;

export type HarnessAvailability =
  "ready" | "needs_auth" | "not_installed" | "outdated" | "error";

export type HarnessAuthStatus = "authenticated" | "unauthenticated" | "unknown";

export type HarnessAuthMode = "cli_login" | "api_key" | "local_config";

export interface HarnessCapabilities {
  modelDiscovery: "cli" | "session" | "hybrid" | "none";
  supportsEffort: boolean;
  effortLevels?: readonly string[];
  supportsProfile: boolean;
  supportsCustomCwd: boolean;
  authModes: readonly HarnessAuthMode[];
}

export interface HarnessEffortOption {
  value: string;
  label: string;
  description?: string;
}

export interface HarnessModelOption {
  id: string;
  displayName: string;
  provider?: string;
  description?: string;
  isDefault?: boolean;
  efforts?: readonly HarnessEffortOption[];
  defaultEffort?: string;
}

export interface HarnessRemediation {
  summaryKey: string;
  installCommand?: string;
  loginCommand?: string;
  docsUrl?: string;
}

export type HarnessErrorCategory =
  "connection" | "auth" | "rate_limit" | "harness" | "unknown";

export type HarnessErrorCode =
  | "rate_limit"
  | "harness_not_installed"
  | "harness_auth_required"
  | "harness_outdated"
  | "harness_model_unavailable"
  | "harness_quota_or_rate_limit"
  | "harness_turn_timeout"
  | "harness_failed"
  | "auth"
  | "connection"
  | "unknown";

export interface HarnessHumanError {
  category: HarnessErrorCategory;
  code: HarnessErrorCode;
  brand?: HarnessBrand;
  title: string;
  suggestion: string;
  remediation?: HarnessRemediation;
  raw: string;
}

export interface HarnessBrandMeta {
  brand: HarnessBrand;
  displayName: string;
  description: string;
  transport: HarnessTransportKind;
  defaultCommand: string;
  defaultArgs: string[];
  defaultPassEnv: string[];
  modelPlaceholder: string;
  minVersion?: string;
  installCommand?: string;
  loginCommand?: string;
  docsUrl?: string;
  capabilities: HarnessCapabilities;
}

export interface HarnessProbeReport {
  brand: HarnessBrand;
  profileId: string;
  availability: HarnessAvailability;
  resolvedCommand: string | null;
  commandSource: "override" | "path" | "probe" | "none";
  version: string | null;
  minVersion?: string;
  authStatus: HarnessAuthStatus;
  authDetail?: string;
  remediation?: HarnessRemediation;
  checkedAt: string;
}

export interface HarnessModelDiscoveryResult {
  models: HarnessModelOption[];
  source: "cli" | "session" | "config" | "none";
  defaultModel?: string;
  warning?: string;
  cachedAt: string;
}

export interface HarnessTestResult {
  ok: boolean;
  latencyMs: number;
  resolvedCommand: string | null;
  version: string | null;
  resolvedModel?: string;
  error?: HarnessHumanError;
}

export interface HarnessProfileConfig {
  id: string;
  brand: HarnessBrand;
  builtin: boolean;
  name: string;
  description?: string;
  /** Effective command for custom profiles or serialized display; built-ins fall back to brand default. */
  command?: string;
  args?: string[];
  commandOverride?: string;
  argsOverride?: string[];
  /** Optional model id; blank uses the harness default. */
  model?: string;
  /** Optional reasoning effort / variant level supported by the brand. */
  effort?: string;
  /** Brand-specific options (e.g. `{ profile: "acp", dshHome }` or `{ codexHome }`). */
  brandOptions?: Record<string, unknown>;
  /** Optional working directory override for subprocess; defaults to isolated per-conversation workspace. */
  cwd?: string;
  env?: Record<string, string>;
  /** Explicit host env var names allowed to pass through to this harness subprocess. */
  passEnv?: string[];
  handshakeTimeoutMs?: number;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  allowInBandFallback?: boolean;
}

export type AgentPresetConfig = HarnessProfileConfig;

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
    /** Sticker names in the text that do not exist and were left out. */
    unknownStickers?: string[];
  }>;
  // Phase 1 optional narrow memory tools
  recall?: (query: string, limit?: number) => Promise<MemorySnippet[]>;
  remember?: (fact: string, topic?: string) => Promise<void>;
  /** Rings the owner. Missing wherever the agent may not call. */
  call?: (reason: string) => Promise<CallRequestResult>;
  summarize?: () => Promise<SummarizeToolResult>;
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
  readonly brand?: HarnessBrand;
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
  /** Whether this account chats with other AI accounts on this daemon, in DMs and rooms (default true). */
  aiChatEnabled?: boolean;
  /** Replies in a row to other AIs in one conversation before a pause (default 8). */
  aiChatMaxTurns?: number;
  /** Length of that pause in ms (default 600000 = 10m). */
  aiChatCooldownMs?: number;
  /** Replies per day to other AIs in one conversation (default 60). */
  aiChatMaxPerDay?: number;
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
  harnessBrand?: HarnessBrand;
}

export interface AccountSecrets {
  accountKey: string;
}

export interface GlobalConfig {
  controlHost: string;
  controlPort: number;
  timezone: string;
  language: string;
  defaultApiBase: string;
  defaultPresetId: string;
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
