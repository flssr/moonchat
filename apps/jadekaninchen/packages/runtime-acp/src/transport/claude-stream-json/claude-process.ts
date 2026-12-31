import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import {
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  scheduleUnrefTimeout,
  type HarnessProfileConfig,
} from "@jadekaninchen/core";
import {
  attachStderrDrainer,
  killProcessTree,
  sanitizeChildEnv,
  type StderrBuffer,
  withNodeRuntimeOnPath,
} from "../../process-tree.js";
import { resolveSpawnSpec } from "../../spawn-command.js";

/** Keeps the owner's coding setup out of a chat that other people write to. */
const CLAUDE_GUARD_ENV: Record<string, string> = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  DISABLE_AUTOUPDATER: "1",
};

/**
 * Hard limits of every session. User settings stay loaded because people keep
 * their API key or gateway there, but their hooks and MCP servers do not run.
 */
const CLAUDE_GUARD_ARGS = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--tools=",
  "--permission-mode",
  "dontAsk",
  "--strict-mcp-config",
  "--setting-sources",
  "user",
  "--settings",
  JSON.stringify({ disableAllHooks: true }),
  "--disable-slash-commands",
  "--no-session-persistence",
];

export interface ClaudeInitializeInfo {
  models?: unknown;
}

interface PendingControl {
  resolve: (response: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

export function buildClaudeEnv(
  profile: HarnessProfileConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  return withNodeRuntimeOnPath(
    sanitizeChildEnv(
      baseEnv,
      { ...(profile.env ?? {}), ...CLAUDE_GUARD_ENV, ...extraEnv },
      profile.passEnv,
    ),
  );
}

/** One unmodified `claude -p` process that speaks newline-delimited JSON. */
export class ClaudeProcess {
  private child: ChildProcess | null = null;
  private stderrBuf: StderrBuffer | null = null;
  private closed = false;
  private nextRequestId = 1;
  private readonly pending = new Map<string, PendingControl>();

  constructor(
    private readonly options: {
      profile: HarnessProfileConfig;
      cwd: string;
      env: Record<string, string>;
      extraArgs?: string[];
      onMessage?: (message: Record<string, unknown>) => void;
      onExit?: (error: Error) => void;
    },
  ) {}

  get isAlive(): boolean {
    return Boolean(this.child && !this.closed && this.child.exitCode === null);
  }

  get stderrTail(): string[] {
    return this.stderrBuf?.lines() ?? [];
  }

  async start(timeoutMs: number): Promise<ClaudeInitializeInfo> {
    const { profile, cwd, env } = this.options;
    const model = profile.model?.trim();
    const effort = profile.effort?.trim();
    const spec = resolveSpawnSpec(
      resolveEffectiveCommand(profile),
      [
        ...resolveEffectiveArgs(profile),
        ...CLAUDE_GUARD_ARGS,
        ...(model ? ["--model", model] : []),
        ...(effort ? ["--effort", effort] : []),
        ...(this.options.extraArgs ?? []),
      ],
      { cwd, env },
    );
    const child = spawn(spec.command, spec.args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    this.child = child;
    this.stderrBuf = attachStderrDrainer(child, 100);
    child.once("error", (err) =>
      this.close(new Error(`Claude process spawn failed: ${err.message}`)),
    );
    // `close` fires after stdio drained, so the last stderr line is available.
    child.once("close", (code, signal) => {
      const detail = this.stderrTail.slice(-3).join(" ");
      this.close(
        new Error(
          `Claude process exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
    child.stdin?.on("error", () => {
      // The close handler reports a process that went away.
    });
    readline
      .createInterface({ input: child.stdout!, crlfDelay: Infinity })
      .on("line", (line) => this.handleLine(line));

    return this.control({ subtype: "initialize" }, timeoutMs);
  }

  send(message: Record<string, unknown>): void {
    if (!this.isAlive) throw new Error("Claude process is not running");
    this.child!.stdin!.write(`${JSON.stringify(message)}\n`);
  }

  control(
    request: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const id = `jk-${this.nextRequestId++}`;
    return new Promise((resolve, reject) => {
      const cancelTimer = scheduleUnrefTimeout(timeoutMs, () => {
        this.pending.delete(id);
        reject(
          new Error(
            `Claude ${String(request.subtype)} timeout (${timeoutMs}ms)`,
          ),
        );
      });
      this.pending.set(id, {
        resolve: (response) => {
          cancelTimer();
          resolve(response);
        },
        reject: (error) => {
          cancelTimer();
          reject(error);
        },
      });
      this.send({ type: "control_request", request_id: id, request });
    });
  }

  async terminate(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.close(new Error("Claude process was terminated"));
    if (child && child.exitCode === null) await killProcessTree(child.pid);
  }

  private close(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.options.onExit?.(error);
  }

  private handleLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Wrapper scripts may print plain text before the protocol starts.
      return;
    }
    if (!message || typeof message !== "object") return;

    if (message.type === "control_response") {
      const response = (message.response ?? {}) as Record<string, unknown>;
      const id = String(response.request_id ?? "");
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (response.subtype === "error") {
        pending?.reject(
          new Error(`Claude control request failed: ${String(response.error)}`),
        );
      } else {
        pending?.resolve((response.response ?? {}) as Record<string, unknown>);
      }
      return;
    }
    if (message.type === "control_request") {
      // No host callback is registered, so nothing the CLI asks for is granted.
      this.send({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: message.request_id,
          error: "Denied by Jadekaninchen security guardrail",
        },
      });
      return;
    }
    this.options.onMessage?.(message);
  }
}
