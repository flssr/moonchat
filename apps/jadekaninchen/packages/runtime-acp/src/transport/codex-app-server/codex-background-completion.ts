import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  scheduleUnrefTimeout,
  type BackgroundLlmMessage,
  type HarnessProfileConfig,
  type LogEntry,
} from "@jadekaninchen/core";
import { sanitizeChildEnv } from "../../process-tree.js";
import { CodexAppServerRpcClient } from "./codex-rpc-client.js";
import {
  resolveCodexHomeDir,
  SHORT_LIVED_PROBE_PREFIX_ARGS,
} from "./codex-probe.js";

const DEFAULT_BG_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_BG_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_BG_TOTAL_TIMEOUT_MS = 90_000;
const INTERRUPT_TIMEOUT_MS = 2_000;

export interface CodexBackgroundCompletionOptions {
  profile: HarnessProfileConfig;
  messages: BackgroundLlmMessage[];
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

function buildCodexBackgroundArgs(profile: HarnessProfileConfig): string[] {
  if (Array.isArray(profile.argsOverride) && profile.argsOverride.length > 0) {
    return [...profile.argsOverride];
  }
  const effective = resolveEffectiveArgs(profile);
  if (effective.length === 1 && effective[0] === "app-server") {
    return [...SHORT_LIVED_PROBE_PREFIX_ARGS, "app-server"];
  }
  return effective.length > 0
    ? effective
    : [...SHORT_LIVED_PROBE_PREFIX_ARGS, "app-server"];
}

function buildBackgroundContent(messages: readonly BackgroundLlmMessage[]): {
  systemText: string;
  prompt: string;
} {
  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");
  const userText = messages
    .filter((m) => m.role !== "system")
    .map((m) =>
      m.role === "assistant" ? `[assistant]\n${m.content}` : m.content,
    )
    .join("\n\n");
  return {
    systemText,
    prompt:
      userText || `Follow these system instructions exactly:\n${systemText}`,
  };
}

/**
 * Ephemeral tool-free Codex app-server completion: temp workspace, no MCP servers,
 * read-only sandbox, all approvals rejected, turn interrupt + process-tree kill + cleanup.
 */
export async function runDisposableCodexCompletion(
  options: CodexBackgroundCompletionOptions,
): Promise<{
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}> {
  const { systemText, prompt } = buildBackgroundContent(options.messages);
  const handshakeTimeoutMs =
    options.profile.handshakeTimeoutMs ?? DEFAULT_BG_HANDSHAKE_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_BG_IDLE_TIMEOUT_MS;
  const totalTimeoutMs = options.timeoutMs ?? DEFAULT_BG_TOTAL_TIMEOUT_MS;

  let tempDir: string | null = null;
  let rpc: CodexAppServerRpcClient | null = null;
  let threadId: string | null = null;
  let turnId: string | null = null;
  let idleCancel: (() => void) | null = null;
  let totalCancel: (() => void) | null = null;
  let settled = false;
  let timedOut = false;
  let lastError: string | null = null;
  const chunks: string[] = [];
  let deadlineError: Error | null = null;
  let rejectDeadline: (err: Error) => void = () => {};
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });

  const clearTimers = () => {
    idleCancel?.();
    idleCancel = null;
    totalCancel?.();
    totalCancel = null;
  };
  const interruptTurn = async () => {
    if (!rpc?.isAlive || !threadId || !turnId) return;
    try {
      await rpc.request(
        "turn/interrupt",
        { threadId, turnId },
        INTERRUPT_TIMEOUT_MS,
      );
    } catch {
      // Interrupt is best-effort before process-tree termination.
    }
  };
  const armIdle = () => {
    idleCancel?.();
    idleCancel = scheduleUnrefTimeout(idleTimeoutMs, () =>
      triggerDeadline(
        `Codex background completion idle timeout (${idleTimeoutMs}ms)`,
      ),
    );
  };
  const triggerDeadline = (reason: string) => {
    if (settled) return;
    settled = true;
    timedOut = true;
    clearTimers();
    deadlineError = new Error(reason);
    rejectDeadline(deadlineError);
  };
  const onAbort = () => triggerDeadline("Codex background completion aborted");
  const completionRef: {
    resolve: (status: string) => void;
    reject: (err: Error) => void;
  } = {
    resolve: () => {},
    reject: () => {},
  };

  try {
    options.signal?.throwIfAborted();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-bg-codex-"));
    tempDir = workDir;
    fs.writeFileSync(path.join(workDir, "AGENTS.md"), systemText, "utf8");
    const command = resolveEffectiveCommand(options.profile);
    const args = buildCodexBackgroundArgs(options.profile);
    const codexHome = resolveCodexHomeDir(options.profile);
    const childEnv = sanitizeChildEnv(
      process.env,
      { CODEX_HOME: codexHome, ...(options.profile.env ?? {}) },
      options.profile.passEnv,
    );
    const client = new CodexAppServerRpcClient({
      command,
      args,
      cwd: workDir,
      env: childEnv,
      handshakeTimeoutMs,
      onNotification: (method, params) => {
        if (!settled) armIdle();
        if (method === "error") {
          const msg =
            typeof params.message === "string"
              ? params.message
              : typeof (params.error as Record<string, unknown> | undefined)
                    ?.message === "string"
                ? String((params.error as Record<string, unknown>).message)
                : "";
          if (msg) lastError = msg;
          return;
        }
        if (method === "item/agentMessage/delta") {
          const delta = typeof params.delta === "string" ? params.delta : "";
          if (delta) chunks.push(delta);
          return;
        }
        if (method === "turn/completed") {
          const turn =
            params.turn && typeof params.turn === "object"
              ? (params.turn as Record<string, unknown>)
              : {};
          const status =
            typeof turn.status === "string" && turn.status.trim()
              ? turn.status.trim()
              : "completed";
          const errObj =
            turn.error && typeof turn.error === "object"
              ? (turn.error as Record<string, unknown>)
              : undefined;
          const errMsg =
            (typeof errObj?.message === "string" && errObj.message.trim()) ||
            lastError ||
            "";
          if (settled) return;
          settled = true;
          clearTimers();
          if (status === "failed") {
            completionRef.reject(
              new Error(
                `Codex background turn failed: ${errMsg || "unknown error"}`,
              ),
            );
          } else {
            completionRef.resolve(status);
          }
        }
      },
      onServerRequest: (id, method) => {
        options.onLog?.({
          level: "warn",
          scope: "codex-guardrail",
          message: `Rejected Codex server request during background completion: ${method}`,
        });
        if (method === "mcpServer/elicitation/request") {
          client.respond(id, {
            action: "cancel",
            content: null,
            _meta: { codex_approval_cancellation_reason: "user" },
          });
          return;
        }
        if (
          method === "mcpToolCall/requestApproval" ||
          method === "item/mcpToolCall/requestApproval" ||
          method.includes("Approval") ||
          method.includes("approval")
        ) {
          client.respond(id, { decision: "decline" });
          return;
        }
        client.respondError(id, -32601, `Unsupported client method: ${method}`);
      },
    });
    rpc = client;
    totalCancel = scheduleUnrefTimeout(totalTimeoutMs, () =>
      triggerDeadline(
        `Codex background completion total timeout (${totalTimeoutMs}ms)`,
      ),
    );
    armIdle();
    await Promise.race([client.start(), deadlinePromise]);

    const threadStartParams: Record<string, unknown> = {
      cwd: workDir,
      threadSource: "user",
      ephemeral: true,
      approvalPolicy: "on-request",
      approvalsReviewer: "user",
      sandbox: "read-only",
      ...(options.profile.model?.trim()
        ? { model: options.profile.model.trim() }
        : {}),
    };
    const opened = (await Promise.race([
      client.request("thread/start", threadStartParams, handshakeTimeoutMs),
      deadlinePromise,
    ])) as Record<string, unknown> | undefined;
    const threadObj =
      opened?.thread && typeof opened.thread === "object"
        ? (opened.thread as Record<string, unknown>)
        : undefined;
    const tid =
      (typeof threadObj?.id === "string" && threadObj.id.trim()) ||
      (typeof opened?.threadId === "string" && opened.threadId.trim()) ||
      (typeof opened?.id === "string" && opened.id.trim()) ||
      "";
    if (!tid) {
      throw new Error("Codex background thread/start missing thread id");
    }
    threadId = tid;

    const completionPromise = new Promise<string>((resolve, reject) => {
      completionRef.resolve = resolve;
      completionRef.reject = reject;
    });
    const model = options.profile.model?.trim();
    const effort = options.profile.effort?.trim();
    const startReply = (await Promise.race([
      client.request(
        "turn/start",
        {
          threadId: tid,
          input: [{ type: "text", text: prompt }],
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "readOnly" },
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        },
        handshakeTimeoutMs,
      ),
      deadlinePromise,
    ])) as Record<string, unknown> | undefined;
    const turnObj =
      startReply?.turn && typeof startReply.turn === "object"
        ? (startReply.turn as Record<string, unknown>)
        : undefined;
    turnId =
      (typeof turnObj?.id === "string" && turnObj.id.trim()) ||
      (typeof startReply?.turnId === "string" && startReply.turnId.trim()) ||
      null;

    await Promise.race([completionPromise, deadlinePromise]);
    if (deadlineError) throw deadlineError;
    return { text: chunks.join("").trim() };
  } finally {
    clearTimers();
    options.signal?.removeEventListener("abort", onAbort);
    if (timedOut && rpc?.isAlive) {
      await interruptTurn();
    }
    if (rpc) {
      await rpc.terminate();
    }
    if (tempDir) {
      try {
        fs.rmSync(tempDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 80,
        });
      } catch {
        // Windows may briefly lock the just-killed child's working directory.
      }
    }
  }
}
