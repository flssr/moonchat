import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CompanionService } from "@jadekaninchen/companion";
import {
  AccountManager,
  ConfigStore,
  getGlobalPaths,
  NoopCompanionService,
  writeJsonAtomic,
  type AccountConfig,
  type AgentPresetConfig,
  type AiToAiPolicyConfig,
  type BackgroundLlmPort,
  type CompanionPort,
  type ConversationRuntime,
  type HarnessProfileConfig,
  type LogEntry,
  type RuntimeFactory,
  type TransportFactory,
} from "@jadekaninchen/core";
import {
  BackgroundLlmCoordinator,
  createAccountBackgroundLlm,
  defaultHarnessRegistry,
  type HarnessRegistry,
} from "@jadekaninchen/runtime-acp";
import { ControlHttpServer } from "./control-server.js";
import { claimHomeDir, readPidFile } from "./pid-guard.js";

export interface DaemonOptions {
  homeDir?: string;
  host?: string;
  port?: number;
  controlToken?: string;
  omitTokenFromPidFile?: boolean;
  version?: string;
  autoStartAccounts?: boolean;
  writePidFile?: boolean;
  /** Enable Phase 1 companion capabilities (default true; false degrades to pure runtime bridge). */
  companionEnabled?: boolean;
  /** Proactive engine tick interval in ms (default 60s; 0 disables background timer). */
  proactiveTickMs?: number;
  harnessRegistry?: HarnessRegistry;
  transportFactory?: TransportFactory;
  runtimeFactory?: RuntimeFactory;
  /** Test override; production defaults to the ACP/Codex background coordinator. */
  backgroundLlmProvider?: (accountId: string) => BackgroundLlmPort | null;
  aiToAiPolicy?: Partial<AiToAiPolicyConfig>;
  onLog?: (entry: LogEntry) => void;
}

/**
 * (b) Process-level fault guards for the headless daemon:
 * - Captures unhandledRejection & uncaughtException so transient async errors (e.g. disk/EISDIR)
 *   are logged without crashing Node 22.
 * Returns a disposer to detach listeners cleanly on shutdown or in tests.
 */
export function installProcessErrorGuards(
  onError: (
    kind: "unhandledRejection" | "uncaughtException",
    error: Error,
  ) => void,
  target: Pick<NodeJS.Process, "on" | "off"> = process,
): () => void {
  const onUnhandledRejection = (reason: unknown) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    onError("unhandledRejection", err);
  };
  const onUncaughtException = (err: Error) => {
    const error = err instanceof Error ? err : new Error(String(err));
    onError("uncaughtException", error);
  };
  target.on("unhandledRejection", onUnhandledRejection);
  target.on("uncaughtException", onUncaughtException);
  return () => {
    target.off("unhandledRejection", onUnhandledRejection);
    target.off("uncaughtException", onUncaughtException);
  };
}

export function createRuntimeFromPreset(params: {
  account?: AccountConfig;
  preset: AgentPresetConfig;
  onLog: (entry: Omit<LogEntry, "ts">) => void;
  registry?: HarnessRegistry;
}): ConversationRuntime {
  const registry = params.registry ?? defaultHarnessRegistry;
  return registry.createRuntime({
    account: params.account,
    profile: params.preset,
    onLog: params.onLog,
  });
}

export function readDaemonPackageVersion(): string {
  try {
    const pkgPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../package.json",
    );
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      version?: string;
    };
    return typeof pkg.version === "string" && pkg.version.trim()
      ? pkg.version.trim()
      : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export class JadekaninchenDaemon {
  readonly version: string;
  readonly store: ConfigStore;
  readonly harnessRegistry: HarnessRegistry;
  readonly companion: CompanionService | null;
  readonly accountManager: AccountManager;
  readonly controlServer: ControlHttpServer;
  readonly backgroundLlmCoordinator: BackgroundLlmCoordinator;
  private readonly writePidFile: boolean;
  private readonly omitTokenFromPidFile: boolean;
  private readonly autoStartAccounts: boolean;
  private readonly proactiveTickMs: number;
  private proactiveTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(options: DaemonOptions = {}) {
    this.version = options.version?.trim() || readDaemonPackageVersion();
    this.store = new ConfigStore(options.homeDir);
    this.harnessRegistry = options.harnessRegistry ?? defaultHarnessRegistry;
    const cfg = this.store.getGlobalConfig();
    const globalPaths = getGlobalPaths(this.store.homeDir);
    this.writePidFile = options.writePidFile ?? true;
    this.omitTokenFromPidFile = options.omitTokenFromPidFile ?? false;
    this.autoStartAccounts = options.autoStartAccounts ?? true;
    this.proactiveTickMs = options.proactiveTickMs ?? 60_000;

    this.backgroundLlmCoordinator = new BackgroundLlmCoordinator({
      registry: this.harnessRegistry,
    });
    let accountManagerRef: AccountManager | null = null;
    const backgroundLlmProvider =
      options.backgroundLlmProvider ??
      ((accountId: string) => {
        const account = this.store.getAccount(accountId);
        if (!account || !account.enabled) return null;
        if (!this.store.getPreset(account.presetId)) return null;
        return createAccountBackgroundLlm(
          accountId,
          (id) => this.resolveBackgroundLlmProfile(id),
          {
            coordinator: this.backgroundLlmCoordinator,
            onLog: (entry) => accountManagerRef?.log({ ...entry, accountId }),
          },
        );
      });

    const companionEnabled = options.companionEnabled ?? true;
    const companionService = companionEnabled
      ? new CompanionService({
          homeDir: this.store.homeDir,
          backgroundLlmProvider,
          personaIdProvider: (accountId) =>
            this.store.getAccount(accountId)?.persona || "default",
          selfDisplayNameProvider: (accountId) =>
            accountManagerRef?.getAccountStatus(accountId)?.displayName ??
            undefined,
          onLog: (entry) => accountManagerRef?.log(entry),
        })
      : null;
    this.companion = companionService;

    const companionPort: CompanionPort =
      companionService ?? new NoopCompanionService(this.store.homeDir);

    const accountManager = new AccountManager({
      store: this.store,
      companion: companionPort,
      aiToAiPolicy: options.aiToAiPolicy,
      transportFactory: options.transportFactory,
      runtimeFactory:
        options.runtimeFactory ??
        (({ account, preset, onLog }) =>
          createRuntimeFromPreset({
            account,
            preset,
            onLog,
            registry: this.harnessRegistry,
          })),
      onLogSink: (entry) => {
        try {
          fs.appendFileSync(
            globalPaths.logFile,
            `[${entry.ts}] [${entry.level.toUpperCase()}] [${entry.scope}${entry.accountId ? `:${entry.accountId}` : ""}] ${entry.message}\n`,
            "utf8",
          );
        } catch {
          // ignore disk log errors
        }
        options.onLog?.(entry);
      },
    });
    accountManagerRef = accountManager;
    this.accountManager = accountManager;

    this.controlServer = new ControlHttpServer({
      host: options.host ?? cfg.controlHost,
      port: options.port ?? cfg.controlPort,
      controlToken: options.controlToken,
      version: this.version,
      store: this.store,
      accountManager: this.accountManager,
      harnessRegistry: this.harnessRegistry,
      companion: companionService,
      onShutdownRequested: async () => {
        await this.stop();
        process.exit(0);
      },
    });
  }

  async runProactiveTick(): Promise<number> {
    if (!this.companion || this.stopped) return 0;
    let triggeredCount = 0;
    for (const acc of this.store.listAccounts()) {
      // N5: Periodic 30-day raw JSONL retention maintenance (throttled every 6h).
      this.companion.runPeriodicMaintenance(acc.id);
      if (!this.accountManager.isAccountLive(acc.id)) continue;
      const triggers = this.companion.proactive.evaluateAccount(acc.id, true);
      for (const t of triggers) {
        try {
          const res = await this.accountManager.triggerProactiveTurn(acc.id, {
            convKey: t.conversationKey,
            priority: t.priority,
            promptHint: t.promptHint,
          });
          if (res.skippedBusy || res.skippedSuppressed) continue;
          // S2: Record EVERY completed attempt (both sent and silent!) so reminders mark fired
          // and silent evaluations back off instead of re-running every 60s forever.
          this.companion.proactive.recordProactiveAttempt(
            acc.id,
            t.conversationKey,
            {
              sent: res.sentCount > 0,
              reminderId: t.reminderId,
            },
          );
          if (res.sentCount > 0) {
            triggeredCount += 1;
          }
        } catch (err) {
          this.companion.proactive.recordProactiveFailure(
            acc.id,
            t.conversationKey,
          );
          this.accountManager.log({
            level: "warn",
            accountId: acc.id,
            scope: "proactive",
            message: `Proactive trigger failed (${t.conversationKey}): ${(err as Error).message}`,
          });
        }
      }
    }
    return triggeredCount;
  }

  async start(): Promise<{
    host: string;
    port: number;
    url: string;
    token: string;
  }> {
    this.stopped = false;
    const replacedPid = this.writePidFile
      ? await claimHomeDir({
          pidFile: getGlobalPaths(this.store.homeDir).pidFile,
          managedByDesktop: this.omitTokenFromPidFile,
        })
      : null;
    const addr = await this.controlServer.start();
    if (this.writePidFile) {
      const pidFile = getGlobalPaths(this.store.homeDir).pidFile;
      const pidPayload: Record<string, unknown> = {
        pid: process.pid,
        host: addr.host,
        port: addr.port,
        version: this.version,
        scriptMarker: "jadekaninchen",
        startedAt: new Date().toISOString(),
      };
      if (!this.omitTokenFromPidFile) {
        pidPayload.token = addr.token;
      }
      writeJsonAtomic(pidFile, pidPayload, 0o600);
    }

    if (replacedPid !== null) {
      this.accountManager.log({
        level: "warn",
        scope: "daemon",
        message: `Stopped a leftover background service (PID ${replacedPid}) that was still using this data directory`,
      });
    }

    this.accountManager.log({
      level: "info",
      scope: "daemon",
      message: this.omitTokenFromPidFile
        ? `Jadekaninchen background service started (v${this.version})`
        : `Jadekaninchen daemon started; control panel: ${addr.url}`,
    });

    if (this.autoStartAccounts) {
      await this.accountManager.startAllEnabled();
    }

    if (this.companion && this.proactiveTickMs > 0) {
      this.proactiveTimer = setInterval(() => {
        void this.runProactiveTick().catch((err) => {
          this.accountManager.log({
            level: "error",
            scope: "proactive",
            message: `Proactive engine background poll failed: ${(err as Error).message}`,
          });
        });
      }, this.proactiveTickMs);
      this.proactiveTimer.unref?.();
    }

    return addr;
  }

  private resolveBackgroundLlmProfile(
    accountId: string,
  ): HarnessProfileConfig | null {
    const account = this.store.getAccount(accountId);
    if (!account || !account.enabled) return null;
    return this.store.getPreset(account.presetId) ?? null;
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.proactiveTimer) {
      clearInterval(this.proactiveTimer);
      this.proactiveTimer = null;
    }
    // Abort in-flight background completions first so child trees are gone before exit.
    await this.backgroundLlmCoordinator.shutdown();
    await this.accountManager.stopAll();
    this.companion?.shutdown();
    await this.controlServer.stop();
    if (this.writePidFile) {
      const pidFile = getGlobalPaths(this.store.homeDir).pidFile;
      try {
        // A newer daemon may have taken over this home dir; leave its pid file alone.
        if (readPidFile(pidFile)?.pid === process.pid) fs.unlinkSync(pidFile);
      } catch {
        // ignore
      }
    }
  }
}
