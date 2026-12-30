import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import { scheduleUnrefTimeout } from "@jadekaninchen/core";
import {
  attachStderrDrainer,
  killProcessTree,
  type StderrBuffer,
  withNodeRuntimeOnPath,
} from "../../process-tree.js";
import { resolveSpawnSpec } from "../../spawn-command.js";

export interface CodexRpcClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  handshakeTimeoutMs: number;
  onNotification?: (method: string, params: Record<string, unknown>) => void;
  onServerRequest?: (
    id: unknown,
    method: string,
    params: Record<string, unknown>,
  ) => void;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * Low-level JSON-RPC 2.0 newline-delimited stdio client for native `codex app-server`.
 * Owns child process spawning, initialize/initialized handshake, request correlation,
 * and deterministic process-tree teardown without raw setTimeout calls.
 */
export class CodexAppServerRpcClient {
  private readonly options: CodexRpcClientOptions;
  private child: ChildProcess | null = null;
  private stderrBuf: StderrBuffer | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private closed = false;
  private terminatingPromise: Promise<void> | null = null;
  initializeResult: unknown = null;

  constructor(options: CodexRpcClientOptions) {
    this.options = options;
  }

  get isAlive(): boolean {
    return Boolean(this.child && !this.closed && this.child.exitCode === null);
  }

  get stderrTail(): string[] {
    return this.stderrBuf?.lines().slice(-15) ?? [];
  }

  async start(): Promise<unknown> {
    if (this.isAlive) return this.initializeResult;
    await this.terminate();
    this.closed = false;

    const childEnv = withNodeRuntimeOnPath(this.options.env);
    const spec = resolveSpawnSpec(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env: childEnv,
    });

    const child = spawn(spec.command, spec.args, {
      cwd: this.options.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    this.child = child;
    this.stderrBuf = attachStderrDrainer(child, 100);

    const spawnError = new Promise<never>((_resolve, reject) => {
      child.once("error", (err) => {
        reject(
          new Error(
            `Codex app-server spawn failed (${this.options.command}): ${err.message}`,
          ),
        );
      });
    });

    child.stdin?.on("error", (err) => {
      this.failAllPending(
        new Error(`Codex app-server stdin error: ${err.message}`),
      );
    });

    child.once("exit", (code, signal) => {
      this.closed = true;
      const tail = this.stderrTail.slice(-4).join(" | ");
      this.failAllPending(
        new Error(
          `Codex app-server exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`,
        ),
      );
    });

    if (child.stdout) {
      const rl = readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => this.handleLine(line));
    }

    try {
      const initResult = await Promise.race([
        this.request(
          "initialize",
          {
            clientInfo: {
              name: "jadekaninchen",
              title: "Jadekaninchen",
              version: "0.1.0",
            },
          },
          this.options.handshakeTimeoutMs,
        ),
        spawnError,
      ]);
      this.initializeResult = initResult;
      this.notify("initialized");
      return initResult;
    } catch (err) {
      await this.terminate();
      throw err;
    }
  }

  request(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (!this.isAlive) {
      return Promise.reject(new Error("Codex app-server is not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let cancelTimer: (() => void) | null = null;
      const cleanup = () => {
        cancelTimer?.();
        cancelTimer = null;
      };

      this.pending.set(id, {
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
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(
            new Error(`Codex app-server ${method} timeout (${timeoutMs}ms)`),
          );
        });
      }

      try {
        this.sendRaw({
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        });
      } catch (err) {
        cleanup();
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    try {
      this.sendRaw({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
    } catch {
      // Fire-and-forget notification; a dead child surfaces on the next request.
    }
  }

  respond(id: unknown, result: Record<string, unknown>): void {
    try {
      this.sendRaw({ jsonrpc: "2.0", id, result });
    } catch {
      // Ignore write error if the child already exited.
    }
  }

  respondError(id: unknown, code: number, message: string): void {
    try {
      this.sendRaw({ jsonrpc: "2.0", id, error: { code, message } });
    } catch {
      // Ignore write error if the child already exited.
    }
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
    const child = this.child;
    const pid = child?.pid;
    this.child = null;

    try {
      child?.stdin?.end();
    } catch {
      // Ignore stdin close errors during teardown.
    }

    if (pid) {
      await killProcessTree(pid);
    }
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const cancel = scheduleUnrefTimeout(500, resolve);
        child.once("exit", () => {
          cancel();
          resolve();
        });
      });
    }

    this.failAllPending(new Error("Codex app-server session terminated"));
  }

  private failAllPending(err: Error): void {
    for (const [, waiter] of this.pending) {
      waiter.reject(err);
    }
    this.pending.clear();
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.child?.stdin || this.child.stdin.destroyed) {
      throw new Error("Codex app-server stdin is not writable");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      // Ignore non-JSON lines on stdout.
      return;
    }

    if (msg.id !== undefined && msg.method === undefined) {
      const id = Number(msg.id);
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      if (msg.error) {
        const errObj = msg.error as Record<string, unknown>;
        waiter.reject(
          new Error(
            `Codex JSON-RPC error (${errObj.code ?? "unknown"}): ${String(errObj.message ?? "")}`,
          ),
        );
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const params =
      msg.params && typeof msg.params === "object"
        ? (msg.params as Record<string, unknown>)
        : {};

    if (msg.id === undefined) {
      if (method) this.options.onNotification?.(method, params);
      return;
    }

    this.options.onServerRequest?.(msg.id, method, params);
  }
}
