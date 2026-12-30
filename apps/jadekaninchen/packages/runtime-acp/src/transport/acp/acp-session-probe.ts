import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  withNodeRuntimeOnPath,
} from "../../process-tree.js";
import { resolveSpawnSpec } from "../../spawn-command.js";
import {
  extractAcpEffortConfigOption,
  extractAcpModelEntries,
  type AcpConfigOptionDetails,
} from "./acp-model-option.js";

export interface DisposableAcpProbeOptions {
  profile: HarnessProfileConfig;
  /** Extra CLI args appended after profile args (e.g. DSH `--patch` or Antigravity `--app-data-dir`). */
  extraArgs?: string[];
  /** Optional hook receiving the disposable probe tempDir so brand patches share one cleaned-up folder. */
  prepareTempDir?: (tempDir: string) => { extraArgs?: string[] } | undefined;
  extraEnv?: Record<string, string>;
  scrubEnvKeys?: readonly string[];
  /** Optional model value to validate via `session/set_config_option`. */
  validateWireModel?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface DisposableAcpProbeResult {
  agentInfo?: { name?: string; version?: string };
  sessionId: string;
  modelOption: AcpConfigOptionDetails | null;
  effortOption: AcpConfigOptionDetails | null;
  rawSessionNew: Record<string, unknown>;
  resolvedModel?: string;
  stderrTail: string[];
}

const DEFAULT_PROBE_TIMEOUT_MS = 20_000;

/**
 * Spawns a short-lived ACP subprocess in an isolated temp folder, performs
 * `initialize` + `session/new` (and optional model check), then immediately
 * tears down the process tree and temp folder.
 */
export async function runDisposableAcpSessionProbe(
  options: DisposableAcpProbeOptions,
): Promise<DisposableAcpProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-acp-probe-"));
  const prepared = options.prepareTempDir?.(tempDir);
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
    const scrub = new Set(options.scrubEnvKeys.map((k) => k.toUpperCase()));
    for (const key of Object.keys(childEnv)) {
      if (scrub.has(key.toUpperCase())) delete childEnv[key];
    }
  }

  const spawnCwd = options.profile.cwd?.trim() || tempDir;
  const spec = resolveSpawnSpec(command, args, {
    cwd: spawnCwd,
    env: childEnv,
  });

  let child: ChildProcess | null = null;
  let cancelDeadline: (() => void) | null = null;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  let nextId = 1;

  const failAll = (err: Error) => {
    for (const [, waiter] of pending) waiter.reject(err);
    pending.clear();
  };

  try {
    options.signal?.throwIfAborted();
    child = spawn(spec.command, spec.args, {
      cwd: spawnCwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    const stderrBuf = attachStderrDrainer(child, 40);

    const onAbort = () => {
      failAll(new Error("ACP probe aborted"));
      void killProcessTree(child?.pid);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    cancelDeadline = scheduleUnrefTimeout(timeoutMs, () => {
      failAll(new Error(`ACP probe timeout (${timeoutMs}ms)`));
      void killProcessTree(child?.pid);
    });

    child.once("error", (err) => {
      failAll(new Error(`ACP probe spawn failed (${command}): ${err.message}`));
    });
    child.once("exit", (code, signal) => {
      const stderrTail = stderrBuf.lines().slice(-5).join(" | ");
      failAll(
        new Error(
          `ACP probe exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${stderrTail ? `: ${stderrTail}` : ""}`,
        ),
      );
    });

    const sendRaw = (payload: Record<string, unknown>) => {
      if (!child?.stdin || child.stdin.destroyed) {
        throw new Error("ACP probe stdin is closed");
      }
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    };

    const request = (
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown> => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          sendRaw({ jsonrpc: "2.0", id, method, params });
        } catch (err) {
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };

    if (child.stdout) {
      const rl = readline.createInterface({
        input: child.stdout,
        crlfDelay: Infinity,
      });
      rl.on("line", (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          // Ignore non-JSON CLI banners during probe.
          return;
        }
        if (msg.id !== undefined && msg.method === undefined) {
          const id = Number(msg.id);
          const waiter = pending.get(id);
          if (!waiter) return;
          pending.delete(id);
          if (msg.error) {
            const e = msg.error as Record<string, unknown>;
            waiter.reject(
              new Error(
                `ACP JSON-RPC error (${e.code ?? "unknown"}): ${String(e.message ?? "")}`,
              ),
            );
          } else {
            waiter.resolve(msg.result);
          }
          return;
        }
        if (msg.id !== undefined && typeof msg.method === "string") {
          // Reject any unsolicited server-to-client requests during read-only probes.
          try {
            sendRaw({
              jsonrpc: "2.0",
              id: msg.id,
              error: {
                code: -32003,
                message: `Probe denied server request: ${msg.method}`,
              },
            });
          } catch {
            // Process may already be shutting down.
          }
        }
      });
    }

    const initRes = (await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: { name: "jadekaninchen-probe", version: "0.1.0" },
    })) as Record<string, unknown> | undefined;

    const sessionNewRes = (await request("session/new", {
      cwd: spawnCwd,
      mcpServers: [],
    })) as Record<string, unknown>;

    const sessionId = String(
      sessionNewRes?.sessionId ?? sessionNewRes?.session_id ?? "",
    );
    if (!sessionId) {
      throw new Error("ACP session/new response missing sessionId");
    }

    const modelOption = extractAcpModelEntries(sessionNewRes);
    const effortOption = extractAcpEffortConfigOption(
      sessionNewRes?.configOptions,
    );

    let resolvedModel = modelOption?.currentValue;
    if (options.validateWireModel) {
      if (
        modelOption &&
        modelOption.entries.length > 0 &&
        !modelOption.entries.some((e) => e.value === options.validateWireModel)
      ) {
        throw new Error(
          `Model "${options.validateWireModel}" is not offered by this harness`,
        );
      }
      const configId = modelOption?.id || "model";
      const setRes = (await request("session/set_config_option", {
        sessionId,
        configId,
        value: options.validateWireModel,
      })) as Record<string, unknown> | undefined;
      const updatedModel = extractAcpModelEntries(setRes ?? {});
      resolvedModel = updatedModel?.currentValue ?? options.validateWireModel;
    }

    options.signal?.removeEventListener("abort", onAbort);
    const rawAgentInfo = initRes?.agentInfo as
      | { name?: string; version?: string }
      | undefined;

    return {
      agentInfo: rawAgentInfo,
      sessionId,
      modelOption,
      effortOption,
      rawSessionNew: sessionNewRes,
      resolvedModel,
      stderrTail: stderrBuf.lines().slice(-10),
    };
  } finally {
    cancelDeadline?.();
    if (child?.pid) {
      await killProcessTree(child.pid).catch(() => {
        // Ignore teardown race if child already exited.
      });
    }
    try {
      fs.rmSync(tempDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
    } catch {
      // Ignore Windows temp folder cleanup lag.
    }
  }
}
