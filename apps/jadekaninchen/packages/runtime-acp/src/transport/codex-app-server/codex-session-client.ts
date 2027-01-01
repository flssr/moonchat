import fs from "node:fs";
import path from "node:path";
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
import { sanitizeChildEnv } from "../../process-tree.js";
import { endsWithin, stripSilenceMarker, TurnLimits } from "../../turn-end.js";
import {
  ALLOWED_MCP_SERVER_NAME,
  ALLOWED_MCP_TOOL_NAMES,
  resolveMcpStdioBinPath,
} from "../acp/acp-permissions.js";
import { CodexAppServerRpcClient } from "./codex-rpc-client.js";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;
const INTERRUPT_GRACE_MS = 2_000;

export interface CodexGuardrailAudit {
  threadStartParams: Record<string, unknown> | null;
  deniedApprovals: Array<{ method: string; id: unknown; reason: string }>;
  allowedApprovals: Array<{ method: string; id: unknown; tool: string }>;
}

interface ActiveTurnWatch {
  turnId: string | null;
  onActivity: () => void;
  onTextDelta: (delta: string) => void;
  onCompleted: (status: string, errorMessage?: string) => void;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Evaluates a Codex app-server MCP approval request.
 * Only permits explicit tool calls targeting our injected narrow `mondchat` MCP server.
 */
export function isAllowedCodexMcpApproval(
  method: string,
  params: Record<string, unknown>,
): { allowed: boolean; toolLabel: string } {
  const isElicitation = method === "mcpServer/elicitation/request";
  const isMcpApproval =
    isElicitation ||
    method === "item/mcpToolCall/requestApproval" ||
    method === "mcpToolCall/requestApproval";
  if (!isMcpApproval) {
    return { allowed: false, toolLabel: method };
  }

  const meta =
    params._meta && typeof params._meta === "object"
      ? (params._meta as Record<string, unknown>)
      : {};
  if (isElicitation) {
    const kind = readString(meta.codex_approval_kind);
    if (kind !== "mcp_tool_call") {
      return {
        allowed: false,
        toolLabel: kind ? `${method}:${kind}` : `${method}:missing-kind`,
      };
    }
  }

  const rawServer =
    readString(params.serverName) ||
    readString(params.server) ||
    readString(params.mcpServer) ||
    readString(meta.serverName) ||
    readString(meta.server);
  const rawTool =
    readString(params.toolName) ||
    readString(params.tool) ||
    readString(params.name) ||
    readString(meta.toolName) ||
    readString(meta.tool);

  const serverLower = rawServer.toLowerCase();
  const toolLower = rawTool.toLowerCase();

  if (serverLower && serverLower !== ALLOWED_MCP_SERVER_NAME) {
    return { allowed: false, toolLabel: `${rawServer}:${rawTool || method}` };
  }

  if (!toolLower) {
    return {
      allowed: false,
      toolLabel: rawServer
        ? `${rawServer}:missing-tool`
        : `${method}:missing-tool`,
    };
  }

  for (const allowed of ALLOWED_MCP_TOOL_NAMES) {
    if (
      toolLower === allowed ||
      toolLower === `${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      toolLower === `mcp__${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      toolLower === `${ALLOWED_MCP_SERVER_NAME}/${allowed}` ||
      toolLower === `${ALLOWED_MCP_SERVER_NAME}:${allowed}`
    ) {
      return { allowed: true, toolLabel: rawTool };
    }
  }
  return { allowed: false, toolLabel: rawTool };
}

/**
 * Per-conversation native `codex app-server` session client.
 * Enforces isolated AGENTS.md workspace, narrow `mondchat` MCP injection,
 * read-only sandbox + explicit denial of all local shell/file/patch approvals,
 * idle/total timeouts via centralized timers, and strictly NO retry on failure.
 */
export class CodexAppServerSessionClient {
  private readonly profile: HarnessProfileConfig;
  private readonly conversationKey: ConversationKey;
  private readonly workspaceDir: string;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;

  private rpc: CodexAppServerRpcClient | null = null;
  private bridge: McpTurnBridge | null = null;
  private threadId: string | null = null;
  private knownAboutCalls = "";
  private activeWatch: ActiveTurnWatch | null = null;
  private lastNotificationError: string | null = null;
  private lastMemoryFingerprint: string | null = null;

  readonly audit: CodexGuardrailAudit = {
    threadStartParams: null,
    deniedApprovals: [],
    allowedApprovals: [],
  };

  constructor(options: {
    profile: HarnessProfileConfig;
    conversationKey: ConversationKey;
    workspaceDir: string;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }) {
    this.profile = options.profile;
    this.conversationKey = options.conversationKey;
    this.workspaceDir = options.workspaceDir;
    this.onLog = options.onLog;
  }

  get isAlive(): boolean {
    return Boolean(this.rpc?.isAlive && this.threadId);
  }

  get currentSessionId(): string | null {
    return this.threadId;
  }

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

    const bridge = new McpTurnBridge(this.conversationKey);
    const bridgeUrl = await bridge.start();
    this.bridge = bridge;

    const spawnCwd = this.profile.cwd?.trim() || this.workspaceDir;
    const command = resolveEffectiveCommand(this.profile);
    const rawArgs = resolveEffectiveArgs(this.profile);
    const args = rawArgs.length > 0 ? rawArgs : ["app-server"];

    const codexHome = readString(this.profile.brandOptions?.codexHome);
    const extraEnv: Record<string, string> = {
      ...(codexHome ? { CODEX_HOME: codexHome } : {}),
      ...(this.profile.env ?? {}),
    };
    const childEnv = sanitizeChildEnv(
      process.env,
      extraEnv,
      this.profile.passEnv,
    );

    const handshakeTimeoutMs =
      this.profile.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

    const rpc = new CodexAppServerRpcClient({
      command,
      args,
      cwd: spawnCwd,
      env: childEnv,
      handshakeTimeoutMs,
      onNotification: (method, params) =>
        this.handleNotification(method, params),
      onServerRequest: (id, method, params) =>
        this.handleServerRequest(id, method, params),
    });
    this.rpc = rpc;

    try {
      await rpc.start();

      const mcpBinPath = resolveMcpStdioBinPath();
      const mcpEnv: Record<string, string> = {
        JK_BRIDGE_URL: bridgeUrl,
        JK_BRIDGE_TOKEN: bridge.token,
        JK_CONV_KEY: this.conversationKey,
        ...(enableMemoryTools ? { JK_ENABLE_MEMORY_TOOLS: "1" } : {}),
        ...(context.calls?.mayRing ? { JK_ENABLE_CALL_TOOL: "1" } : {}),
      };

      const threadStartParams: Record<string, unknown> = {
        cwd: spawnCwd,
        threadSource: "user",
        ephemeral: true,
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: "read-only",
        ...(this.profile.model?.trim()
          ? { model: this.profile.model.trim() }
          : {}),
        config: {
          "mcp_servers.mondchat.command": process.execPath,
          "mcp_servers.mondchat.args": [mcpBinPath],
          "mcp_servers.mondchat.env": mcpEnv,
        },
      };
      this.audit.threadStartParams = threadStartParams;

      const opened = (await rpc.request(
        "thread/start",
        threadStartParams,
        handshakeTimeoutMs,
      )) as Record<string, unknown> | undefined;

      const threadObj =
        opened?.thread && typeof opened.thread === "object"
          ? (opened.thread as Record<string, unknown>)
          : undefined;
      const tid =
        readString(threadObj?.id) ||
        readString(opened?.threadId) ||
        readString(opened?.id);
      if (!tid) {
        throw new Error(
          "Codex app-server thread/start response missing thread id",
        );
      }
      this.threadId = tid;
      return true;
    } catch (err) {
      await this.terminate();
      throw err;
    }
  }

  async runTurn(
    context: TurnContext,
    tools: RuntimeToolHandlers,
  ): Promise<RuntimeTurnResult> {
    const startedAt = Date.now();
    const isNewSession = await this.ensureStarted(
      context,
      Boolean(tools.recall || tools.remember || tools.summarize),
    );
    if (!this.rpc || !this.threadId || !this.bridge) {
      throw new Error("Codex app-server session failed to initialize");
    }
    const fingerprint = memoryContextFingerprint(context);
    const includeMemoryRefresh =
      !isNewSession &&
      this.lastMemoryFingerprint !== null &&
      this.lastMemoryFingerprint !== fingerprint;

    const idleTimeoutMs = this.profile.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const totalTimeoutMs =
      this.profile.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
    const bridge = this.bridge;
    const limits = new TurnLimits();
    bridge.setActiveTurn(tools, limits);
    const allowInBand = Boolean(
      this.profile.allowInBandFallback && context.conversationType === "dm",
    );

    const streamedTextChunks: string[] = [];
    let cancelIdleTimer: (() => void) | null = null;
    let cancelTotalTimer: (() => void) | null = null;
    let settled = false;
    let activeTurnId: string | null = null;
    const timeoutState: {
      error: Error | null;
      cleanup: Promise<void> | null;
    } = { error: null, cleanup: null };

    const clearTimers = () => {
      cancelIdleTimer?.();
      cancelIdleTimer = null;
      cancelTotalTimer?.();
      cancelTotalTimer = null;
      this.activeWatch = null;
      bridge.setActivityObserver(null);
    };

    const runSinglePrompt = async (promptText: string): Promise<string> => {
      this.lastNotificationError = null;
      const completionPromise = new Promise<string>((resolve, reject) => {
        this.activeWatch = {
          turnId: null,
          onActivity: () => {
            armIdleTimer();
          },
          onTextDelta: (delta) => {
            streamedTextChunks.push(delta);
          },
          onCompleted: (status, errMsg) => {
            if (status === "failed") {
              reject(
                new Error(
                  `Codex turn failed: ${errMsg || this.lastNotificationError || "unknown error"}`,
                ),
              );
              return;
            }
            resolve(status);
          },
        };
      });

      const model = this.profile.model?.trim();
      const effort = this.profile.effort?.trim();
      const turnParams: Record<string, unknown> = {
        threadId: this.threadId,
        input: [{ type: "text", text: promptText }],
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly" },
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(model || effort
          ? {
              collaborationMode: {
                mode: "default",
                settings: {
                  ...(model ? { model } : {}),
                  reasoning_effort: effort ?? null,
                  developer_instructions: null,
                },
              },
            }
          : {}),
      };

      const startReply = (await this.rpc!.request(
        "turn/start",
        turnParams,
        this.profile.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      )) as Record<string, unknown> | undefined;
      const turnObj =
        startReply?.turn && typeof startReply.turn === "object"
          ? (startReply.turn as Record<string, unknown>)
          : undefined;
      activeTurnId =
        readString(turnObj?.id) || readString(startReply?.turnId) || null;
      if (this.activeWatch) {
        this.activeWatch.turnId = activeTurnId;
      }
      return completionPromise;
    };

    const armIdleTimer = () => {
      cancelIdleTimer?.();
      cancelIdleTimer = null;
      if (settled || bridge.inFlightTools > 0) return;
      cancelIdleTimer = scheduleUnrefTimeout(idleTimeoutMs, () =>
        triggerTimeout(
          `Codex turn idle timeout (${idleTimeoutMs}ms without updates)`,
        ),
      );
    };

    let rejectTimeout: (err: Error) => void = () => {};
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      rejectTimeout = reject;
    });

    const triggerTimeout = (reason: string) => {
      if (settled) return;
      settled = true;
      timeoutState.error = new Error(reason);
      clearTimers();
      timeoutState.cleanup = this.interruptAndTerminate(activeTurnId);
      void timeoutState.cleanup.finally(() => {
        rejectTimeout(timeoutState.error!);
      });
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
      triggerTimeout(`Codex turn total timeout (${totalTimeoutMs}ms)`),
    );

    const promptWithReminder = async () => {
      const status = await runSinglePrompt(
        buildTurnPromptText(context, {
          includeRecentHistory: isNewSession,
          includeMemoryRefresh,
        }),
      );
      // The session saw the current memory block once the turn prompt was accepted.
      this.lastMemoryFingerprint = fingerprint;
      const hasUnsentReply =
        !bridge.getActiveTurnStats().sendAttempted &&
        Boolean(stripSilenceMarker(streamedTextChunks.join("")));
      if (settled || allowInBand || status !== "completed" || !hasUnsentReply) {
        return;
      }
      this.onLog?.({
        level: "warn",
        scope: "codex",
        message: `Codex wrote text without calling mondchat_send (${this.conversationKey}); reminding once`,
      });
      await runSinglePrompt(UNSENT_REPLY_REMINDER);
    };

    try {
      const promptPromise = promptWithReminder();
      const limit = await Promise.race([
        promptPromise.then(() => null),
        limits.reached,
        timeoutPromise,
      ]);
      settled = true;
      clearTimers();

      if (limit) {
        this.onLog?.({
          level: "warn",
          scope: "codex",
          message: `Codex turn ended at limit (${limit}) for ${this.conversationKey}`,
        });
        await this.interruptTurn(activeTurnId);
        if (!(await endsWithin(promptPromise, INTERRUPT_GRACE_MS))) {
          await this.terminate();
        }
      }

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
        runtimeSessionId: this.threadId ?? undefined,
        stderrTail: this.rpc?.stderrTail.slice(-10) ?? [],
      };
    } catch (err) {
      settled = true;
      clearTimers();
      if (timeoutState.cleanup) {
        await timeoutState.cleanup.catch(() => {
          // Teardown error is secondary to the primary timeout failure.
        });
      }
      if (timeoutState.error) {
        throw timeoutState.error;
      }
      throw err;
    } finally {
      this.bridge?.setActiveTurn(null);
    }
  }

  private async interruptTurn(turnId: string | null): Promise<void> {
    if (!this.rpc?.isAlive || !this.threadId || !turnId) return;
    try {
      await this.rpc.request(
        "turn/interrupt",
        { threadId: this.threadId, turnId },
        INTERRUPT_GRACE_MS,
      );
    } catch {
      // Interrupt is best-effort before forceful process-tree termination.
    }
  }

  private async interruptAndTerminate(turnId: string | null): Promise<void> {
    await this.interruptTurn(turnId);
    await this.terminate();
  }

  async terminate(): Promise<void> {
    this.activeWatch = null;
    this.threadId = null;
    this.lastMemoryFingerprint = null;
    const rpc = this.rpc;
    this.rpc = null;
    if (rpc) {
      await rpc.terminate();
    }
    const bridge = this.bridge;
    this.bridge = null;
    if (bridge) {
      await bridge.stop();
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

  private handleNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    const watch = this.activeWatch;
    if (!watch) return;
    watch.onActivity();

    if (method === "error") {
      const errMsg =
        readString(params.message) ||
        readString(
          (params.error as Record<string, unknown> | undefined)?.message,
        );
      if (errMsg) this.lastNotificationError = errMsg;
      return;
    }

    if (method === "item/agentMessage/delta") {
      const delta = typeof params.delta === "string" ? params.delta : "";
      if (delta) watch.onTextDelta(delta);
      return;
    }

    if (method === "turn/completed") {
      const turn =
        params.turn && typeof params.turn === "object"
          ? (params.turn as Record<string, unknown>)
          : {};
      const status = readString(turn.status) || "completed";
      const errObj =
        turn.error && typeof turn.error === "object"
          ? (turn.error as Record<string, unknown>)
          : undefined;
      const errMsg = readString(errObj?.message) || readString(params.message);
      watch.onCompleted(status, errMsg || undefined);
    }
  }

  private handleServerRequest(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (!this.rpc) return;

    // Explicitly deny all local command execution, file modification, and patch approvals.
    if (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "execCommandApproval" ||
      method === "applyPatchApproval"
    ) {
      this.audit.deniedApprovals.push({
        method,
        id,
        reason:
          "Local command/file execution is forbidden by Jadekaninchen guardrail",
      });
      this.onLog?.({
        level: "warn",
        scope: "codex-guardrail",
        message: `Denied Codex local execution approval request: ${method}`,
      });
      this.rpc.respond(id, { decision: "decline" });
      return;
    }

    if (
      method === "mcpServer/elicitation/request" ||
      method === "item/mcpToolCall/requestApproval" ||
      method === "mcpToolCall/requestApproval"
    ) {
      const verdict = isAllowedCodexMcpApproval(method, params);
      if (verdict.allowed) {
        this.audit.allowedApprovals.push({
          method,
          id,
          tool: verdict.toolLabel,
        });
        if (method === "mcpServer/elicitation/request") {
          this.rpc.respond(id, {
            action: "accept",
            content: null,
            _meta: null,
          });
        } else {
          this.rpc.respond(id, { decision: "accept" });
        }
        return;
      }

      this.audit.deniedApprovals.push({
        method,
        id,
        reason: `Non-allowlisted MCP approval denied: ${verdict.toolLabel}`,
      });
      this.onLog?.({
        level: "warn",
        scope: "codex-guardrail",
        message: `Denied non-allowlisted Codex MCP approval: ${verdict.toolLabel}`,
      });
      if (method === "mcpServer/elicitation/request") {
        this.rpc.respond(id, {
          action: "cancel",
          content: null,
          _meta: { codex_approval_cancellation_reason: "user" },
        });
      } else {
        this.rpc.respond(id, { decision: "decline" });
      }
      return;
    }

    this.audit.deniedApprovals.push({
      method,
      id,
      reason: "Unsupported server-to-client method",
    });
    this.rpc.respondError(id, -32601, `Unsupported client method: ${method}`);
  }
}
