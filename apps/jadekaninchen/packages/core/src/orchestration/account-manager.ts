import { NoopCompanionService } from "../companion/noop-companion.js";
import { readJsonSafe } from "../storage/atomic-fs.js";
import { ConfigStore } from "../storage/config-store.js";
import { getAccountPaths } from "../storage/paths.js";
import { MondChatTransport } from "../transport/mondchat-transport.js";
import type {
  AccountConfig,
  AccountPublicView,
  AgentPresetConfig,
  CallPort,
  CompanionPort,
  ConversationKey,
  ConversationRuntime,
  ConversationType,
  HarnessBrand,
  HarnessProfileConfig,
  LogEntry,
  SyncCursorMap,
  SyncState,
  TransportPort,
} from "../types.js";
import { ConversationCoordinator } from "./conversation-coordinator.js";
import type { AiToAiPolicyConfig } from "./ai-to-ai-guard.js";
import { buildPersonaSwitchPromptHint } from "./persona-switch-prompt.js";
import { OutboundRateLimiter } from "./rate-limiter.js";

export type RuntimeFactory = (params: {
  account: AccountConfig;
  preset: AgentPresetConfig;
  onLog: (entry: Omit<LogEntry, "ts">) => void;
}) => ConversationRuntime;

export type TransportFactory = (params: {
  account: AccountConfig;
  accountKey: string;
  cursorsFile: string;
  backlogThresholdMs: number;
}) => TransportPort;

export interface AccountConversationSummary {
  conversationKey: ConversationKey;
  conversationType: ConversationType;
  conversationRef: string;
  displayName?: string | null;
  unreadCount: number;
  pendingCount: number;
  latestSeq: string;
  lastReadSeq: string;
  lastActivityAt: string | null;
  isBacklog: boolean;
  inFlight: boolean;
  runtimeSessionId: string | null;
  acpSessionId: string | null;
}

export interface PersonaSwitchAnnouncementParams {
  previousPersonaId: string;
  previousPersonaName: string;
  newPersonaId: string;
  newPersonaName: string;
  /** Include room conversations; default false to avoid spamming groups. */
  includeRooms?: boolean;
}

export interface PersonaSwitchAnnouncementResult {
  attempted: number;
  sent: number;
  skippedBusy: number;
  failed: number;
}

export interface AccountRuntimeStatus {
  id: string;
  label: string;
  presetId: string;
  harnessBrand: HarnessBrand | null;
  activeModel: string | null;
  activeEffort: string | null;
  running: boolean;
  syncState: SyncState;
  platformAccountId: string | null;
  displayName: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  startedAt: string | null;
  stats: ReturnType<ConversationCoordinator["getStats"]> | null;
}

export interface RuntimeReloadResult {
  runtimeReloaded: boolean;
  resetSessions: number;
}

type ErrorSource = "transport" | "turn";

const DISPLAY_NAME_REFRESH_COOLDOWN_MS = 60_000;

interface ManagedAccount {
  account: AccountConfig;
  preset: HarnessProfileConfig;
  transport: TransportPort;
  runtime: ConversationRuntime;
  coordinator: ConversationCoordinator;
  syncState: SyncState;
  lastError: string | null;
  lastErrorAt: string | null;
  lastErrorSource: ErrorSource | null;
  displayNames: Map<string, string>;
  displayNamesRefreshedAt: number;
  displayNamesRefreshing: boolean;
  startedAt: string;
}

export class AccountManager {
  private readonly store: ConfigStore;
  private readonly runtimeFactory: RuntimeFactory;
  private readonly transportFactory: TransportFactory;
  private readonly companion: CompanionPort;
  private readonly calls?: CallPort;
  private readonly rateLimiter: OutboundRateLimiter;
  private readonly managed = new Map<string, ManagedAccount>();
  private readonly reloadChains = new Map<string, Promise<void>>();
  // Platform IDs of sibling AI accounts currently managed online by this daemon.
  private readonly ownPlatformAccountIds = new Set<string>();
  private readonly aiToAiPolicy?: Partial<AiToAiPolicyConfig>;
  private readonly logs: LogEntry[] = [];
  private readonly maxLogEntries: number;
  private readonly onLogSink?: (entry: LogEntry) => void;

  constructor(options: {
    store: ConfigStore;
    runtimeFactory: RuntimeFactory;
    transportFactory?: TransportFactory;
    companion?: CompanionPort;
    calls?: CallPort;
    rateLimiter?: OutboundRateLimiter;
    aiToAiPolicy?: Partial<AiToAiPolicyConfig>;
    maxLogEntries?: number;
    onLogSink?: (entry: LogEntry) => void;
  }) {
    this.store = options.store;
    this.runtimeFactory = options.runtimeFactory;
    this.transportFactory =
      options.transportFactory ??
      (({ account, accountKey, cursorsFile, backlogThresholdMs }) =>
        new MondChatTransport({
          apiBase: account.apiBase,
          accountKey,
          cursorsFile,
          backlogThresholdMs,
        }));
    this.companion =
      options.companion ?? new NoopCompanionService(options.store.homeDir);
    this.calls = options.calls;
    this.rateLimiter = options.rateLimiter ?? new OutboundRateLimiter();
    this.aiToAiPolicy = options.aiToAiPolicy;
    this.maxLogEntries = options.maxLogEntries ?? 500;
    this.onLogSink = options.onLogSink;
  }

  log(entry: Omit<LogEntry, "ts">): void {
    const full: LogEntry = { ts: new Date().toISOString(), ...entry };
    this.logs.push(full);
    if (this.logs.length > this.maxLogEntries) {
      this.logs.splice(0, this.logs.length - this.maxLogEntries);
    }
    this.onLogSink?.(full);
  }

  getLogs(options: { limit?: number; accountId?: string } = {}): LogEntry[] {
    const limit = Math.max(1, Math.min(500, options.limit ?? 100));
    const filtered = options.accountId
      ? this.logs.filter((l) => l.accountId === options.accountId)
      : this.logs;
    return filtered.slice(-limit);
  }

  async startAllEnabled(): Promise<void> {
    const accounts = this.store.listAccounts().filter((a) => a.enabled);
    for (const acc of accounts) {
      try {
        await this.startAccount(acc.id);
      } catch (err) {
        this.log({
          level: "error",
          accountId: acc.id,
          scope: "account-manager",
          message: `Failed to start account ${acc.label}: ${(err as Error).message}`,
        });
      }
    }
  }

  async startAccount(accountId: string): Promise<AccountRuntimeStatus> {
    if (this.managed.has(accountId)) {
      return this.getAccountStatus(accountId)!;
    }

    const account = this.store.getAccount(accountId);
    if (!account) {
      throw new Error(`Account not found: ${accountId}`);
    }
    const secrets = this.store.readSecrets(accountId);
    if (!secrets?.accountKey?.trim()) {
      throw new Error(
        `Account ${account.label} is missing account_key; configure credentials first`,
      );
    }
    const preset = this.store.getPreset(account.presetId);
    if (!preset) {
      throw new Error(`Agent preset not found: ${account.presetId}`);
    }

    const globalCfg = this.store.getGlobalConfig();
    const accPaths = getAccountPaths(this.store.homeDir, accountId);

    const transport = this.transportFactory({
      account,
      accountKey: secrets.accountKey,
      cursorsFile: accPaths.syncCursorsFile,
      backlogThresholdMs: globalCfg.backlogThresholdMs,
    });

    const runtime = this.runtimeFactory({
      account,
      preset,
      onLog: (entry) => this.log({ ...entry, accountId }),
    });

    const coordinator = new ConversationCoordinator({
      accountId,
      homeDir: this.store.homeDir,
      workspaceRoot: globalCfg.workspaceRoot,
      transport,
      runtime,
      companion: this.companion,
      calls: this.calls,
      rateLimiter: this.rateLimiter,
      groupPolicy: account.groupPolicy,
      ownAccountIds: this.ownPlatformAccountIds,
      managedAccounts: () =>
        [...this.managed.values()].map((m) => ({
          accountId: m.transport.accountId ?? "",
          displayName: m.transport.displayName ?? "",
        })),
      aiToAiPolicy: this.aiToAiPolicy,
      debounceMs: account.debounceMs ?? globalCfg.debounceMs,
      chunkPauseMs: account.chunkPauseMs ?? globalCfg.chunkPauseMs,
      onLog: (entry) => this.log(entry),
      onTurnError: (_convKey, err) => {
        const entry = this.managed.get(accountId);
        if (entry) {
          entry.lastError = err.message;
          entry.lastErrorAt = new Date().toISOString();
          entry.lastErrorSource = "turn";
        }
      },
      onTurnSuccess: () => {
        const entry = this.managed.get(accountId);
        if (
          entry &&
          (entry.lastErrorSource === "turn" ||
            (entry.syncState === "LIVE" &&
              entry.lastErrorSource === "transport"))
        ) {
          entry.lastError = null;
          entry.lastErrorAt = null;
          entry.lastErrorSource = null;
        }
      },
    });

    const record: ManagedAccount = {
      account,
      preset,
      transport,
      runtime,
      coordinator,
      syncState: "CONNECTING",
      lastError: null,
      lastErrorAt: null,
      lastErrorSource: null,
      displayNames: new Map(),
      displayNamesRefreshedAt: 0,
      displayNamesRefreshing: false,
      startedAt: new Date().toISOString(),
    };
    this.managed.set(accountId, record);

    this.log({
      level: "info",
      accountId,
      scope: "account-manager",
      message: `Starting account ${account.label} (preset=${preset.id})`,
    });

    let observedPlatformAccountId: string | null = null;
    try {
      await transport.start({
        onStateChange: (state, detail) => {
          record.syncState = state;
          if (state === "LIVE") {
            if (record.lastErrorSource === "transport") {
              record.lastError = null;
              record.lastErrorAt = null;
              record.lastErrorSource = null;
            }
            void this.refreshDisplayNames(accountId);
          }
          if (transport.accountId) {
            observedPlatformAccountId = transport.accountId;
            this.ownPlatformAccountIds.add(transport.accountId);
            coordinator.syncIdentity(
              transport.accountId,
              transport.displayName ?? account.label,
            );
          }
          this.log({
            level: "info",
            accountId,
            scope: "transport",
            message: `State transition -> ${state}${detail ? ` (${detail})` : ""}`,
          });
        },
        onMessage: (msg) => {
          void coordinator.handleInboundMessage(msg);
        },
        onRateLimited: (retryAfterMs) => {
          this.rateLimiter.freezeLowPriority(
            accountId,
            Math.max(retryAfterMs, 5 * 60 * 1000),
          );
          record.lastError = `HTTP 429 rate limited; backing off ${retryAfterMs}ms`;
          record.lastErrorAt = new Date().toISOString();
          record.lastErrorSource = "transport";
          this.log({
            level: "warn",
            accountId,
            scope: "transport",
            message: record.lastError,
          });
        },
        onError: (err) => {
          record.lastError = err.message;
          record.lastErrorAt = new Date().toISOString();
          record.lastErrorSource = "transport";
          this.log({
            level: "error",
            accountId,
            scope: "transport",
            message: err.message,
          });
        },
      });

      if (transport.accountId) {
        observedPlatformAccountId = transport.accountId;
        this.ownPlatformAccountIds.add(transport.accountId);
        coordinator.syncIdentity(
          transport.accountId,
          transport.displayName ?? account.label,
        );
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      record.syncState = "DISCONNECTED";
      record.lastError = error.message;
      record.lastErrorAt = new Date().toISOString();
      this.managed.delete(accountId);
      coordinator.stop();
      await runtime.shutdown().catch(() => {});
      observedPlatformAccountId =
        transport.accountId ?? observedPlatformAccountId;
      await transport.stop().catch(() => {});
      this.releaseOwnPlatformAccountId(observedPlatformAccountId);
      throw error;
    }

    return this.getAccountStatus(accountId)!;
  }

  private releaseOwnPlatformAccountId(platformAccountId: string | null): void {
    if (!platformAccountId) return;
    for (const other of this.managed.values()) {
      if (other.transport.accountId === platformAccountId) return;
    }
    this.ownPlatformAccountIds.delete(platformAccountId);
  }

  async stopAccount(accountId: string): Promise<void> {
    const entry = this.managed.get(accountId);
    if (!entry) return;
    const platformAccountId = entry.transport.accountId;
    this.managed.delete(accountId);
    entry.coordinator.stop();
    await entry.coordinator.shutdownRetiredRuntimes().catch(() => {});
    await entry.runtime.shutdown().catch(() => {});
    await entry.transport.stop().catch(() => {});
    this.releaseOwnPlatformAccountId(platformAccountId);
    this.log({
      level: "info",
      accountId,
      scope: "account-manager",
      message: `Account ${entry.account.label} stopped`,
    });
  }

  isAccountLive(accountId: string): boolean {
    return this.managed.get(accountId)?.syncState === "LIVE";
  }

  async listFriends(accountId: string) {
    return this.managed.get(accountId)?.transport.listFriends() ?? [];
  }

  /**
   * Hot-swaps a running account's ConversationRuntime without dropping its MondChat
   * transport connection. Serialized per account so concurrent reloads never interleave
   * and kill an active runtime; defers old runtime shutdown while turns are in-flight.
   */
  async reloadAccountRuntime(
    accountId: string,
    nextProfile?: HarnessProfileConfig,
  ): Promise<RuntimeReloadResult> {
    const prev = this.reloadChains.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.catch(() => {}).then(() => gate);
    this.reloadChains.set(accountId, tail);

    await prev.catch(() => {});
    try {
      return await this.performReloadAccountRuntime(accountId, nextProfile);
    } finally {
      release();
      if (this.reloadChains.get(accountId) === tail) {
        this.reloadChains.delete(accountId);
      }
    }
  }

  private async performReloadAccountRuntime(
    accountId: string,
    nextProfile?: HarnessProfileConfig,
  ): Promise<RuntimeReloadResult> {
    const entry = this.managed.get(accountId);
    if (!entry) {
      return { runtimeReloaded: false, resetSessions: 0 };
    }

    const account = this.store.getAccount(accountId);
    if (!account) {
      throw new Error(`Account not found: ${accountId}`);
    }
    const profile = nextProfile ?? this.store.getPreset(account.presetId);
    if (!profile) {
      throw new Error(`Harness profile not found: ${account.presetId}`);
    }

    const previousRuntime = entry.runtime;
    const previousPreset = entry.preset;
    const activeConvKeys = new Set<ConversationKey>();
    for (const conv of this.getConversations(accountId)) {
      if (conv.runtimeSessionId || conv.inFlight) {
        activeConvKeys.add(conv.conversationKey);
      }
    }

    let nextRuntime: ConversationRuntime;
    try {
      nextRuntime = this.runtimeFactory({
        account,
        preset: profile,
        onLog: (logEntry) => this.log({ ...logEntry, accountId }),
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.log({
        level: "error",
        accountId,
        scope: "account-manager",
        message: `Hot runtime swap failed for ${account.label} (${previousPreset.id} -> ${profile.id}); rolled back to ${previousPreset.id}: ${error.message}`,
      });
      throw error;
    }

    const logShutdownErr = (err: unknown) => {
      this.log({
        level: "warn",
        accountId,
        scope: "account-manager",
        message: `Previous runtime shutdown failed after hot swap (${previousPreset.id}): ${err instanceof Error ? err.message : String(err)}`,
      });
    };

    const swap = entry.coordinator.swapRuntime(nextRuntime, logShutdownErr);
    entry.runtime = nextRuntime;
    entry.preset = profile;
    entry.account = account;
    entry.lastError = null;
    entry.lastErrorAt = null;
    entry.lastErrorSource = null;

    if (swap.deferredShutdown) {
      this.log({
        level: "info",
        accountId,
        scope: "account-manager",
        message: `Deferred shutdown of previous runtime (${previousPreset.id}) until ${swap.inFlightOnPrevious} in-flight turn(s) finish`,
      });
    } else {
      await previousRuntime.shutdown().catch(logShutdownErr);
    }

    const resetSessions = Math.max(activeConvKeys.size, swap.clearedSessions);
    this.log({
      level: "info",
      accountId,
      scope: "account-manager",
      message: `Hot-reloaded runtime for ${account.label} (${previousPreset.id} [${previousPreset.brand}] -> ${profile.id} [${profile.brand}], resetSessions=${resetSessions})`,
    });
    return { runtimeReloaded: true, resetSessions };
  }

  async triggerProactiveTurn(
    accountId: string,
    params: Parameters<ConversationCoordinator["triggerProactiveTurn"]>[0],
  ): ReturnType<ConversationCoordinator["triggerProactiveTurn"]> {
    const entry = this.managed.get(accountId);
    if (!entry || entry.syncState !== "LIVE") {
      return { sentCount: 0, skippedBusy: true, called: false };
    }
    return entry.coordinator.triggerProactiveTurn(params);
  }

  /**
   * Tears down cached runtime sessions for tracked conversations so the next turn reloads
   * context (e.g. AGENTS.md) after a persona switch or active persona content edit.
   */
  async resetConversations(
    accountId: string,
    conversationKeys?: ConversationKey[],
  ): Promise<number> {
    const entry = this.managed.get(accountId);
    if (!entry) return 0;
    const targets =
      conversationKeys ??
      this.getConversations(accountId).map((conv) => conv.conversationKey);
    let resetCount = 0;
    for (const convKey of targets) {
      try {
        await entry.runtime.resetConversation(accountId, convKey);
        resetCount += 1;
      } catch (err) {
        this.log({
          level: "warn",
          accountId,
          scope: "account-manager",
          message: `Failed to reset runtime session for ${convKey}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    if (resetCount > 0) {
      this.log({
        level: "info",
        accountId,
        scope: "account-manager",
        message: `Reset ${resetCount} runtime session(s) after persona change`,
      });
    }
    return resetCount;
  }

  /**
   * Proactively greets known conversations after an active persona switch so the new persona
   * announces itself immediately. Runs outside the periodic ProactiveEngine gates (quiet hours /
   * idle thresholds) while still using the coordinator proactive turn + outbound rate limiter.
   */
  async announcePersonaSwitch(
    accountId: string,
    params: PersonaSwitchAnnouncementParams,
  ): Promise<PersonaSwitchAnnouncementResult> {
    const summary: PersonaSwitchAnnouncementResult = {
      attempted: 0,
      sent: 0,
      skippedBusy: 0,
      failed: 0,
    };
    const entry = this.managed.get(accountId);
    if (!entry || entry.syncState !== "LIVE") {
      return summary;
    }

    const includeRooms = Boolean(params.includeRooms);
    const seen = new Set<ConversationKey>();
    const targets: ConversationKey[] = [];
    for (const conv of this.getConversations(accountId)) {
      if (seen.has(conv.conversationKey)) continue;
      if (conv.conversationType === "room" && !includeRooms) continue;
      seen.add(conv.conversationKey);
      targets.push(conv.conversationKey);
    }
    summary.attempted = targets.length;
    if (targets.length === 0) {
      return summary;
    }

    const promptHint = buildPersonaSwitchPromptHint(params);
    this.log({
      level: "info",
      accountId,
      scope: "persona",
      message: `Persona switched (${params.previousPersonaId} -> ${params.newPersonaId}); greeting ${targets.length} conversation(s)`,
    });

    for (const convKey of targets) {
      try {
        const res = await entry.coordinator.triggerProactiveTurn({
          convKey,
          priority: "P1",
          promptHint,
        });
        if (res.skippedBusy) {
          summary.skippedBusy += 1;
        } else if (res.sentCount > 0) {
          summary.sent += 1;
        }
      } catch (err) {
        summary.failed += 1;
        this.log({
          level: "warn",
          accountId,
          scope: "persona",
          message: `Persona switch proactive turn failed (${convKey}): ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
    if (summary.failed > 0) {
      this.log({
        level: "warn",
        accountId,
        scope: "persona",
        message: `Persona switch greeting finished with ${summary.failed} failure(s)`,
      });
    }
    return summary;
  }

  async stopAll(): Promise<void> {
    const ids = [...this.managed.keys()];
    await Promise.all(ids.map((id) => this.stopAccount(id)));
  }

  getAccountStatus(accountId: string): AccountRuntimeStatus | null {
    const acc = this.store.getAccount(accountId);
    if (!acc) return null;
    const running = this.managed.get(accountId);
    const activePreset = running?.preset ?? this.store.getPreset(acc.presetId);
    return {
      id: acc.id,
      label: acc.label,
      presetId: acc.presetId,
      harnessBrand: activePreset?.brand ?? null,
      activeModel: activePreset?.model ?? null,
      activeEffort: activePreset?.effort ?? null,
      running: Boolean(running),
      syncState: running ? running.syncState : "DISCONNECTED",
      platformAccountId: running?.transport.accountId ?? null,
      displayName: running?.transport.displayName ?? null,
      lastError: running?.lastError ?? null,
      lastErrorAt: running?.lastErrorAt ?? null,
      startedAt: running?.startedAt ?? null,
      stats: running ? running.coordinator.getStats() : null,
    };
  }

  private async refreshDisplayNames(accountId: string): Promise<void> {
    const entry = this.managed.get(accountId);
    if (!entry || entry.displayNamesRefreshing) return;
    entry.displayNamesRefreshing = true;
    try {
      const [friendsRes, roomsRes] = await Promise.allSettled([
        entry.transport.listFriends(),
        entry.transport.listRooms(),
      ]);
      if (friendsRes.status === "fulfilled") {
        for (const friend of friendsRes.value) {
          const name = friend.displayName?.trim();
          if (friend.peerAccountId && name) {
            entry.displayNames.set(`dm:${friend.peerAccountId}`, name);
          }
        }
      }
      if (roomsRes.status === "fulfilled") {
        for (const room of roomsRes.value) {
          const name = room.name?.trim();
          if (room.roomId && name) {
            entry.displayNames.set(`room:${room.roomId}`, name);
          }
        }
      }
      entry.displayNamesRefreshedAt = Date.now();
    } finally {
      entry.displayNamesRefreshing = false;
    }
  }

  getConversationDisplayName(
    accountId: string,
    convKey: string,
  ): string | null {
    const entry = this.managed.get(accountId);
    if (!entry) return null;
    const cached = entry.displayNames.get(convKey) ?? null;
    if (
      !cached &&
      entry.syncState === "LIVE" &&
      Date.now() - entry.displayNamesRefreshedAt >
        DISPLAY_NAME_REFRESH_COOLDOWN_MS
    ) {
      void this.refreshDisplayNames(accountId);
    }
    return cached;
  }

  getConversations(accountId: string): AccountConversationSummary[] {
    const running = this.managed.get(accountId);
    const cursors: SyncCursorMap = running
      ? running.transport.getCursors()
      : readJsonSafe<SyncCursorMap>(
          getAccountPaths(this.store.homeDir, accountId).syncCursorsFile,
          {},
        );

    const byKey = new Map<string, AccountConversationSummary>();

    for (const [key, cursor] of Object.entries(cursors)) {
      const convKey = key as ConversationKey;
      const liveSid =
        running?.runtime.getSessionId?.(accountId, convKey) ?? null;
      byKey.set(convKey, {
        conversationKey: convKey,
        conversationType: cursor.conversationType,
        conversationRef: cursor.conversationRef,
        displayName: this.getConversationDisplayName(accountId, convKey),
        unreadCount: cursor.unreadCount ?? 0,
        pendingCount: 0,
        latestSeq: cursor.latestSeq ?? "0",
        lastReadSeq: cursor.lastReadSeq ?? "0",
        lastActivityAt: cursor.lastSnapshotAt ?? null,
        isBacklog: Boolean(cursor.historyExhaustedTargetSeq),
        inFlight: false,
        runtimeSessionId: liveSid,
        acpSessionId: liveSid,
      });
    }

    if (running) {
      for (const info of running.coordinator.getConversationStates()) {
        const existing = byKey.get(info.conversationKey);
        const [type, ...rest] = info.conversationKey.split(":");
        const convType: ConversationType = type === "room" ? "room" : "dm";
        const convRef = rest.join(":");
        const sessionId =
          info.runtimeSessionId ?? existing?.runtimeSessionId ?? null;
        byKey.set(info.conversationKey, {
          conversationKey: info.conversationKey,
          conversationType: existing?.conversationType ?? convType,
          conversationRef: existing?.conversationRef ?? convRef,
          displayName:
            existing?.displayName ??
            this.getConversationDisplayName(accountId, info.conversationKey),
          unreadCount: existing?.unreadCount ?? info.pendingCount,
          pendingCount: info.pendingCount,
          latestSeq: existing?.latestSeq ?? "0",
          lastReadSeq: existing?.lastReadSeq ?? "0",
          lastActivityAt:
            info.lastActivityAt ?? existing?.lastActivityAt ?? null,
          isBacklog: info.hasBacklog || Boolean(existing?.isBacklog),
          inFlight: info.inFlight,
          runtimeSessionId: sessionId,
          acpSessionId: sessionId,
        });
      }
    }

    return [...byKey.values()].sort((a, b) =>
      (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""),
    );
  }

  listStatuses(): Array<AccountPublicView & { runtime: AccountRuntimeStatus }> {
    return this.store.listAccountPublicViews().map((view) => ({
      ...view,
      runtime: this.getAccountStatus(view.id)!,
    }));
  }
}
