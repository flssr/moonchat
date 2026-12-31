import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  scheduleUnrefTimeout,
  type BackgroundLlmMessage,
  type HarnessProfileConfig,
  type LogEntry,
} from "@jadekaninchen/core";
import {
  attachStderrDrainer,
  killProcessTree,
  sanitizeChildEnv,
  withNodeRuntimeOnPath,
} from "../../process-tree.js";
import { resolveSpawnSpec } from "../../spawn-command.js";
import {
  applyAcpModelAndEffortSelection,
  type AcpSelectionDialect,
} from "./acp-model-option.js";

const DEFAULT_BG_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_BG_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_BG_TOTAL_TIMEOUT_MS = 90_000;
const CANCEL_GRACE_MS = 2_000;

export interface AcpBackgroundCompletionOptions {
  profile: HarnessProfileConfig;
  messages: BackgroundLlmMessage[];
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
  extraArgs?: string[];
  prepareTempDir?: (tempDir: string) => { extraArgs?: string[] } | undefined;
  extraEnv?: Record<string, string>;
  scrubEnvKeys?: readonly string[];
  dialect?: AcpSelectionDialect;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

function extractUpdateText(params: Record<string, unknown>): string {
  const update = (params.update ?? params) as Record<string, unknown>;
  if (update.sessionUpdate !== "agent_message_chunk") return "";
  const content = update.content as Record<string, unknown> | undefined;
  if (content && content.type === "text" && typeof content.text === "string") {
    return content.text;
  }
  if (typeof update.text === "string") return update.text;
  return "";
}

function buildBackgroundPrompt(messages: readonly BackgroundLlmMessage[]): {
  systemText: string;
  prompt: string;
} {
  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n\n");
  const conversation = messages
    .filter((m) => m.role !== "system")
    .map((m) =>
      m.role === "assistant" ? `[assistant]\n${m.content}` : m.content,
    )
    .join("\n\n");
  if (!systemText) return { systemText: "", prompt: conversation };
  return {
    systemText,
    prompt: `Follow these system instructions exactly:\n<background_system>\n${systemText}\n</background_system>\n\n${conversation}`,
  };
}

/**
 * Ephemeral tool-free ACP completion: isolated temp workspace, zero MCP servers,
 * disabled fs/terminal capabilities, all permissions rejected, process-tree kill and cleanup.
 */
export async function runDisposableAcpCompletion(
  options: AcpBackgroundCompletionOptions,
): Promise<{
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}> {
  const { systemText, prompt } = buildBackgroundPrompt(options.messages);
  const handshakeTimeoutMs =
    options.profile.handshakeTimeoutMs ?? DEFAULT_BG_HANDSHAKE_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_BG_IDLE_TIMEOUT_MS;
  const totalTimeoutMs = options.timeoutMs ?? DEFAULT_BG_TOTAL_TIMEOUT_MS;

  let tempDir: string | null = null;
  let child: ChildProcess | null = null;
  let closed = false;
  let nextRpcId = 1;
  const pending = new Map<number, PendingRpc>();
  let textChunks: string[] = [];
  let sessionId: string | null = null;
  let idleCancel: (() => void) | null = null;
  let totalCancel: (() => void) | null = null;
  let graceCancel: (() => void) | null = null;
  let settled = false;
  let promptInFlight = false;
  let deadlineError: Error | null = null;
  let rejectDeadline: (err: Error) => void = () => {};
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    rejectDeadline = reject;
  });
  void deadlinePromise.catch(() => {
    // The rejection may settle before or after a raced stage attaches its handler.
  });

  const clearTimers = () => {
    idleCancel?.();
    idleCancel = null;
    totalCancel?.();
    totalCancel = null;
    graceCancel?.();
    graceCancel = null;
  };
  const failAllPending = (err: Error) => {
    for (const [, waiter] of pending) waiter.reject(err);
    pending.clear();
  };
  const safeSend = (payload: Record<string, unknown>): void => {
    try {
      sendRaw(payload);
    } catch {
      // Child may already be shutting down; request paths surface their own failures.
    }
  };
  const sendRaw = (payload: Record<string, unknown>): void => {
    if (closed || !child?.stdin || child.stdin.destroyed) {
      throw new Error("ACP background stdin is not writable");
    }
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
  };
  const request = (
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> => {
    if (closed) {
      return Promise.reject(new Error("ACP background session is closed"));
    }
    if (deadlineError) return Promise.reject(deadlineError);
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      let cancelTimer: (() => void) | null = null;
      const cleanup = () => {
        cancelTimer?.();
        cancelTimer = null;
      };
      pending.set(id, {
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      if (timeoutMs !== undefined && timeoutMs > 0) {
        cancelTimer = scheduleUnrefTimeout(timeoutMs, () => {
          cancelTimer = null;
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(
            new Error(
              `ACP background ${method} handshake timeout (${timeoutMs}ms)`,
            ),
          );
        });
      }
      try {
        sendRaw({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        cleanup();
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const rejectServerRequest = (
    id: unknown,
    method: string,
    reqParams: Record<string, unknown>,
  ): void => {
    if (method.startsWith("fs/") || method.startsWith("terminal/")) {
      safeSend({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message: `Capability "${method}" is disabled for background completion`,
        },
      });
      return;
    }
    if (method === "session/request_permission") {
      options.onLog?.({
        level: "warn",
        scope: "acp-guardrail",
        message: `Rejected ACP permission request during background completion: ${method}`,
      });
      const choices = Array.isArray(reqParams.options)
        ? (reqParams.options as Array<Record<string, unknown>>)
        : [];
      const rejectOpt = choices.find(
        (opt) => opt.kind === "reject_once" || opt.kind === "reject_always",
      );
      const result =
        rejectOpt && typeof rejectOpt.optionId === "string"
          ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId } }
          : { outcome: { outcome: "cancelled" } };
      safeSend({ jsonrpc: "2.0", id, result });
      return;
    }
    safeSend({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` },
    });
  };

  const armIdleTimer = () => {
    idleCancel?.();
    idleCancel = scheduleUnrefTimeout(idleTimeoutMs, () =>
      triggerDeadline(
        `ACP background completion idle timeout (${idleTimeoutMs}ms)`,
      ),
    );
  };
  const triggerDeadline = (reason: string) => {
    if (settled) return;
    settled = true;
    deadlineError = new Error(reason);
    clearTimers();
    if (promptInFlight && sessionId && child && !closed) {
      safeSend({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId },
      });
      graceCancel = scheduleUnrefTimeout(CANCEL_GRACE_MS, () => {
        graceCancel = null;
        if (deadlineError) {
          failAllPending(deadlineError);
          rejectDeadline(deadlineError);
        }
      });
      return;
    }
    failAllPending(deadlineError);
    rejectDeadline(deadlineError);
  };
  const onAbort = () => triggerDeadline("ACP background completion aborted");

  try {
    options.signal?.throwIfAborted();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-bg-acp-"));
    tempDir = workDir;
    fs.writeFileSync(path.join(workDir, "AGENTS.md"), systemText, "utf8");
    const prepared = options.prepareTempDir?.(workDir);
    const command = resolveEffectiveCommand(options.profile);
    const args = [
      ...resolveEffectiveArgs(options.profile),
      ...(options.extraArgs ?? []),
      ...(prepared?.extraArgs ?? []),
    ];
    const extraEnv: Record<string, string> = {
      ...(options.extraEnv ?? {}),
      ...(options.profile.env ?? {}),
    };
    const childEnv = withNodeRuntimeOnPath(
      sanitizeChildEnv(process.env, extraEnv, options.profile.passEnv),
    );
    if (options.scrubEnvKeys?.length) {
      const scrub = new Set(
        options.scrubEnvKeys.map((key) => key.toUpperCase()),
      );
      for (const key of Object.keys(childEnv)) {
        if (scrub.has(key.toUpperCase())) delete childEnv[key];
      }
    }
    const spawnSpec = resolveSpawnSpec(command, args, {
      cwd: workDir,
      env: childEnv,
    });
    child = spawn(spawnSpec.command, spawnSpec.args, {
      cwd: workDir,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    });
    const spawnedChild = child;
    const stderrBuf = attachStderrDrainer(spawnedChild, 100);

    spawnedChild.stdin?.on("error", (err) => {
      closed = true;
      failAllPending(new Error(`ACP background stdin error: ${err.message}`));
    });
    spawnedChild.once("error", (err) => {
      failAllPending(
        new Error(`ACP background spawn failed (${command}): ${err.message}`),
      );
    });
    spawnedChild.once("exit", (code, signal) => {
      closed = true;
      const tail = stderrBuf.lines().slice(-4).join(" | ");
      failAllPending(
        new Error(
          `ACP background process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`,
        ),
      );
    });
    if (spawnedChild.stdout) {
      const rl = readline.createInterface({
        input: spawnedChild.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          // Ignore non-JSON CLI banners on stdout.
          return;
        }
        if (msg.id !== undefined && msg.method === undefined) {
          const id = Number(msg.id);
          const waiter = pending.get(id);
          if (!waiter) return;
          pending.delete(id);
          if (msg.error) {
            const errObj = msg.error as Record<string, unknown>;
            waiter.reject(
              new Error(
                `ACP JSON-RPC error (${errObj.code ?? "unknown"}): ${String(errObj.message ?? "")}`,
              ),
            );
          } else {
            waiter.resolve(msg.result);
          }
          return;
        }
        const method = String(msg.method ?? "");
        const params = (msg.params ?? {}) as Record<string, unknown>;
        if (msg.id === undefined) {
          if (method === "session/update") {
            if (!settled) armIdleTimer();
            const chunk = extractUpdateText(params);
            if (chunk) textChunks.push(chunk);
          }
          return;
        }
        rejectServerRequest(msg.id, method, params);
      });
    }

    totalCancel = scheduleUnrefTimeout(totalTimeoutMs, () =>
      triggerDeadline(
        `ACP background completion total timeout (${totalTimeoutMs}ms)`,
      ),
    );

    await Promise.race([
      request(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: "jadekaninchen-background", version: "0.1.0" },
        },
        handshakeTimeoutMs,
      ),
      deadlinePromise,
    ]);
    if (deadlineError) throw deadlineError;
    if (closed) {
      throw new Error("ACP background session closed during handshake");
    }

    const newSessionRes = (await Promise.race([
      request(
        "session/new",
        { cwd: workDir, mcpServers: [] },
        handshakeTimeoutMs,
      ),
      deadlinePromise,
    ])) as Record<string, unknown>;
    if (deadlineError) throw deadlineError;
    if (closed) {
      throw new Error("ACP background session closed during handshake");
    }
    const sid = String(
      newSessionRes?.sessionId ?? newSessionRes?.session_id ?? "",
    );
    if (!sid) throw new Error("ACP background session/new missing sessionId");
    sessionId = sid;
    await Promise.race([
      applyAcpModelAndEffortSelection({
        sessionId: sid,
        presetName: options.profile.name,
        newSessionRes,
        requestedModel: options.profile.model,
        requestedEffort: options.profile.effort,
        timeoutMs: handshakeTimeoutMs,
        dialect: options.dialect,
        request: (method, rpcParams, ms) => request(method, rpcParams, ms),
        onWarn: (message) =>
          options.onLog?.({ level: "warn", scope: "acp", message }),
      }),
      deadlinePromise,
    ]);
    if (deadlineError) throw deadlineError;
    if (closed) {
      throw new Error("ACP background session closed before prompt");
    }

    armIdleTimer();
    promptInFlight = true;
    const promptPromise = request("session/prompt", {
      sessionId: sid,
      prompt: [{ type: "text", text: prompt }],
    });
    try {
      await Promise.race([
        promptPromise.then(() => {
          if (deadlineError) throw deadlineError;
        }),
        deadlinePromise,
      ]);
    } catch (err) {
      if (deadlineError) throw deadlineError;
      throw err;
    }
    if (deadlineError) throw deadlineError;
    return { text: textChunks.join("").trim() };
  } finally {
    clearTimers();
    options.signal?.removeEventListener("abort", onAbort);
    failAllPending(new Error("ACP background completion finished"));
    await killProcessTree(child?.pid);
    const currentChild = child;
    if (currentChild && currentChild.exitCode === null) {
      await new Promise<void>((resolve) => {
        const cancel = scheduleUnrefTimeout(500, resolve);
        currentChild.once("exit", () => {
          cancel();
          resolve();
        });
      });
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
