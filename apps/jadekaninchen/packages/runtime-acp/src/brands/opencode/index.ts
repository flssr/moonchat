import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getHarnessBrandMeta,
  type HarnessAuthStatus,
  type HarnessEffortOption,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
  type HarnessModelOption,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessTestResult,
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
import { readEnvValue, resolveUserHomeDir } from "../../probe/path-search.js";
import {
  compareSemver,
  hasNonEmptyEnvVar,
  isNonEmptyFile,
  probeCliVersion,
  runShortCliCommand,
} from "../../probe/version-probe.js";
import { AcpAgentAdapter } from "../../transport/acp/acp-adapter.js";
import { runDisposableAcpCompletion } from "../../transport/acp/acp-background-completion.js";
import { runDisposableAcpSessionProbe } from "../../transport/acp/acp-session-probe.js";
import { parseOpenCodeModelListing } from "./model-listing.js";

const OPENCODE_PROVIDER_ENV_KEYS = [
  "OPENCODE_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "OLLAMA_HOST",
] as const;

const OPENCODE_EXTRA_ENV = { OPENCODE_CLIENT: "acp" };

function resolveOpenCodeAuthFile(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const xdgData = readEnvValue(env, "XDG_DATA_HOME")?.trim();
  if (xdgData) return pathApi.join(xdgData, "opencode", "auth.json");
  const home = resolveUserHomeDir(env, platform) ?? os.homedir();
  return pathApi.join(home, ".local", "share", "opencode", "auth.json");
}

function findOpenCodeConfiguredProviderFile(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const xdgConfig = readEnvValue(env, "XDG_CONFIG_HOME")?.trim();
  const home = resolveUserHomeDir(env, platform) ?? os.homedir();
  const configDir = xdgConfig
    ? pathApi.join(xdgConfig, "opencode")
    : pathApi.join(home, ".config", "opencode");
  for (const filename of ["opencode.jsonc", "opencode.json"]) {
    const candidate = pathApi.join(configDir, filename);
    try {
      const st = fs.statSync(candidate);
      if (!st.isFile() || st.size === 0 || st.size > 256 * 1024) continue;
      const content = fs.readFileSync(candidate, "utf8");
      if (/"providers?"\s*:\s*\{/.test(content)) {
        return candidate;
      }
    } catch {
      // Missing or unreadable config file is non-fatal.
    }
  }
  return null;
}

function checkOpenCodeAuth(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { status: HarnessAuthStatus; detail?: string } {
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, ...(profile.env ?? {}) };
  const foundKey = hasNonEmptyEnvVar(effectiveEnv, OPENCODE_PROVIDER_ENV_KEYS);
  if (foundKey) {
    return { status: "authenticated", detail: `Detected ${foundKey}` };
  }
  const authPath = resolveOpenCodeAuthFile(env, platform);
  if (isNonEmptyFile(authPath)) {
    return {
      status: "authenticated",
      detail: `Detected credentials in ${authPath}`,
    };
  }
  const configPath = findOpenCodeConfiguredProviderFile(env, platform);
  if (configPath) {
    return {
      status: "authenticated",
      detail: `Detected OpenCode provider config in ${configPath}`,
    };
  }
  return {
    status: "unauthenticated",
    detail:
      "No provider API key or OpenCode auth.json detected; run `opencode auth login` or pass a provider key.",
  };
}

export class OpenCodeHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "opencode" as const;
  readonly meta = getHarnessBrandMeta("opencode");

  async probe(
    profile: HarnessProfileConfig,
    options: HarnessProbeContext = {},
  ): Promise<HarnessProbeReport> {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const resolved = resolveProfileCommandInfo(profile, { env, platform });
    if (!resolved.resolvedCommand) {
      return buildNotInstalledReport(profile);
    }

    const version = await probeCliVersion(resolved.resolvedCommand, { env });
    const minVersion = this.meta.minVersion;
    if (version && minVersion && compareSemver(version, minVersion) < 0) {
      return {
        brand: this.brand,
        profileId: profile.id,
        availability: "outdated",
        resolvedCommand: resolved.resolvedCommand,
        commandSource: resolved.commandSource,
        version,
        minVersion,
        authStatus: "unknown",
        remediation: buildBrandRemediation(
          this.brand,
          "harness.opencode.outdated",
        ),
        checkedAt: new Date().toISOString(),
      };
    }

    const auth = checkOpenCodeAuth(profile, env, platform);
    const availability =
      auth.status === "unauthenticated" ? "needs_auth" : "unverified";
    return {
      brand: this.brand,
      profileId: profile.id,
      availability,
      resolvedCommand: resolved.resolvedCommand,
      commandSource: resolved.commandSource,
      version,
      ...(minVersion ? { minVersion } : {}),
      authStatus: auth.status,
      authDetail: auth.detail,
      ...(availability === "needs_auth"
        ? {
            remediation: buildBrandRemediation(
              this.brand,
              "harness.opencode.needs_auth",
            ),
          }
        : {}),
      checkedAt: new Date().toISOString(),
    };
  }

  async discoverModels(
    profile: HarnessProfileConfig,
    options: HarnessDiscoverOptions = {},
  ): Promise<HarnessModelDiscoveryResult> {
    const env = options.env ?? process.env;
    const resolved = resolveProfileCommandInfo(profile, { env });
    const cachedAt = new Date().toISOString();

    if (!resolved.resolvedCommand) {
      return {
        models: [],
        source: "none",
        warning: "OpenCode CLI is not installed or not found on PATH.",
        cachedAt,
      };
    }

    // 1.x fast path: `opencode models --verbose` avoids spawning a full ACP session.
    const cliEnv: NodeJS.ProcessEnv = { ...env, ...(profile.env ?? {}) };
    const cliRes = await runShortCliCommand(
      resolved.resolvedCommand,
      ["models", "--verbose"],
      { env: cliEnv, timeoutMs: 8_000, signal: options.signal },
    );
    if (cliRes.ok) {
      const parsed = parseOpenCodeModelListing(cliRes.stdout);
      if (parsed.length > 0) {
        return { models: parsed, source: "cli", cachedAt };
      }
    }

    // Fallback for OpenCode 2.x or custom wrappers: disposable isolated ACP session probe.
    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
        extraEnv: OPENCODE_EXTRA_ENV,
        signal: options.signal,
      });
      const efforts: HarnessEffortOption[] = (
        probe.effortOption?.entries ?? []
      ).map((entry) => ({
        value: entry.value,
        label: entry.name || entry.value,
        ...(entry.description ? { description: entry.description } : {}),
      }));
      const defaultEffort = probe.effortOption?.currentValue;
      const models: HarnessModelOption[] = (
        probe.modelOption?.entries ?? []
      ).map((entry) => {
        const slash = entry.value.indexOf("/");
        return {
          id: entry.value,
          displayName: entry.name || entry.value,
          ...(slash > 0 ? { provider: entry.value.slice(0, slash) } : {}),
          ...(entry.description ? { description: entry.description } : {}),
          ...(probe.modelOption?.currentValue === entry.value
            ? { isDefault: true }
            : {}),
          ...(efforts.length > 0 ? { efforts } : {}),
          ...(defaultEffort ? { defaultEffort } : {}),
        };
      });
      return {
        models,
        source: "session",
        defaultModel: probe.modelOption?.currentValue,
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
    const resolved = resolveProfileCommandInfo(profile, { env });
    if (!resolved.resolvedCommand) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: null,
        version: null,
        error: this.classifyError("ENOENT opencode not found")!,
      };
    }

    const version = await probeCliVersion(resolved.resolvedCommand, { env });
    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
        extraEnv: OPENCODE_EXTRA_ENV,
        validateWireModel: profile.model?.trim() || undefined,
        signal: options.signal,
      });
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: resolved.resolvedCommand,
        version: version ?? probe.agentInfo?.version ?? null,
        resolvedModel:
          probe.resolvedModel ?? probe.modelOption?.currentValue ?? undefined,
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: resolved.resolvedCommand,
        version,
        error:
          this.classifyError(raw) ??
          buildBrandHumanError({
            brand: this.brand,
            code: "harness_failed",
            title: "OpenCode connection test failed",
            suggestion:
              "Verify OpenCode installation, provider API key, or run `opencode auth login`.",
            raw,
            summaryKey: "harness.opencode.failed",
          }),
      };
    }
  }

  createRuntime(params: {
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<import("@jadekaninchen/core").LogEntry, "ts">) => void;
  }) {
    return new AcpAgentAdapter({
      preset: params.profile,
      dialect: { extraEnv: OPENCODE_EXTRA_ENV },
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableAcpCompletion({
      ...params,
      extraEnv: OPENCODE_EXTRA_ENV,
    });
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    if (
      lower.includes("enoent") ||
      (lower.includes("not found") && lower.includes("opencode"))
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "OpenCode CLI is not installed",
        suggestion:
          "Install OpenCode (`npm install -g opencode-ai`) or configure its executable path in the OpenCode harness settings.",
        raw,
        summaryKey: "harness.opencode.not_installed",
      });
    }

    if (
      lower.includes("provider.quota") ||
      lower.includes("provider.rate-limit") ||
      lower.includes("rate limit") ||
      lower.includes("quota") ||
      lower.includes("429")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_quota_or_rate_limit",
        title: "OpenCode model provider rate limit or quota exceeded",
        suggestion:
          "The configured model provider returned a quota or rate-limit error. Wait before retrying or switch to another model/provider.",
        raw,
        summaryKey: "harness.opencode.quota",
      });
    }

    if (
      lower.includes("api key") ||
      lower.includes("unauthorized") ||
      lower.includes("authentication") ||
      lower.includes("provider.auth") ||
      lower.includes("no provider")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "OpenCode is missing provider credentials",
        suggestion:
          "Run `opencode auth login` or pass your provider API key (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY, DEEPSEEK_API_KEY) in OpenCode passEnv.",
        raw,
        summaryKey: "harness.opencode.needs_auth",
      });
    }

    if (
      lower.includes("does not offer model") ||
      lower.includes("rejected model") ||
      lower.includes("model not found") ||
      lower.includes("is not offered")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Selected model is unavailable in OpenCode",
        suggestion:
          "Refresh the model list in OpenCode settings and choose an available `provider/model` ID.",
        raw,
        summaryKey: "harness.opencode.model_unavailable",
      });
    }

    if (lower.includes("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "OpenCode response timed out (terminated, not retried)",
        suggestion:
          "Check provider network connectivity and API key status, or switch to a faster model.",
        raw,
        summaryKey: "harness.opencode.timeout",
      });
    }

    return null;
  }
}
