export type SyncState =
  "DISCONNECTED" | "CONNECTING" | "READY" | "SYNCING" | "LIVE";

export type MoodLevel = "bright" | "good" | "normal" | "low" | "sad";

export interface HumanError {
  category: string;
  code?: string;
  title: string;
  suggestion: string;
  raw: string;
}

export interface CoordinatorStats {
  inboundReceived: number;
  inboundFilteredEcho: number;
  inboundFilteredBacklog: number;
  inboundFilteredGroupGate: number;
  turnsExecuted: number;
  turnsFailed: number;
  turnsSilent: number;
  outboundSent: number;
}

export interface GroupPolicyConfig {
  requireMentionOrReply: boolean;
  allowedRoomIds?: string[];
  ignoreSenderIds?: string[];
  maxConsecutiveAutoReplies?: number;
  cooldownMs?: number;
}

export interface AccountRuntimeStatus {
  id: string;
  label: string;
  presetId: string;
  running: boolean;
  syncState: SyncState;
  platformAccountId: string | null;
  displayName: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  startedAt: string | null;
  stats: CoordinatorStats | null;
  humanError?: HumanError | null;
}

export interface AccountItem {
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
  hasAccountKey: boolean;
  hasLlmApiKey: boolean;
  runtime: AccountRuntimeStatus;
}

export interface StatusResponse {
  ok: boolean;
  pid: number;
  version?: string;
  homeDir: string;
  uptimeSec: number;
  accounts: AccountItem[];
}

export interface AcpPresetItem {
  id: string;
  name: string;
  type: "acp";
  description?: string;
  command: string;
  args: string[];
  model?: string;
  cwd?: string;
  env?: Record<string, string>;
  passEnv?: string[];
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  allowInBandFallback?: boolean;
}

export interface DirectLlmPresetItem {
  id: string;
  name: string;
  type: "direct-llm";
  description?: string;
  baseUrl: string;
  model: string;
  hasApiKey?: boolean;
  apiKeyEnv?: string;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
}

export type PresetItem = AcpPresetItem | DirectLlmPresetItem;

export interface ConversationItem {
  conversationKey: string;
  conversationType: "dm" | "room";
  conversationRef: string;
  unreadCount: number;
  pendingCount: number;
  latestSeq: string;
  lastReadSeq: string;
  lastActivityAt: string | null;
  isBacklog: boolean;
  inFlight: boolean;
  acpSessionId: string | null;
  rawCount: number;
}

export interface MoodSnapshot {
  value: number;
  level: MoodLevel;
  toneTag: string | null;
  reason: string | null;
  updatedAt: string;
}

export interface MoodHistoryEntry {
  at: number;
  delta: number;
  value: number;
  reason: string | null;
  source: string;
}

export interface MoodResponse {
  mood: MoodSnapshot;
  history: MoodHistoryEntry[];
}

export interface MemoryFilesResponse {
  conversationKey: string;
  summaryMd: string;
  memoryMd: string;
  archiveMd: string;
  topics: Record<string, string>;
  rawCount: number;
}

export interface MemorySnippet {
  source: "summary" | "memory" | "topic" | "raw";
  text: string;
  score?: number;
}

export interface PersonaItem {
  id: string;
  name: string;
  content: string;
}

export interface PersonasResponse {
  current: string;
  personas: PersonaItem[];
}

export interface SamplePersonasResponse {
  samples: Record<"zh" | "en" | "ja" | "de", PersonaItem>;
}

export interface ProactiveConfig {
  enabled: boolean;
  quietHours: string;
  idleMinutes: number;
  allowGroupSilence: boolean;
  allowGroupProactive: boolean;
  maxPerHourPerConv: number;
  maxPerDayPerConv: number;
  accountMaxPerHour: number;
  maxUnansweredStreak: number;
  maxSilentStreak: number;
  utcOffsetHours: number;
}

export interface ProactiveConvState {
  dailyCount: number;
  unansweredStreak: number;
  silentStreak: number;
  lastActivityAt: number;
  lastProactiveAt: number;
  reminders: Array<{
    id: string;
    text: string;
    dueAt: string;
    firedAt?: string;
  }>;
}

export interface ProactiveResponse {
  proactive: {
    accountHourlyLog: number[];
    conversations: Record<string, ProactiveConvState>;
  };
  config: ProactiveConfig;
}

export interface CostSummary {
  date: string;
  calls: number;
  dailyCallCap: number;
  spentUsd: number;
  dailyBudgetUsd: number;
  promptTokens?: number;
  completionTokens?: number;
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

export interface DesktopAppMeta {
  version: string;
  autoLaunch: boolean;
  autoLaunchSupported: boolean;
  packaged: boolean;
}

export type UpdateCheckResult =
  | {
      status: "up-to-date";
      currentVersion: string;
      latestVersion: string;
      checkedAt: string;
    }
  | {
      status: "available";
      currentVersion: string;
      latestVersion: string;
      downloadUrl: string;
      releaseNotes?: string;
      checkedAt: string;
    }
  | {
      status: "error";
      currentVersion: string;
      message: string;
      checkedAt: string;
    };

export interface LogEntry {
  ts: string;
  level: "debug" | "info" | "warn" | "error";
  accountId?: string;
  scope: string;
  message: string;
}
