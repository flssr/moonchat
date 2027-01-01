import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scheduleUnrefTimeout } from "@jadekaninchen/core";
import type {
  BackgroundCompletionParams,
  BackgroundCompletionResult,
} from "../../harness-adapter.js";
import { ClaudeErrorTracker } from "./claude-errors.js";
import { buildClaudeEnv, ClaudeProcess } from "./claude-process.js";

const DEFAULT_BG_HANDSHAKE_TIMEOUT_MS = 30_000;
const DEFAULT_BG_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_BG_TOTAL_TIMEOUT_MS = 90_000;

/**
 * One tool-free completion in its own process and temp directory. No MCP server is
 * attached, so a background summary cannot send anything to a chat.
 */
export async function runDisposableClaudeCompletion(
  params: BackgroundCompletionParams,
): Promise<BackgroundCompletionResult> {
  const { profile, messages, signal } = params;
  signal?.throwIfAborted();
  const systemText = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content.trim())
    .join("\n\n");
  const userText = messages
    .filter((m) => m.role !== "system")
    .map((m) =>
      m.role === "assistant" ? `[assistant]\n${m.content}` : m.content,
    )
    .join("\n\n");

  const idleMs = params.idleTimeoutMs ?? DEFAULT_BG_IDLE_TIMEOUT_MS;
  const totalMs = params.timeoutMs ?? DEFAULT_BG_TOTAL_TIMEOUT_MS;
  const errors = new ClaudeErrorTracker();
  let resolveResult: (result: BackgroundCompletionResult) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const completion = new Promise<BackgroundCompletionResult>(
    (resolve, reject) => {
      resolveResult = resolve;
      fail = reject;
    },
  );
  completion.catch(() => {
    // Handled below; this only covers a failure before anything waits for it.
  });
  const failTimeout = (reason: string) =>
    fail(
      new Error(
        `Claude background completion ${reason}${errors.last ? `; last API error: ${errors.last}` : ""}`,
      ),
    );
  let cancelIdleTimer = () => {};
  const armIdleTimer = () => {
    cancelIdleTimer();
    cancelIdleTimer = scheduleUnrefTimeout(idleMs, () =>
      failTimeout(`idle timeout (${idleMs}ms)`),
    );
  };
  const onAbort = () => fail(new Error("Claude background completion aborted"));

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "jk-bg-claude-"));
  const systemPromptPath = path.join(cwd, "AGENTS.md");
  const claude = new ClaudeProcess({
    profile,
    cwd,
    env: buildClaudeEnv(profile),
    extraArgs: ["--system-prompt-file", systemPromptPath],
    onExit: fail,
    onMessage: (message) => {
      armIdleTimer();
      const failure = errors.track(message);
      if (failure) {
        fail(failure);
      } else if (message.type === "result") {
        const usage = message.usage as
          | { input_tokens?: number; output_tokens?: number }
          | undefined;
        resolveResult({
          text: String(message.result ?? "").trim(),
          usage: {
            promptTokens: usage?.input_tokens,
            completionTokens: usage?.output_tokens,
          },
        });
      }
    },
  });
  const cancelTotalTimer = scheduleUnrefTimeout(totalMs, () =>
    failTimeout(`total timeout (${totalMs}ms)`),
  );
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    fs.writeFileSync(systemPromptPath, systemText, "utf8");
    armIdleTimer();
    await Promise.race([
      claude.start(
        profile.handshakeTimeoutMs ?? DEFAULT_BG_HANDSHAKE_TIMEOUT_MS,
      ),
      completion,
    ]);
    claude.send({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "text", text: userText || "Follow the system instructions." },
        ],
      },
      parent_tool_use_id: null,
    });
    return await completion;
  } finally {
    cancelIdleTimer();
    cancelTotalTimer();
    signal?.removeEventListener("abort", onAbort);
    await claude.terminate();
    fs.rmSync(cwd, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
