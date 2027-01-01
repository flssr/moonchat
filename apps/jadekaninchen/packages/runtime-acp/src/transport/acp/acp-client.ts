import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  scheduleUnrefTimeout,
  type ConversationKey,
  type HarnessProfileConfig,
  type LogEntry,
  type RuntimeToolHandlers,
  type RuntimeTurnResult,
  type TurnContext,
} from "@jadekaninchen/core";
import {
  buildCallSection,
  buildConversationAgentsMd,
  buildTurnPromptText,
  memoryContextFingerprint,
  UNSENT_REPLY_REMINDER,
} from "../../conversation-prompt.js";
import { McpTurnBridge } from "../../mcp-bridge.js";
import {
  attachStderrDrainer,
  killProcessTree,
  sanitizeChildEnv,
  type StderrBuffer,
  withNodeRuntimeOnPath,
} from "../../process-tree.js";
import { resolveSpawnSpec } from "../../spawn-command.js";
import { endsWithin, stripSilenceMarker, TurnLimits } from "../../turn-end.js";
import {
  applyAcpModelAndEffortSelection,
  type AcpSelectionDialect,
} from "./acp-model-option.js";
import {
  handleAcpServerRequest,
  resolveMcpStdioBinPath,
  type AcpGuardrailAudit,
} from "./acp-permissions.js";

export const DEFAULT_ACP_HANDSHAKE_TIMEOUT_MS = 30_000;
export const DEFAULT_ACP_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_ACP_TOTAL_TIMEOUT_MS = 180_000;
const CANCEL_GRACE_MS = 2_000;

export interface AcpDialectHooks extends AcpSelectionDialect {
  /** Extra environment variables injected into the ACP subprocess (e.g. OPENCODE_CLIENT=acp). */
  extraEnv?: Record<string, string>;
  /** Environment variable keys scrubbed before spawning (e.g. DSH_PERMISSION_MODE). */
  scrubEnvKeys?: readonly string[];
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export class AcpSessionClient {
  private readonly preset: HarnessProfileConfig;
  private readonly conversationKey: ConversationKey;
  private readonly workspaceDir: string;
  private readonly dialect?: AcpDialectHooks;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;

  private child: ChildProcess | null = null;
  private stderrBuf: StderrBuffer | null = null;
  private bridge: McpTurnBridge | null = null;
  private sessionId: string | null = null;
  private knownAboutCalls = "";
  private nextRpcId = 1;
  private pending = new Map<number, PendingRpc>();
  private closed = false;
  private terminatingPromise: Promise<void> | null = null;
  private lastMemoryFingerprint: string | null = null;
  private activeUpdateListener:
    | ((update: Record<string, unknown>) => void)
    | null = null;

  readonly audit: AcpGuardrailAudit = {
    initializeCapabilitiesSent: null,
    deniedCapabilityCalls: [],
    permissionDecisions: [],
  };

  constructor(options: {
    preset: HarnessProfileConfig;
    conversationKey: ConversationKey;
    workspaceDir: string;
    dialect?: AcpDialectHooks;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }) {
    this.preset = options.preset;
    this.conversationKey = options.conversationKey;
    this.workspaceDir = options.workspaceDir;
    this.dialect = options.dialect;
    this.onLog = options.onLog;
  }

  get isAlive(): boolean {
    return Boolean(
      this.child &&
        !this.closed &&
        this.child.exitCode === null &&
        this.sessionId,
    );
  }

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * Prepares isolated per-conversation workspace containing ONLY `AGENTS.md`,
   * starts narrow MCP bridge, spawns ACP subprocess, runs `initialize` (disabling fs/terminal)
   * and `session/new` (mounting narrow MCP server).
   */
  async ensureStarted(
    context: TurnContext,
    enableMemoryTools = false,
  ): Promise<boolean> {
    this.writeIsolatedAgentsMd(context);
    // Agents read AGENTS.md and list their tools only once per session.
    const aboutCalls = buildCallSection(context, { withLast: false }).join();
    if (this.isAlive && aboutCalls === this.knownAboutCalls) return false;
    this.knownAboutCalls = aboutCalls;

    await this.terminate();
    this.closed = false;

    const bridge = new McpTurnBridge(this.conversationKey);
    const bridgeUrl = await bridge.start();
    this.bridge = bridge;

    const spawnCwd = this.preset.cwd?.trim() || this.workspaceDir;
    const command = resolveEffectiveCommand(this.preset);
    const args = resolveEffectiveArgs(this.preset);
    const extraEnv: Record<string, string> = {
      ...(this.dialect?.extraEnv ?? {}),
      ...(this.preset.env ?? {}),
    };
    const childEnv = withNodeRuntimeOnPath(
      sanitizeChildEnv(process.env, extraEnv, this.preset.passEnv),
    );
    if (this.dialect?.scrubEnvKeys?.length) {
      const scrubSet = new Set(
        this.dialect.scrubEnvKeys.map((k) => k.toUpperCase()),
      );
      for (const key of Object.keys(childEnv)) {
        if (scrubSet.has(key.toUpperCase())) delete childEnv[key];
      }
    }

    const spawnSpec = resolveSpawnSpec(command, args, {
      cwd: spawnCwd,
      env: childEnv,
    });
    const child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: spawnCwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    });
    this.child = child;
    this.stderrBuf = attachStderrDrainer(child, 100);

    child.stdin?.on("error", (err) => {
      if (this.child !== child) return;
      this.closed = true;
      const error = new Error(`ACP stdin error: ${err.message}`);
      for (const [, p] of this.pending) p.reject(error);
      this.pending.clear();
      this.onLog?.({
        level: "warn",
        scope: "acp",
        message: error.message,
      });
    });

    const spawnError = new Promise<never>((_resolve, reject) => {
      child.once("error", (err) => {
        reject(
          new Error(`ACP process spawn failed (${command}): ${err.message}`),
        );
      });
    });

    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      this.closed = true;
      const err = new Error(
        `ACP process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    });

    if (child.stdout) {
      const rl = readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => {
        if (this.child !== child) return;
        this.handleStdoutLine(line);
      });
    }

    const initCapabilities = {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    };
    this.audit.initializeCapabilitiesSent = initCapabilities;
    const handshakeTimeoutMs =
      this.preset.handshakeTimeoutMs ?? DEFAULT_ACP_HANDSHAKE_TIMEOUT_MS;

    try {
      await Promise.race([
        this.request(
          "initialize",
          {
            protocolVersion: 1,
            clientCapabilities: initCapabilities,
            clientInfo: { name: "jadekaninchen", version: "0.1.0" },
          },
          handshakeTimeoutMs,
        ),
        spawnError,
      ]);

      const newSessionRes = (await Promise.race([
        this.request(
          "session/new",
          {
            cwd: spawnCwd,
            mcpServers: [
              {
                name: "mondchat",
                command: process.execPath,
                args: [resolveMcpStdioBinPath()],
                env: [
                  { name: "JK_BRIDGE_URL", value: bridgeUrl },
                  { name: "JK_BRIDGE_TOKEN", value: bridge.token },
                  { name: "JK_CONV_KEY", value: this.conversationKey },
                  ...(enableMemoryTools
                    ? [{ name: "JK_ENABLE_MEMORY_TOOLS", value: "1" }]
                    : []),
                  ...(context.calls?.mayRing
                    ? [{ name: "JK_ENABLE_CALL_TOOL", value: "1" }]
                    : []),
                ],
              },
            ],
          },
          handshakeTimeoutMs,
        ),
        spawnError,
      ])) as Record<string, unknown>;

      const sid = String(
        newSessionRes?.sessionId ?? newSessionRes?.session_id ?? "",
      );
      if (!sid) throw new Error("ACP session/new response missing sessionId");
      this.sessionId = sid;

      await applyAcpModelAndEffortSelection({
        sessionId: sid,
        presetName: this.preset.name,
        newSessionRes,
        requestedModel: this.preset.model,
        requestedEffort: this.preset.effort,
        timeoutMs: handshakeTimeoutMs,
        dialect: this.dialect,
        request: (method, rpcParams, ms) => this.request(method, rpcParams, ms),
        onWarn: (message) =>
          this.onLog?.({ level: "warn", scope: "acp", message }),
      });
      return true;
    } catch (err) {
      await this.terminate();
      throw err;
    }
  }

  /**
   * Executes a single `session/prompt` turn with idle & total timeouts,
   * process-tree kill on timeout, and strictly NO automatic retry.
   */
  async runPrompt(
    context: TurnContext,
    tools: RuntimeToolHandlers,
  ): Promise<RuntimeTurnResult> {
    const startedAt = Date.now();
    const isNewSession = await this.ensureStarted(
      context,
      Boolean(tools.recall || tools.remember || tools.summarize),
    );
    if (!this.sessionId || !this.bridge) {
      throw new Error("ACP session failed to initialize");
    }
    const fingerprint = memoryContextFingerprint(context);
    const includeMemoryRefresh =
      !isNewSession &&
      this.lastMemoryFingerprint !== null &&
      this.lastMemoryFingerprint !== fingerprint;

    const idleTimeoutMs =
      this.preset.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS;
    const totalTimeoutMs =
      this.preset.totalTimeoutMs ?? DEFAULT_ACP_TOTAL_TIMEOUT_MS;
    const sessionId = this.sessionId;
    const bridge = this.bridge;
    const limits = new TurnLimits();
    bridge.setActiveTurn(tools, limits);
    const allowInBand = Boolean(
      this.preset.allowInBandFallback && context.conversationType === "dm",
    );

    const streamedTextChunks: string[] = [];
    let cancelIdleTimer: (() => void) | null = null;
    let cancelTotalTimer: (() => void) | null = null;
    let settled = false;
    const timeoutState: {
      error: Error | null;
      cancelKill: Promise<void> | null;
    } = { error: null, cancelKill: null };

    const clearTimers = () => {
      cancelIdleTimer?.();
      cancelIdleTimer = null;
      cancelTotalTimer?.();
      cancelTotalTimer = null;
      this.activeUpdateListener = null;
      bridge.setActivityObserver(null);
    };

    const prompt = (text: string) =>
      this.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      }) as Promise<{ stopReason?: string } | undefined>;
    const hasUnsentReply = () =>
      !bridge.getActiveTurnStats().sendAttempted &&
      Boolean(stripSilenceMarker(streamedTextChunks.join("")));
    const promptWithReminder = async () => {
      const response = await prompt(
        buildTurnPromptText(context, {
          includeRecentHistory: isNewSession,
          includeMemoryRefresh,
        }),
      );
      // The session saw the current memory block once the prompt round-tripped.
      this.lastMemoryFingerprint = fingerprint;
      if (
        settled ||
        allowInBand ||
        response?.stopReason !== "end_turn" ||
        !hasUnsentReply()
      ) {
        return;
      }
      this.logUnsentReply("reminding the agent once");
      await prompt(UNSENT_REPLY_REMINDER);
      if (!settled && !bridge.getActiveTurnStats().sendAttempted) {
        this.logUnsentReply("still unsent after the reminder");
      }
    };

    try {
      const promptPromise = promptWithReminder();
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        const triggerTimeout = (reason: string) => {
          if (settled) return;
          settled = true;
          timeoutState.error = new Error(reason);
          clearTimers();
          timeoutState.cancelKill = this.cancelAndKillIfNeeded();
          void timeoutState.cancelKill.finally(() => {
            reject(timeoutState.error!);
          });
        };

        const armIdleTimer = () => {
          cancelIdleTimer?.();
          cancelIdleTimer = null;
          if (settled || bridge.inFlightTools > 0) return;
          cancelIdleTimer = scheduleUnrefTimeout(idleTimeoutMs, () =>
            triggerTimeout(
              `ACP session/prompt idle timeout (${idleTimeoutMs}ms without session/update)`,
            ),
          );
        };

        this.activeUpdateListener = (update) => {
          armIdleTimer();
          const text = extractUpdateText(update);
          if (text) streamedTextChunks.push(text);
        };

        bridge.setActivityObserver((inFlight) => {
          if (settled) return;
          if (inFlight > 0) {
            cancelIdleTimer?.();
            cancelIdleTimer = null;
            return;
          }
          armIdleTimer();
        });

        armIdleTimer();
        cancelTotalTimer = scheduleUnrefTimeout(totalTimeoutMs, () =>
          triggerTimeout(
            `ACP session/prompt total timeout (${totalTimeoutMs}ms)`,
          ),
        );
      });

      const limit = await Promise.race([
        promptPromise.then(() => null),
        limits.reached,
        timeoutPromise,
      ]);
      settled = true;
      clearTimers();
      if (limit) await this.endAtLimit(limit, sessionId, promptPromise);

      const stats = bridge.getActiveTurnStats();
      const combinedText = stripSilenceMarker(streamedTextChunks.join(""));
      const isSilenceSentinel = !combinedText;

      return {
        sentViaTool: stats.sentViaTool,
        sentCount: stats.sentCount,
        inBandText:
          !stats.sentViaTool && allowInBand && !isSilenceSentinel
            ? combinedText
            : null,
        silent: !stats.sentViaTool && (!allowInBand || isSilenceSentinel),
        durationMs: Date.now() - startedAt,
        runtimeSessionId: sessionId,
        stderrTail: this.stderrBuf?.lines().slice(-10) ?? [],
      };
    } catch (err) {
      settled = true;
      clearTimers();
      if (timeoutState.cancelKill) {
        await timeoutState.cancelKill.catch(() => {
          // Teardown error is secondary to the primary timeout error.
        });
      }
      if (timeoutState.error) throw timeoutState.error;
      throw err;
    } finally {
      this.bridge?.setActiveTurn(null);
    }
  }

  private async endAtLimit(
    limit: string,
    sessionId: string,
    prompt: Promise<void>,
  ): Promise<void> {
    this.onLog?.({
      level: "warn",
      scope: "acp",
      message: `Turn ended at the limit of ${limit} (${this.conversationKey})`,
    });
    this.sendNotification("session/cancel", { sessionId });
    if (!(await endsWithin(prompt, CANCEL_GRACE_MS))) await this.terminate();
  }

  private logUnsentReply(outcome: string): void {
    this.onLog?.({
      level: "warn",
      scope: "acp",
      message: `Agent wrote text without calling mondchat_send (${this.conversationKey}); ${outcome}`,
    });
  }

  private async cancelAndKillIfNeeded(): Promise<void> {
    if (this.sessionId && this.child && !this.closed) {
      try {
        this.sendNotification("session/cancel", { sessionId: this.sessionId });
      } catch {
        // Ignore write errors on broken pipe during teardown.
      }
      await waitChildExitOrTimeout(this.child, CANCEL_GRACE_MS);
    }
    await this.terminate();
  }

  async terminate(): Promise<void> {
    if (this.terminatingPromise) return this.terminatingPromise;
    this.terminatingPromise = this.doTerminate().finally(() => {
      this.terminatingPromise = null;
    });
    return this.terminatingPromise;
  }

  private async doTerminate(): Promise<void> {
    this.closed = true;
    this.lastMemoryFingerprint = null;
    const child = this.child;
    const pid = child?.pid;
    this.child = null;
    this.sessionId = null;

    if (pid) await killProcessTree(pid);
    if (child && child.exitCode === null) {
      await waitChildExitOrTimeout(child, 500);
    }

    for (const [, p] of this.pending) {
      p.reject(new Error("ACP session terminated"));
    }
    this.pending.clear();

    if (this.bridge) {
      await this.bridge.stop();
      this.bridge = null;
    }
  }

  private writeIsolatedAgentsMd(context: TurnContext): void {
    fs.mkdirSync(this.workspaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(this.workspaceDir, "AGENTS.md"),
      buildConversationAgentsMd(context),
      "utf8",
    );
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error("ACP stdin is not writable");
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  private sendNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    try {
      this.sendRaw({ jsonrpc: "2.0", method, params });
    } catch (err) {
      this.onLog?.({
        level: "warn",
        scope: "acp",
        message: `ACP notification ${method} failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      let cancelTimer: (() => void) | null = null;
      const cleanup = () => {
        cancelTimer?.();
        cancelTimer = null;
      };
      this.pending.set(id, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      if (timeoutMs !== undefined && timeoutMs > 0) {
        cancelTimer = scheduleUnrefTimeout(timeoutMs, () => {
          cancelTimer = null;
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`ACP ${method} handshake timeout (${timeoutMs}ms)`));
        });
      }
      try {
        this.sendRaw({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        cleanup();
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // Ignore non-JSON CLI banners emitted on stdout.
      return;
    }

    if (msg.id !== undefined && msg.method === undefined) {
      const id = Number(msg.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (msg.error) {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(
          new Error(
            `ACP JSON-RPC error (${errObj.code ?? "unknown"}): ${String(errObj.message ?? "")}`,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    const method = String(msg.method ?? "");
    const params = (msg.params ?? {}) as Record<string, unknown>;

    if (msg.id === undefined) {
      if (method === "session/update") this.activeUpdateListener?.(params);
      return;
    }

    handleAcpServerRequest({
      id: msg.id,
      method,
      reqParams: params,
      audit: this.audit,
      sendRaw: (payload) => {
        try {
          this.sendRaw(payload);
        } catch (err) {
          this.onLog?.({
            level: "warn",
            scope: "acp",
            message: `Failed to answer ACP server request: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },
      onLog: this.onLog,
    });
  }
}

function waitChildExitOrTimeout(
  child: ChildProcess,
  ms: number,
): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const cancel = scheduleUnrefTimeout(ms, resolve);
    child.once("exit", () => {
      cancel();
      resolve();
    });
  });
}

function extractUpdateText(params: Record<string, unknown>): string {
  const update = (params.update ?? params) as Record<string, unknown>;
  // Only formal agent replies count; thoughts, user echoes and tool updates never reach the chat.
  if (update.sessionUpdate !== "agent_message_chunk") return "";
  const content = update.content as Record<string, unknown> | undefined;
  if (content && content.type === "text" && typeof content.text === "string") {
    return content.text;
  }
  if (typeof update.text === "string") return update.text;
  return "";
}
