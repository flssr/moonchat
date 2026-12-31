import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  type HarnessAuthStatus,
  type HarnessEffortOption,
  type HarnessModelOption,
  type HarnessProfileConfig,
} from "@jadekaninchen/core";
import { readEnvValue, resolveUserHomeDir } from "../../probe/path-search.js";
import { sanitizeChildEnv } from "../../process-tree.js";
import { CodexAppServerRpcClient } from "./codex-rpc-client.js";

export const SHORT_LIVED_PROBE_PREFIX_ARGS = [
  "-c",
  "approval_policy=never",
  "-c",
  "features.plugins=false",
  "-c",
  "project_root_markers=[]",
];

const MODEL_PAGE_LIMIT = 100;
const MAX_MODEL_PAGES = 20;
const DEFAULT_CODEX_PROBE_TIMEOUT_MS = 15_000;

export type CodexAccountReadKind =
  "chatgpt" | "apiKey" | "custom" | "notSignedIn" | "unknown";

export interface CodexProbeSessionOutput {
  authStatus: HarnessAuthStatus;
  authKind: CodexAccountReadKind;
  authDetail?: string;
  models: HarnessModelOption[];
  configuredModel?: string;
  configuredEffort?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function effortLabel(value: string): string {
  if (value === "xhigh") return "Extra high";
  if (value === "minimal") return "Minimal";
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

export function resolveCodexHomeDir(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const explicitOption = nonEmpty(profile.brandOptions?.codexHome);
  if (explicitOption) return explicitOption;
  const fromProfileEnv = nonEmpty(profile.env?.CODEX_HOME);
  if (fromProfileEnv) return fromProfileEnv;
  const fromHostEnv = readEnvValue(env, "CODEX_HOME")?.trim();
  if (fromHostEnv) return fromHostEnv;
  const home = resolveUserHomeDir(env, platform) ?? os.homedir();
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return pathApi.join(home, ".codex");
}

/**
 * Reads top-level `model`, `model_provider`, and `model_reasoning_effort` hints
 * from `config.toml` without pulling in a third-party TOML parser.
 */
export function readCodexConfigTomlHints(codexHome: string): {
  model?: string;
  provider?: string;
  effort?: string;
} {
  const configPath = path.join(codexHome, "config.toml");
  let content: string;
  try {
    const st = fs.statSync(configPath);
    if (!st.isFile() || st.size > 256 * 1024) return {};
    content = fs.readFileSync(configPath, "utf8");
  } catch {
    // Missing or unreadable config.toml is non-fatal.
    return {};
  }

  let model: string | undefined;
  let provider: string | undefined;
  let effort: string | undefined;
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // Stop at the first TOML section header; model/provider/effort are top-level keys.
    if (trimmed.startsWith("[")) break;
    const match = /^([A-Za-z0-9_]+)\s*=\s*"([^"]+)"/.exec(trimmed);
    if (!match) continue;
    if (match[1] === "model") model = match[2].trim() || undefined;
    if (match[1] === "model_provider") provider = match[2].trim() || undefined;
    if (match[1] === "model_reasoning_effort") {
      effort = match[2].trim() || undefined;
    }
  }
  return { model, provider, effort };
}

export function classifyCodexAccountRead(response: unknown): {
  kind: CodexAccountReadKind;
  authStatus: HarnessAuthStatus;
  detail?: string;
} {
  const rec = asRecord(response);
  if (!rec || !("account" in rec)) {
    return { kind: "unknown", authStatus: "unknown" };
  }
  if (rec.requiresOpenaiAuth === false) {
    return {
      kind: "custom",
      authStatus: "authenticated",
      detail: "Custom provider configured (OpenAI login not required)",
    };
  }
  const account = rec.account;
  if (account === null) {
    return rec.requiresOpenaiAuth === true
      ? {
          kind: "notSignedIn",
          authStatus: "unauthenticated",
          detail: "Not signed in; run `codex login` or set OPENAI_API_KEY",
        }
      : { kind: "unknown", authStatus: "unknown" };
  }
  const accountRec = asRecord(account);
  const type = nonEmpty(accountRec?.type);
  if (type === "apiKey") {
    return {
      kind: "apiKey",
      authStatus: "authenticated",
      detail: "Authenticated via API key",
    };
  }
  if (type === "chatgpt") {
    return {
      kind: "chatgpt",
      authStatus: "authenticated",
      detail: "Signed in with ChatGPT account",
    };
  }
  return { kind: "unknown", authStatus: "unknown" };
}

export function parseCodexModelRow(row: unknown): HarnessModelOption | null {
  const rec = asRecord(row);
  if (!rec || rec.hidden === true) return null;
  const id = nonEmpty(rec.model) ?? nonEmpty(rec.id);
  if (!id) return null;
  const displayName = nonEmpty(rec.displayName) ?? id;
  const description = nonEmpty(rec.description);
  const defaultEffort = nonEmpty(rec.defaultReasoningEffort);
  const rawEfforts = Array.isArray(rec.supportedReasoningEfforts)
    ? rec.supportedReasoningEfforts
    : [];
  const efforts: HarnessEffortOption[] = [];
  for (const item of rawEfforts) {
    const eRec = asRecord(item);
    const val = nonEmpty(eRec?.reasoningEffort) ?? nonEmpty(eRec?.value);
    if (!val) continue;
    const eDesc = nonEmpty(eRec?.description);
    efforts.push({
      value: val,
      label: effortLabel(val),
      ...(eDesc ? { description: eDesc } : {}),
    });
  }
  return {
    id,
    displayName,
    provider: "openai",
    ...(description ? { description } : {}),
    isDefault: rec.isDefault === true,
    ...(efforts.length > 0 ? { efforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}

function buildProbeArgs(profile: HarnessProfileConfig): string[] {
  if (Array.isArray(profile.argsOverride) && profile.argsOverride.length > 0) {
    return [...profile.argsOverride];
  }
  const effective = resolveEffectiveArgs(profile);
  // Only prepend `-c` isolation flags for standard `codex app-server` invocations.
  if (effective.length === 1 && effective[0] === "app-server") {
    return [...SHORT_LIVED_PROBE_PREFIX_ARGS, "app-server"];
  }
  return effective.length > 0
    ? effective
    : [...SHORT_LIVED_PROBE_PREFIX_ARGS, "app-server"];
}

/**
 * Runs a short-lived read-only `codex app-server` probe to inspect login status
 * (`account/read`) and paginate available models + reasoning efforts (`model/list`).
 */
export async function runCodexAppServerProbe(
  profile: HarnessProfileConfig,
  options: {
    env?: NodeJS.ProcessEnv;
    includeModels?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<CodexProbeSessionOutput> {
  const baseEnv = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CODEX_PROBE_TIMEOUT_MS;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-probe-"));
  const codexHome = resolveCodexHomeDir(profile, baseEnv);
  const tomlHints = readCodexConfigTomlHints(codexHome);

  const command = resolveEffectiveCommand(profile);
  const args = buildProbeArgs(profile);
  const extraEnv: Record<string, string> = {
    CODEX_HOME: codexHome,
    ...(profile.env ?? {}),
  };
  const childEnv = sanitizeChildEnv(baseEnv, extraEnv, profile.passEnv);

  const rpc = new CodexAppServerRpcClient({
    command,
    args,
    cwd: profile.cwd?.trim() || tempDir,
    env: childEnv,
    handshakeTimeoutMs: timeoutMs,
    onServerRequest: (id, method) => {
      rpc.respondError(id, -32003, `Read-only probe denied request: ${method}`);
    },
  });

  const onAbort = () => {
    void rpc.terminate();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    options.signal?.throwIfAborted();
    await rpc.start();

    let accountInfo: ReturnType<typeof classifyCodexAccountRead> = {
      kind: "unknown",
      authStatus: "unknown",
    };
    try {
      const accountRes = await rpc.request(
        "account/read",
        { refreshToken: false },
        timeoutMs,
      );
      accountInfo = classifyCodexAccountRead(accountRes);
    } catch {
      // Older Codex versions or custom mocks may not implement account/read.
    }

    const models: HarnessModelOption[] = [];
    if (options.includeModels !== false) {
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
        options.signal?.throwIfAborted();
        const res = asRecord(
          await rpc.request(
            "model/list",
            {
              limit: MODEL_PAGE_LIMIT,
              includeHidden: false,
              ...(cursor ? { cursor } : {}),
            },
            timeoutMs,
          ),
        );
        const rows = Array.isArray(res?.data) ? res.data : [];
        for (const row of rows) {
          const parsed = parseCodexModelRow(row);
          if (parsed && !seen.has(parsed.id)) {
            seen.add(parsed.id);
            models.push(parsed);
          }
        }
        cursor = nonEmpty(res?.nextCursor);
        if (!cursor) break;
      }
    }

    return {
      authStatus: accountInfo.authStatus,
      authKind: accountInfo.kind,
      authDetail: accountInfo.detail,
      models,
      configuredModel: tomlHints.model,
      configuredEffort: tomlHints.effort,
    };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await rpc.terminate();
    try {
      fs.rmSync(tempDir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
    } catch {
      // Ignore Windows temp directory cleanup lag.
    }
  }
}
