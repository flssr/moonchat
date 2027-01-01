import fs from "node:fs";
import path from "node:path";
import {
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
import { endsWithin, stripSilenceMarker, TurnLimits } from "../../turn-end.js";
import {
  ALLOWED_MCP_SERVER_NAME,
  ALLOWED_MCP_TOOL_NAMES,
  resolveMcpStdioBinPath,
} from "../acp/acp-permissions.js";
import { ClaudeErrorTracker } from "./claude-errors.js";
import { buildClaudeEnv, ClaudeProcess } from "./claude-process.js";

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 180_000;
const INTERRUPT_GRACE_MS = 2_000;

const ALLOWED_TOOLS = [...ALLOWED_MCP_TOOL_NAMES].map(
  (tool) => `mcp__${ALLOWED_MCP_SERVER_NAME}__${tool}`,
);

interface ActivePrompt {
  resolve: () => void;
  reject: (error: Error) => void;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The CLI expands `${NAME}`, so the bridge token never shows up in the process list. */
function buildMcpConfig(env: Record<string, string>): string {
  return JSON.stringify({
    mcpServers: {
      [ALLOWED_MCP_SERVER_NAME]: {
        command: process.execPath,
        args: [resolveMcpStdioBinPath()],
        env: Object.fromEntries(
          Object.keys(env).map((name) => [name, `\${${name}}`]),
        ),
      },
    },
  });
}

/**
 * Per-conversation `claude -p` session. The CLI gets no built-in tools and only the
 * narrow `mondchat` MCP server; a failed or timed-out turn is never retried.
 */
export class ClaudeSessionClient {
  private process: ClaudeProcess | null = null;
  private bridge: McpTurnBridge | null = null;
  private sessionId: string | null = null;
  private knownAboutCalls = "";
  private activePrompt: ActivePrompt | null = null;
  private onActivity: (() => void) | null = null;
  private textChunks: string[] = [];
  private readonly errors = new ClaudeErrorTracker();
  private lastMemoryFingerprint: string | null = null;

  constructor(
    private readonly options: {
      profile: HarnessProfileConfig;
      conversationKey: ConversationKey;
      workspaceDir: string;
      onLog?: (entry: Omit<LogEntry, "ts">) => void;
    },
  ) {}

  get currentSessionId(): string | null {
    return this.sessionId;
  }

  async runTurn(
    context: TurnContext,
    tools: RuntimeToolHandlers,
  ): Promise<RuntimeTurnResult> {
    const { profile, conversationKey } = this.options;
    const startedAt = Date.now();
    const isNewSession = await this.ensureStarted(
      context,
      Boolean(tools.recall || tools.remember || tools.summarize),
    );
    const fingerprint = memoryContextFingerprint(context);
    const includeMemoryRefresh =
      !isNewSession && this.lastMemoryFingerprint !== fingerprint;
    const bridge = this.bridge!;
    const limits = new TurnLimits();
    bridge.setActiveTurn(tools, limits);
    this.textChunks = [];
    this.errors.last = "";
    const allowInBand = Boolean(
      profile.allowInBandFallback && context.conversationType === "dm",
    );
    const writtenText = () => stripSilenceMarker(this.textChunks.join(""));
    let settled = false;

    const promptWithReminder = async () => {
      await this.prompt(
        buildTurnPromptText(context, {
          includeRecentHistory: isNewSession,
          includeMemoryRefresh,
        }),
      );
      this.lastMemoryFingerprint = fingerprint;
      if (
        settled ||
        allowInBand ||
        bridge.getActiveTurnStats().sendAttempted ||
        !writtenText()
      ) {
        return;
      }
      this.warn(
        `Claude wrote text without calling mondchat_send (${conversationKey}); reminding once`,
      );
      await this.prompt(UNSENT_REPLY_REMINDER);
    };

    const idleMs = profile.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    const totalMs = profile.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS;
    let cancelIdleTimer = () => {};
    let cancelTotalTimer = () => {};
    const timedOut = new Promise<never>((_resolve, reject) => {
      const fail = (reason: string) =>
        reject(
          new Error(
            this.errors.last
              ? `${reason}; last API error: ${this.errors.last}`
              : reason,
          ),
        );
      this.onActivity = () => {
        cancelIdleTimer();
        // A long summary tool call produces no output, so it must not count as idle.
        if (bridge.inFlightTools > 0) return;
        cancelIdleTimer = scheduleUnrefTimeout(idleMs, () =>
          fail(`Claude turn idle timeout (${idleMs}ms without updates)`),
        );
      };
      bridge.setActivityObserver(this.onActivity);
      this.onActivity();
      cancelTotalTimer = scheduleUnrefTimeout(totalMs, () =>
        fail(`Claude turn total timeout (${totalMs}ms)`),
      );
    });

    try {
      const prompt = promptWithReminder();
      const limit = await Promise.race([
        prompt.then(() => null),
        limits.reached,
        timedOut,
      ]);
      settled = true;
      if (limit) {
        this.warn(
          `Claude turn ended at the limit of ${limit} (${conversationKey})`,
        );
        this.interrupt();
        // The next turn must not receive the result that belongs to this one.
        if (!(await endsWithin(prompt, INTERRUPT_GRACE_MS))) {
          await this.terminate();
        }
      }

      const stats = bridge.getActiveTurnStats();
      const text = writtenText();
      return {
        sentViaTool: stats.sentViaTool,
        sentCount: stats.sentCount,
        inBandText: !stats.sentViaTool && allowInBand && text ? text : null,
        silent: !stats.sentViaTool && (!allowInBand || !text),
        durationMs: Date.now() - startedAt,
        runtimeSessionId: this.sessionId ?? undefined,
        stderrTail: this.process?.stderrTail.slice(-10) ?? [],
      };
    } catch (err) {
      settled = true;
      await this.terminate();
      throw err;
    } finally {
      this.onActivity = null;
      bridge.setActivityObserver(null);
      cancelIdleTimer();
      cancelTotalTimer();
      bridge.setActiveTurn(null);
    }
  }

  async terminate(): Promise<void> {
    const process = this.process;
    const bridge = this.bridge;
    this.process = null;
    this.bridge = null;
    this.sessionId = null;
    this.lastMemoryFingerprint = null;
    await process?.terminate();
    await bridge?.stop();
  }

  private async ensureStarted(
    context: TurnContext,
    enableMemoryTools: boolean,
  ): Promise<boolean> {
    const { profile, conversationKey, workspaceDir } = this.options;
    const agentsMdPath = path.join(workspaceDir, "AGENTS.md");
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(agentsMdPath, buildConversationAgentsMd(context), "utf8");
    // The CLI reads the prompt file and lists its tools only once per session.
    const aboutCalls = buildCallSection(context, { withLast: false }).join();
    if (this.process?.isAlive && aboutCalls === this.knownAboutCalls) {
      return false;
    }
    this.knownAboutCalls = aboutCalls;

    await this.terminate();
    const bridge = new McpTurnBridge(conversationKey);
    this.bridge = bridge;
    const mcpEnv: Record<string, string> = {
      JK_BRIDGE_URL: await bridge.start(),
      JK_BRIDGE_TOKEN: bridge.token,
      JK_CONV_KEY: conversationKey,
      ...(enableMemoryTools ? { JK_ENABLE_MEMORY_TOOLS: "1" } : {}),
      ...(context.calls?.mayRing ? { JK_ENABLE_CALL_TOOL: "1" } : {}),
    };
    const claude = new ClaudeProcess({
      profile,
      cwd: profile.cwd?.trim() || workspaceDir,
      env: buildClaudeEnv(profile, process.env, mcpEnv),
      extraArgs: [
        "--system-prompt-file",
        agentsMdPath,
        "--mcp-config",
        buildMcpConfig(mcpEnv),
        "--allowedTools",
        ALLOWED_TOOLS.join(","),
      ],
      onMessage: (message) => this.handleMessage(message),
      onExit: (error) => this.settlePrompt(error),
    });
    this.process = claude;
    try {
      await claude.start(
        profile.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      );
      return true;
    } catch (err) {
      await this.terminate();
      throw err;
    }
  }

  private prompt(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.activePrompt = { resolve, reject };
      this.process!.send({
        type: "user",
        message: { role: "user", content: [{ type: "text", text }] },
        parent_tool_use_id: null,
      });
    });
  }

  private settlePrompt(error?: Error): void {
    const prompt = this.activePrompt;
    this.activePrompt = null;
    if (error) prompt?.reject(error);
    else prompt?.resolve();
  }

  private interrupt(): void {
    this.process
      ?.control({ subtype: "interrupt" }, INTERRUPT_GRACE_MS)
      .catch(() => {
        // A process that ignores the interrupt is terminated by the caller.
      });
  }

  private warn(message: string): void {
    this.options.onLog?.({ level: "warn", scope: "claude", message });
  }

  private handleMessage(message: Record<string, unknown>): void {
    this.onActivity?.();
    const failure = this.errors.track(message);
    if (failure) {
      this.settlePrompt(failure);
      return;
    }

    if (message.type === "system") {
      if (message.subtype === "init") {
        this.sessionId = readString(message.session_id) || null;
        const foreign = Array.isArray(message.tools)
          ? message.tools.filter((tool) => !ALLOWED_TOOLS.includes(tool))
          : [];
        if (foreign.length > 0) {
          this.warn(
            `Claude lists tools outside the mondchat set, calls stay denied unless its own settings allow them: ${foreign.join(", ")}`,
          );
        }
      }
      return;
    }

    if (message.type === "stream_event") {
      const event = message.event as
        | { delta?: { type?: string; text?: string } }
        | undefined;
      if (event?.delta?.type === "text_delta" && event.delta.text) {
        this.textChunks.push(event.delta.text);
      }
      return;
    }

    if (message.type === "result") this.settlePrompt();
  }
}
