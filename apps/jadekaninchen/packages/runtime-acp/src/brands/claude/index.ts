import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getHarnessBrandMeta,
  type HarnessAuthStatus,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
  type HarnessModelOption,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessTestResult,
  type LogEntry,
} from "@jadekaninchen/core";
import {
  buildBrandHumanError,
  buildBrandRemediation,
  buildNotInstalledReport,
  resolveProfileCommandInfo,
  type HarnessBrandAdapter,
  type HarnessDiscoverOptions,
  type HarnessProbeContext,
  type BackgroundCompletionParams,
} from "../../harness-adapter.js";
import {
  compareSemver,
  probeCliVersion,
  runShortCliCommand,
} from "../../probe/version-probe.js";
import { ClaudeStreamJsonAdapter } from "../../transport/claude-stream-json/claude-adapter.js";
import { runDisposableClaudeCompletion } from "../../transport/claude-stream-json/claude-background-completion.js";
import {
  buildClaudeEnv,
  ClaudeProcess,
} from "../../transport/claude-stream-json/claude-process.js";

const PROBE_TIMEOUT_MS = 20_000;

interface ClaudeAuth {
  status: HarnessAuthStatus;
  detail: string;
}

/** Reads only the sign-in method; the account name in the output is never kept. */
async function readClaudeAuth(
  command: string,
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
): Promise<ClaudeAuth> {
  const res = await runShortCliCommand(command, ["auth", "status", "--json"], {
    env: buildClaudeEnv(profile, env),
    timeoutMs: 10_000,
  });
  try {
    const status = JSON.parse(res.stdout) as Record<string, unknown>;
    if (status.loggedIn === true) {
      return {
        status: "authenticated",
        detail: `Detected ${String(status.apiKeySource ?? status.authMethod)}`,
      };
    }
    if (status.loggedIn === false) {
      return {
        status: "unauthenticated",
        detail: "Claude is not signed in and no API key was found.",
      };
    }
  } catch {
    // A CLI without JSON status output leaves the sign-in state unknown.
  }
  return { status: "unknown", detail: "Claude sign-in state is unknown." };
}

export function parseClaudeModels(raw: unknown): HarnessModelOption[] {
  if (!Array.isArray(raw)) return [];
  const entries = raw.filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof entry.value === "string",
  );
  const defaultTarget = entries.find(
    (entry) => entry.value === "default",
  )?.resolvedModel;
  let defaultFound = false;
  return entries
    .filter((entry) => entry.value !== "default")
    .map((entry) => {
      const isDefault =
        !defaultFound &&
        defaultTarget !== undefined &&
        entry.resolvedModel === defaultTarget;
      defaultFound ||= isDefault;
      const efforts = Array.isArray(entry.supportedEffortLevels)
        ? entry.supportedEffortLevels.map(String)
        : [];
      return {
        id: entry.value as string,
        displayName: String(entry.displayName ?? entry.value),
        ...(entry.description
          ? { description: String(entry.description) }
          : {}),
        ...(isDefault ? { isDefault } : {}),
        ...(efforts.length > 0
          ? { efforts: efforts.map((value) => ({ value, label: value })) }
          : {}),
      };
    });
}

/** Starts the CLI far enough to list its models. No prompt is sent, so nothing is billed. */
async function runClaudeHandshake(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<HarnessModelOption[]> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "jk-claude-probe-"));
  const claude = new ClaudeProcess({
    profile,
    cwd,
    env: buildClaudeEnv(profile, env),
  });
  const abort = () => void claude.terminate();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const info = await claude.start(PROBE_TIMEOUT_MS);
    return parseClaudeModels(info.models);
  } finally {
    signal?.removeEventListener("abort", abort);
    await claude.terminate();
    fs.rmSync(cwd, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

export class ClaudeHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "claude" as const;
  readonly meta = getHarnessBrandMeta("claude");

  async probe(
    profile: HarnessProfileConfig,
    options: HarnessProbeContext = {},
  ): Promise<HarnessProbeReport> {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const resolved = resolveProfileCommandInfo(profile, { env, platform });
    if (!resolved.resolvedCommand) return buildNotInstalledReport(profile);

    const minVersion = this.meta.minVersion!;
    const [version, auth] = await Promise.all([
      probeCliVersion(resolved.resolvedCommand, { env }),
      readClaudeAuth(resolved.resolvedCommand, profile, env),
    ]);
    const availability =
      version && compareSemver(version, minVersion) < 0
        ? "outdated"
        : auth.status === "unauthenticated"
          ? "needs_auth"
          : "unverified";
    return {
      brand: this.brand,
      profileId: profile.id,
      availability,
      resolvedCommand: resolved.resolvedCommand,
      commandSource: resolved.commandSource,
      version,
      minVersion,
      authStatus: auth.status,
      authDetail: auth.detail,
      ...(availability === "unverified"
        ? {}
        : {
            remediation: buildBrandRemediation(
              this.brand,
              `harness.claude.${availability}`,
            ),
          }),
      checkedAt: new Date().toISOString(),
    };
  }

  async discoverModels(
    profile: HarnessProfileConfig,
    options: HarnessDiscoverOptions = {},
  ): Promise<HarnessModelDiscoveryResult> {
    const env = options.env ?? process.env;
    const cachedAt = new Date().toISOString();
    if (!resolveProfileCommandInfo(profile, { env }).resolvedCommand) {
      return {
        models: [],
        source: "none",
        warning: "Claude CLI (`claude`) is not installed or not found on PATH.",
        cachedAt,
      };
    }
    try {
      const models = await runClaudeHandshake(profile, env, options.signal);
      return {
        models,
        source: "session",
        defaultModel: models.find((model) => model.isDefault)?.id,
        cachedAt,
      };
    } catch (err) {
      return {
        models: [],
        source: "none",
        warning: err instanceof Error ? err.message : String(err),
        cachedAt,
      };
    }
  }

  async testConnection(
    profile: HarnessProfileConfig,
    options: HarnessDiscoverOptions = {},
  ): Promise<HarnessTestResult> {
    const startedAt = Date.now();
    const env = options.env ?? process.env;
    const command = resolveProfileCommandInfo(profile, { env }).resolvedCommand;
    let version: string | null = null;
    try {
      if (!command) throw new Error("ENOENT claude not found");
      const [cliVersion, auth, models] = await Promise.all([
        probeCliVersion(command, { env }),
        readClaudeAuth(command, profile, env),
        runClaudeHandshake(profile, env, options.signal),
      ]);
      version = cliVersion;
      if (auth.status === "unauthenticated") throw new Error(auth.detail);
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: command,
        version,
        resolvedModel:
          profile.model?.trim() || models.find((model) => model.isDefault)?.id,
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: command,
        version,
        error: this.classifyError(raw) ?? this.failed(raw),
      };
    }
  }

  createRuntime(params: {
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }) {
    return new ClaudeStreamJsonAdapter({
      profile: params.profile,
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableClaudeCompletion(params);
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    const lower = raw.toLowerCase();
    const has = (...needles: string[]) =>
      needles.some((needle) => lower.includes(needle));

    if (has("enoent", "claude not found")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "Claude CLI is not installed",
        suggestion:
          "Install it (`npm install -g @anthropic-ai/claude-code`) or set its path in the Claude Agent harness settings.",
        raw,
        summaryKey: "harness.claude.not_installed",
      });
    }
    if (has("unknown option")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_outdated",
        title: "Claude CLI is too old",
        suggestion: `Update it with \`claude update\`; version ${this.meta.minVersion} or newer is required.`,
        raw,
        summaryKey: "harness.claude.outdated",
      });
    }
    if (
      has(
        "not logged in",
        "not signed in",
        "authentication",
        "invalid api key",
        "invalid x-api-key",
        "oauth_org_not_allowed",
      )
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "Claude has no valid API key or sign-in",
        suggestion:
          "Set `ANTHROPIC_API_KEY`, or run `claude auth login --console` in a terminal.",
        raw,
        summaryKey: "harness.claude.needs_auth",
      });
    }
    if (
      has(
        "rate_limit",
        "rate limit",
        "usage limit",
        "session limit",
        "billing_error",
        "credit balance",
        "429",
      )
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_quota_or_rate_limit",
        title: "Claude usage limit or credit reached",
        suggestion:
          "Wait for the limit to reset, add credit in the Claude Console, or switch to another engine.",
        raw,
        summaryKey: "harness.claude.quota",
      });
    }
    if (has("model_not_found", "issue with the selected model")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Selected model is unavailable in Claude",
        suggestion: "Refresh the model list and choose another model.",
        raw,
        summaryKey: "harness.claude.model_unavailable",
      });
    }
    if (has("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "Claude response timed out (terminated, not retried)",
        suggestion:
          "Check the network connection, lower the effort, or choose a faster model.",
        raw,
        summaryKey: "harness.claude.timeout",
      });
    }
    return lower.startsWith("claude ") ? this.failed(raw) : null;
  }

  private failed(raw: string): HarnessHumanError {
    return buildBrandHumanError({
      brand: this.brand,
      code: "harness_failed",
      title: "Claude failed to start or run",
      suggestion:
        "Check that `claude` starts in a terminal, then test the connection again.",
      raw,
      summaryKey: "harness.claude.failed",
    });
  }
}
