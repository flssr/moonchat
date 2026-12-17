import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import type {
  AcpPresetConfig,
  ConversationKey,
  LogEntry,
  RuntimeToolHandlers,
  RuntimeTurnResult,
  TurnContext,
} from "@jadekaninchen/core";
import { McpTurnBridge } from "./mcp-bridge.js";
import {
  attachStderrDrainer,
  killProcessTree,
  sanitizeChildEnv,
  type StderrBuffer,
} from "./process-tree.js";
import { resolveSpawnSpec } from "./spawn-command.js";

export const DEFAULT_ACP_HANDSHAKE_TIMEOUT_MS = 30_000;
export const DEFAULT_ACP_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_ACP_TOTAL_TIMEOUT_MS = 180_000;
const CANCEL_GRACE_MS = 2_000;

/** Tools permitted through `session/request_permission` (only our injected narrow MCP tools). */
const ALLOWED_MCP_TOOL_NAMES = new Set([
  "mondchat_unread",
  "mondchat_send",
  "mondchat_recall",
  "mondchat_remember",
]);

const ALLOWED_MCP_SERVER_NAME = "mondchat";

/**
 * ACP `ToolKind` values (`read|edit|delete|move|search|execute|think|fetch|switch_mode|other`)
 * do NOT include `'mcp'`. We strictly reject dangerous kinds and free-text `title` matching,
 * allowing ONLY exact structured tool names from our injected `mondchat` MCP toolset.
 */
const FORBIDDEN_PERMISSION_KINDS = new Set([
  "execute",
  "edit",
  "delete",
  "move",
  "switch_mode",
]);

/**
 * R2 + B3: Structured permission gate aligned with ACP `ToolKind`:
 * - Rejects dangerous kinds (`execute | edit | delete | move | switch_mode`) unconditionally.
 * - NEVER inspects free-text `title` (`params.title` or `toolCall.title`).
 * - Allows ONLY exact structured `toolName`/`name` matching our injected `mondchat_*` tools
 *   (and rejects foreign `serverName` if provided).
 * Residual risk (documented in docs/security.md): ACP does not cryptographically bind MCP server
 * identity into `session/request_permission`, so OS user/container isolation remains the real boundary.
 */
export function isAllowedMcpToolPermission(
  params: Record<string, unknown>,
): boolean {
  const toolCall = (params.toolCall ?? params.tool_call ?? {}) as Record<
    string,
    unknown
  >;
  const rawKind = toolCall.kind ?? params.kind;
  if (typeof rawKind === "string" && rawKind.trim()) {
    if (FORBIDDEN_PERMISSION_KINDS.has(rawKind.trim().toLowerCase())) {
      return false;
    }
  }

  const rawServer =
    toolCall.mcpServer ??
    toolCall.mcp_server ??
    toolCall.serverName ??
    toolCall.server_name ??
    params.mcpServer ??
    params.mcp_server ??
    params.serverName ??
    params.server_name;
  const serverName =
    typeof rawServer === "string" ? rawServer.trim().toLowerCase() : "";
  if (serverName && serverName !== ALLOWED_MCP_SERVER_NAME) {
    return false;
  }

  const rawTool =
    toolCall.toolName ??
    toolCall.tool_name ??
    toolCall.name ??
    params.toolName ??
    params.tool_name;
  if (typeof rawTool !== "string" || !rawTool.trim()) {
    return false;
  }
  const normalizedTool = rawTool.trim().toLowerCase();

  for (const allowed of ALLOWED_MCP_TOOL_NAMES) {
    if (
      normalizedTool === allowed ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      normalizedTool === `mcp__${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}/${allowed}` ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}:${allowed}`
    ) {
      return true;
    }
  }
  return false;
}

export function buildPermissionResponse(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = isAllowedMcpToolPermission(params);
  const options = Array.isArray(params.options)
    ? (params.options as Array<Record<string, unknown>>)
    : [];

  if (allowed) {
    const allowOpt = options.find(
      (opt) => opt.kind === "allow_once" || opt.kind === "allow_always",
    );
    if (allowOpt && typeof allowOpt.optionId === "string") {
      return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
    }
    return { outcome: { outcome: "selected", optionId: "allow_once" } };
  }

  // Default deny for ALL non-MCP capabilities.
  const rejectOpt = options.find(
    (opt) => opt.kind === "reject_once" || opt.kind === "reject_always",
  );
  if (rejectOpt && typeof rejectOpt.optionId === "string") {
    return { outcome: { outcome: "selected", optionId: rejectOpt.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

export function buildConversationAgentsMd(context: TurnContext): string {
  const lines: string[] = [
    "# Jadekaninchen Conversation Sandbox",
    "",
    `- Conversation: \`${context.conversationKey}\` (${context.conversationType})`,
    `- Account Display Name: ${context.selfDisplayName || context.accountId}`,
    "",
    "## Rules",
    "1. You are replying inside a single MondChat conversation. Use the injected MCP tools:",
    "   - `mondchat_unread`: read the incoming unread messages for this conversation.",
    "   - `mondchat_send`: send your reply to this conversation.",
    "2. If you decide not to reply (especially in group chat), simply do NOT call `mondchat_send`.",
    "3. Keep replies concise and natural for IM chat (MondChat enforces 500 UTF-16 code units per message).",
    "4. Host filesystem (`fs`) and `terminal` tools are disabled by policy. Do not attempt to access local files or other conversations.",
  ];

  if (context.persona?.content) {
    lines.push("", "## Persona", context.persona.content.trim());
  }
  if (context.mood && context.mood.level !== "normal") {
    lines.push(
      "",
      "## Mood Guidance",
      `<mood level="${context.mood.level}"${context.mood.toneTag ? ` tone="${context.mood.toneTag}"` : ""}${context.mood.reason ? ` reason="${context.mood.reason}"` : ""}>`,
      "Reflect this tone naturally without announcing your numeric mood score.",
      "</mood>",
    );
  }
  if (context.memorySummary) {
    lines.push(
      "",
      "## Memory Summary",
      '<memory data-only="true">',
      context.memorySummary.trim(),
      "</memory>",
    );
  }
  if (context.memoryFacts.length > 0) {
    lines.push(
      "",
      "## Key Facts",
      '<memory data-only="true">',
      ...context.memoryFacts.map((f) => `- ${f}`),
      "</memory>",
    );
  }

  return `${lines.join("\n")}\n`;
}

export function buildTurnPromptText(context: TurnContext): string {
  const formatted = context.messages
    .map((m) => {
      const replyPrefix = m.replyTo
        ? `[reply to ${m.replyTo.senderId}: "${m.replyTo.text.slice(0, 60)}"] `
        : "";
      return `- [${m.convSeq}] sender=${m.senderId} (msgId=${m.messageId}): ${replyPrefix}${m.text}`;
    })
    .join("\n");

  return [
    `New incoming MondChat message(s) in ${context.conversationKey}:`,
    formatted,
    "",
    "You may inspect details with `mondchat_unread` and reply via `mondchat_send`.",
    "If no reply is needed, finish without calling `mondchat_send`.",
  ].join("\n");
}

export function resolveMcpStdioBinPath(): string {
  return path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "mcp-stdio-bin.js",
  );
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

interface AcpModelConfigOption {
  id: string;
  options: string[];
  currentValue?: string;
}

export function extractAcpModelConfigOption(
  configOptions: unknown,
): AcpModelConfigOption | null {
  if (!Array.isArray(configOptions)) return null;
  const items = configOptions.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object",
  );
  const option = items.find(
    (item) => item.id === "model" || item.category === "model",
  );
  if (!option) return null;
  const id =
    typeof option.id === "string" && option.id.trim()
      ? option.id.trim()
      : "model";
  const rawOptions = Array.isArray(option.options) ? option.options : [];
  const options = rawOptions
    .map((entry) => {
      if (!entry || typeof entry !== "object") return "";
      const value = (entry as Record<string, unknown>).value;
      return typeof value === "string" ? value.trim() : "";
    })
    .filter(Boolean);
  return {
    id,
    options,
    currentValue:
      typeof option.currentValue === "string" ? option.currentValue : undefined,
  };
}

export interface AcpGuardrailAudit {
  initializeCapabilitiesSent: Record<string, unknown> | null;
  deniedCapabilityCalls: Array<{ method: string; id: unknown }>;
  permissionDecisions: Array<{ allowed: boolean; tool: string }>;
}

export class AcpSessionClient {
  private readonly preset: AcpPresetConfig;
  private readonly conversationKey: ConversationKey;
  private readonly workspaceDir: string;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;

  private child: ChildProcess | null = null;
  private stderrBuf: StderrBuffer | null = null;
  private bridge: McpTurnBridge | null = null;
  private sessionId: string | null = null;
  private nextRpcId = 1;
  private pending = new Map<number, PendingRpc>();
  private closed = false;
  private terminatingPromise: Promise<void> | null = null;
  private activeUpdateListener:
    | ((update: Record<string, unknown>) => void)
    | null = null;

  readonly audit: AcpGuardrailAudit = {
    initializeCapabilitiesSent: null,
    deniedCapabilityCalls: [],
    permissionDecisions: [],
  };

  constructor(options: {
    preset: AcpPresetConfig;
    conversationKey: ConversationKey;
    workspaceDir: string;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }) {
    this.preset = options.preset;
    this.conversationKey = options.conversationKey;
    this.workspaceDir = options.workspaceDir;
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
  ): Promise<void> {
    this.writeIsolatedAgentsMd(context);
    if (this.isAlive) return;

    await this.terminate();
    this.closed = false;

    const bridge = new McpTurnBridge(this.conversationKey);
    const bridgeUrl = await bridge.start();
    this.bridge = bridge;

    const spawnCwd = this.preset.cwd?.trim() || this.workspaceDir;

    const childEnv = sanitizeChildEnv(
      process.env,
      this.preset.env,
      this.preset.passEnv,
    );
    const spawnSpec = resolveSpawnSpec(this.preset.command, this.preset.args, {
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

    const spawnError = new Promise<never>((_resolve, reject) => {
      child.once("error", (err) => {
        reject(
          new Error(
            `ACP process spawn failed (${this.preset.command}): ${err.message}`,
          ),
        );
      });
    });

    child.once("exit", (code, signal) => {
      this.closed = true;
      const err = new Error(
        `ACP process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
      for (const [, p] of this.pending) {
        p.reject(err);
      }
      this.pending.clear();
    });

    if (child.stdout) {
      const rl = readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => this.handleStdoutLine(line));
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

      const mcpBinPath = resolveMcpStdioBinPath();
      const newSessionRes = (await Promise.race([
        this.request(
          "session/new",
          {
            cwd: spawnCwd,
            mcpServers: [
              {
                name: "mondchat",
                command: process.execPath,
                args: [mcpBinPath],
                env: [
                  { name: "JK_BRIDGE_URL", value: bridgeUrl },
                  { name: "JK_BRIDGE_TOKEN", value: bridge.token },
                  { name: "JK_CONV_KEY", value: this.conversationKey },
                  ...(process.env.ELECTRON_RUN_AS_NODE === "1" ||
                  Boolean(process.versions.electron)
                    ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }]
                    : []),
                  ...(enableMemoryTools
                    ? [{ name: "JK_ENABLE_MEMORY_TOOLS", value: "1" }]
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
      if (!sid) {
        throw new Error("ACP session/new response missing sessionId");
      }
      this.sessionId = sid;

      const requestedModel = this.preset.model?.trim();
      if (requestedModel) {
        await this.selectModel(
          sid,
          newSessionRes,
          requestedModel,
          handshakeTimeoutMs,
        );
      }
    } catch (err) {
      await this.terminate();
      throw err;
    }
  }

  private async selectModel(
    sessionId: string,
    newSessionRes: Record<string, unknown>,
    requestedModel: string,
    timeoutMs: number,
  ): Promise<void> {
    const modelOption = extractAcpModelConfigOption(
      newSessionRes?.configOptions,
    );
    if (
      modelOption &&
      modelOption.options.length > 0 &&
      !modelOption.options.includes(requestedModel)
    ) {
      const preview = modelOption.options.slice(0, 12).join(", ");
      const suffix =
        modelOption.options.length > 12
          ? `, ... (${modelOption.options.length} total)`
          : "";
      throw new Error(
        `ACP agent does not offer model "${requestedModel}" for preset "${this.preset.name}" (available: ${preview}${suffix})`,
      );
    }

    const configId = modelOption?.id || "model";
    let response: Record<string, unknown> | undefined;
    try {
      response = (await this.request(
        "session/set_config_option",
        { sessionId, configId, value: requestedModel },
        timeoutMs,
      )) as Record<string, unknown> | undefined;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("(-32601)") || /method not found/i.test(message)) {
        throw new Error(
          `ACP agent does not support selecting model "${requestedModel}" via session/set_config_option: ${message}`,
        );
      }
      throw new Error(
        `ACP agent rejected model "${requestedModel}" for preset "${this.preset.name}": ${message}`,
      );
    }

    const selectedOption = extractAcpModelConfigOption(response?.configOptions);
    if (
      selectedOption?.currentValue &&
      selectedOption.currentValue !== requestedModel
    ) {
      throw new Error(
        `ACP agent did not apply model "${requestedModel}" for preset "${this.preset.name}" (current model is "${selectedOption.currentValue}")`,
      );
    }
  }

  /**
   * Executes a single `session/prompt` turn with:
   * - 45s idle timeout (reset on each `session/update`)
   * - 180s total turn timeout
   * - `session/cancel` -> process tree kill on timeout
   * - STRICTLY NO automatic retry
   */
  async runPrompt(
    context: TurnContext,
    tools: RuntimeToolHandlers,
  ): Promise<RuntimeTurnResult> {
    const startedAt = Date.now();
    await this.ensureStarted(context, Boolean(tools.recall || tools.remember));
    if (!this.sessionId || !this.bridge) {
      throw new Error("ACP session failed to initialize");
    }

    const idleTimeoutMs =
      this.preset.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS;
    const totalTimeoutMs =
      this.preset.totalTimeoutMs ?? DEFAULT_ACP_TOTAL_TIMEOUT_MS;

    this.bridge.setActiveTurn(tools);

    const streamedTextChunks: string[] = [];
    let idleTimer: NodeJS.Timeout | null = null;
    let totalTimer: NodeJS.Timeout | null = null;
    let settled = false;
    const timeoutState: {
      error: Error | null;
      cancelKill: Promise<void> | null;
    } = {
      error: null,
      cancelKill: null,
    };

    const clearTimers = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      this.activeUpdateListener = null;
    };

    try {
      const promptPromise = this.request("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: buildTurnPromptText(context) }],
      });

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
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(
            () =>
              triggerTimeout(
                `ACP session/prompt idle timeout (${idleTimeoutMs}ms without session/update)`,
              ),
            idleTimeoutMs,
          );
          idleTimer.unref?.();
        };

        this.activeUpdateListener = (update) => {
          armIdleTimer();
          const text = extractUpdateText(update);
          if (text) streamedTextChunks.push(text);
        };

        armIdleTimer();
        totalTimer = setTimeout(
          () =>
            triggerTimeout(
              `ACP session/prompt total timeout (${totalTimeoutMs}ms)`,
            ),
          totalTimeoutMs,
        );
        totalTimer.unref?.();
      });

      await Promise.race([promptPromise, timeoutPromise]);
      settled = true;
      clearTimers();

      const stats = this.bridge.getActiveTurnStats();
      const combinedText = streamedTextChunks.join("").trim();
      const allowInBand = Boolean(
        this.preset.allowInBandFallback && context.conversationType === "dm",
      );
      const isSilenceSentinel = !combinedText || combinedText === "<silence/>";

      return {
        sentViaTool: stats.sentViaTool,
        sentCount: stats.sentCount,
        inBandText:
          !stats.sentViaTool && allowInBand && !isSilenceSentinel
            ? combinedText
            : null,
        silent: !stats.sentViaTool && (!allowInBand || isSilenceSentinel),
        durationMs: Date.now() - startedAt,
        runtimeSessionId: this.sessionId,
        stderrTail: this.stderrBuf?.lines().slice(-10) ?? [],
      };
    } catch (err) {
      settled = true;
      clearTimers();
      if (timeoutState.cancelKill) {
        await timeoutState.cancelKill.catch(() => {});
      }
      if (timeoutState.error) {
        throw timeoutState.error;
      }
      throw err;
    } finally {
      this.bridge?.setActiveTurn(null);
    }
  }

  private async cancelAndKillIfNeeded(): Promise<void> {
    if (this.sessionId && this.child && !this.closed) {
      try {
        this.sendNotification("session/cancel", { sessionId: this.sessionId });
      } catch {
        // ignore write error on broken pipe
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, CANCEL_GRACE_MS);
        t.unref?.();
        this.child?.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    await this.terminate();
  }

  async terminate(): Promise<void> {
    if (this.terminatingPromise) {
      return this.terminatingPromise;
    }
    this.terminatingPromise = this.doTerminate().finally(() => {
      this.terminatingPromise = null;
    });
    return this.terminatingPromise;
  }

  private async doTerminate(): Promise<void> {
    this.closed = true;
    const child = this.child;
    const pid = child?.pid;
    this.child = null;
    this.sessionId = null;

    if (pid) {
      await killProcessTree(pid);
    }
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 500);
        t.unref?.();
        child.once("exit", () => {
          clearTimeout(t);
          resolve();
        });
      });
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
    const agentsFile = path.join(this.workspaceDir, "AGENTS.md");
    fs.writeFileSync(agentsFile, buildConversationAgentsMd(context), "utf8");
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error("ACP stdin is not writable");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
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
        timer = setTimeout(() => {
          timer = null;
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`ACP ${method} handshake timeout (${timeoutMs}ms)`));
        }, timeoutMs);
        timer.unref?.();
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
      return;
    }

    // Response to our outgoing request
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

    // Notification: session/update
    if (msg.id === undefined) {
      if (method === "session/update") {
        this.activeUpdateListener?.(params);
      }
      return;
    }

    // Server-to-client JSON-RPC request: enforce HARD SECURITY GUARDRAILS!
    this.handleServerRequest(msg.id, method, params);
  }

  private handleServerRequest(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
  ): void {
    // Hard block all fs/* and terminal/* capability requests.
    if (method.startsWith("fs/") || method.startsWith("terminal/")) {
      this.audit.deniedCapabilityCalls.push({ method, id });
      this.onLog?.({
        level: "warn",
        scope: "acp-guardrail",
        message: `Blocked unauthorized ACP capability call: ${method}`,
      });
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message: `Capability "${method}" is disabled by Jadekaninchen security guardrail`,
        },
      });
      return;
    }

    // Permission gate: default deny, allow ONLY injected narrow MCP tools.
    if (method === "session/request_permission") {
      const allowed = isAllowedMcpToolPermission(params);
      const toolLabel = String(
        (params.toolCall as Record<string, unknown> | undefined)?.title ??
          params.toolName ??
          params.title ??
          "unknown",
      );
      this.audit.permissionDecisions.push({ allowed, tool: toolLabel });
      if (!allowed) {
        this.onLog?.({
          level: "warn",
          scope: "acp-guardrail",
          message: `Denied non-allowlisted ACP permission request: ${toolLabel}`,
        });
      }
      this.sendRaw({
        jsonrpc: "2.0",
        id,
        result: buildPermissionResponse(params),
      });
      return;
    }

    // Unknown server-to-client method -> reject cleanly.
    this.audit.deniedCapabilityCalls.push({ method, id });
    this.sendRaw({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Unsupported client method: ${method}`,
      },
    });
  }
}

function extractUpdateText(params: Record<string, unknown>): string {
  const update = (params.update ?? params) as Record<string, unknown>;
  const content = update.content as Record<string, unknown> | undefined;
  if (content && content.type === "text" && typeof content.text === "string") {
    return content.text;
  }
  if (typeof update.text === "string") {
    return update.text;
  }
  return "";
}
