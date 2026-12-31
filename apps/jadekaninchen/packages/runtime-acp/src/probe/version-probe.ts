import { execFile } from "node:child_process";
import fs from "node:fs";
import { withNodeRuntimeOnPath } from "../process-tree.js";
import { resolveSpawnSpec } from "../spawn-command.js";
import { readEnvValue } from "./path-search.js";

const DEFAULT_CLI_PROBE_TIMEOUT_MS = 5_000;
const MAX_CLI_PROBE_BYTES = 512 * 1024;
const SEMVER_RE = /\bv?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?\b/;

export interface CliExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: string;
}

/**
 * Executes a short-lived read-only CLI command (e.g. `--version` or `models --verbose`)
 * using `execFile`'s built-in timeout rather than raw `setTimeout`.
 */
export async function runShortCliCommand(
  command: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    cwd?: string;
    timeoutMs?: number;
    maxBuffer?: number;
    signal?: AbortSignal;
  } = {},
): Promise<CliExecResult> {
  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.env ?? process.env)) {
    if (v !== undefined) mergedEnv[k] = v;
  }
  const envWithNode = withNodeRuntimeOnPath(mergedEnv);
  const spec = resolveSpawnSpec(command, args, {
    cwd: options.cwd,
    env: envWithNode,
  });

  return new Promise<CliExecResult>((resolve) => {
    execFile(
      spec.command,
      spec.args,
      {
        cwd: options.cwd,
        env: envWithNode,
        timeout: options.timeoutMs ?? DEFAULT_CLI_PROBE_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? MAX_CLI_PROBE_BYTES,
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
        signal: options.signal,
      },
      (err, stdout, stderr) => {
        const outStr =
          typeof stdout === "string" ? stdout : String(stdout ?? "");
        const errStr =
          typeof stderr === "string" ? stderr : String(stderr ?? "");
        if (!err) {
          resolve({ ok: true, stdout: outStr, stderr: errStr, exitCode: 0 });
          return;
        }
        const exitCode =
          typeof (err as NodeJS.ErrnoException & { code?: unknown }).code ===
          "number"
            ? Number((err as NodeJS.ErrnoException & { code?: unknown }).code)
            : null;
        resolve({
          ok: false,
          stdout: outStr,
          stderr: errStr,
          exitCode,
          error: err.message,
        });
      },
    );
  });
}

export function extractSemver(output: string): string | null {
  const match = SEMVER_RE.exec(output);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] | null => {
    const m = SEMVER_RE.exec(v);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export async function probeCliVersion(
  command: string,
  options: {
    args?: string[];
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  } = {},
): Promise<string | null> {
  const res = await runShortCliCommand(command, options.args ?? ["--version"], {
    env: options.env,
    timeoutMs: options.timeoutMs ?? DEFAULT_CLI_PROBE_TIMEOUT_MS,
  });
  const combined = `${res.stdout}\n${res.stderr}`.trim();
  return extractSemver(combined);
}

export function isNonEmptyFile(filePath: string): boolean {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size > 0;
  } catch {
    // Missing or unreadable credential file is treated as absent.
    return false;
  }
}

export function hasNonEmptyEnvVar(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): string | null {
  for (const name of names) {
    const val = readEnvValue(env, name)?.trim();
    if (val) return name;
  }
  return null;
}
