import path from "node:path";
import {
  getHarnessBrandMeta,
  type HarnessAuthStatus,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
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
import {
  hasNonEmptyEnvVar,
  isNonEmptyFile,
  probeCliVersion,
} from "../../probe/version-probe.js";
import { CodexAppServerAdapter } from "../../transport/codex-app-server/codex-adapter.js";
import { runDisposableCodexCompletion } from "../../transport/codex-app-server/codex-background-completion.js";
import {
  readCodexConfigTomlHints,
  resolveCodexHomeDir,
  runCodexAppServerProbe,
} from "../../transport/codex-app-server/codex-probe.js";

const CODEX_API_KEY_ENV_NAMES = ["OPENAI_API_KEY", "CODEX_API_KEY"] as const;

function checkCodexStaticAuth(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { status: HarnessAuthStatus; detail?: string } {
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, ...(profile.env ?? {}) };
  const foundKey = hasNonEmptyEnvVar(effectiveEnv, CODEX_API_KEY_ENV_NAMES);
  if (foundKey) {
    return { status: "authenticated", detail: `Detected ${foundKey}` };
  }
  const codexHome = resolveCodexHomeDir(profile, env, platform);
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const authPath = pathApi.join(codexHome, "auth.json");
  if (isNonEmptyFile(authPath)) {
    return {
      status: "authenticated",
      detail: `Detected credentials in ${authPath}`,
    };
  }
  const hints = readCodexConfigTomlHints(codexHome);
  if (hints.provider && hints.provider.toLowerCase() !== "openai") {
    return {
      status: "authenticated",
      detail: `Custom provider "${hints.provider}" configured in config.toml`,
    };
  }
  return {
    status: "unauthenticated",
    detail: "No ~/.codex/auth.json or OPENAI_API_KEY found; run `codex login`.",
  };
}

export class CodexHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "codex" as const;
  readonly meta = getHarnessBrandMeta("codex");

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
    let auth = checkCodexStaticAuth(profile, env, platform);

    if (options.liveAuthCheck) {
      try {
        const live = await runCodexAppServerProbe(profile, {
          env,
          includeModels: false,
          timeoutMs: 8_000,
        });
        if (live.authStatus !== "unknown") {
          auth = {
            status: live.authStatus,
            detail: live.authDetail ?? auth.detail,
          };
        }
      } catch {
        // Keep static auth classification when short-lived RPC probe fails.
      }
    }

    const availability =
      auth.status === "unauthenticated" ? "needs_auth" : "unverified";
    return {
      brand: this.brand,
      profileId: profile.id,
      availability,
      resolvedCommand: resolved.resolvedCommand,
      commandSource: resolved.commandSource,
      version,
      authStatus: auth.status,
      authDetail: auth.detail,
      ...(availability === "needs_auth"
        ? {
            remediation: buildBrandRemediation(
              this.brand,
              "harness.codex.needs_auth",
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
    const cachedAt = new Date().toISOString();
    const resolved = resolveProfileCommandInfo(profile, { env });
    const codexHome = resolveCodexHomeDir(profile, env);
    const hints = readCodexConfigTomlHints(codexHome);

    if (!resolved.resolvedCommand) {
      return {
        models: [],
        source: hints.model ? "config" : "none",
        defaultModel: hints.model,
        warning: "Codex CLI (`codex`) is not installed or not found on PATH.",
        cachedAt,
      };
    }

    try {
      const probe = await runCodexAppServerProbe(profile, {
        env,
        includeModels: true,
        signal: options.signal,
      });
      const defaultModel =
        probe.configuredModel ??
        probe.models.find((m) => m.isDefault)?.id ??
        hints.model;
      const defaultListed =
        Boolean(defaultModel) &&
        probe.models.some((m) => m.id === defaultModel);
      const models = defaultListed
        ? probe.models.map((m) => ({ ...m, isDefault: m.id === defaultModel }))
        : probe.models;
      return {
        models,
        source: "session",
        defaultModel,
        ...(probe.authStatus === "unauthenticated"
          ? { warning: "Codex is not signed in; run `codex login`." }
          : {}),
        cachedAt,
      };
    } catch (err) {
      return {
        models: [],
        source: hints.model ? "config" : "none",
        defaultModel: hints.model,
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
        error: this.classifyError("ENOENT codex not found")!,
      };
    }

    const version = await probeCliVersion(resolved.resolvedCommand, { env });
    try {
      const probe = await runCodexAppServerProbe(profile, {
        env,
        includeModels: true,
        signal: options.signal,
      });
      if (probe.authStatus === "unauthenticated") {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          resolvedCommand: resolved.resolvedCommand,
          version,
          error: this.classifyError(
            probe.authDetail || "Codex account is not signed in",
          )!,
        };
      }

      const requestedModel = profile.model?.trim();
      if (
        requestedModel &&
        probe.models.length > 0 &&
        !probe.models.some((m) => m.id === requestedModel)
      ) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          resolvedCommand: resolved.resolvedCommand,
          version,
          error: this.classifyError(
            `Codex does not offer model "${requestedModel}"`,
          )!,
        };
      }

      const resolvedModel =
        requestedModel ||
        probe.configuredModel ||
        probe.models.find((m) => m.isDefault)?.id ||
        probe.models[0]?.id;

      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: resolved.resolvedCommand,
        version,
        resolvedModel,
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
            title: "Codex app-server connection test failed",
            suggestion:
              "Verify that `codex` CLI is up to date and signed in with `codex login`.",
            raw,
            summaryKey: "harness.codex.failed",
          }),
      };
    }
  }

  createRuntime(params: {
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<import("@jadekaninchen/core").LogEntry, "ts">) => void;
  }) {
    return new CodexAppServerAdapter({
      profile: params.profile,
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableCodexCompletion(params);
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    if (
      lower.includes("enoent") ||
      (lower.includes("not found") && lower.includes("codex"))
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "Codex CLI is not installed",
        suggestion:
          "Install OpenAI Codex CLI (`npm install -g @openai/codex`) or set its path in Codex harness settings.",
        raw,
        summaryKey: "harness.codex.not_installed",
      });
    }

    if (
      lower.includes("not signed in") ||
      lower.includes("codex login") ||
      lower.includes("unauthorized") ||
      lower.includes("authentication") ||
      lower.includes("invalid api key") ||
      lower.includes("missing openai_api_key")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "Codex is not signed in",
        suggestion:
          "Run `codex login` in a terminal, or configure `OPENAI_API_KEY` / `CODEX_API_KEY` in Codex settings.",
        raw,
        summaryKey: "harness.codex.needs_auth",
      });
    }

    if (
      lower.includes("rate limit") ||
      lower.includes("usage limit") ||
      lower.includes("quota") ||
      lower.includes("429")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_quota_or_rate_limit",
        title: "Codex quota or rate limit reached",
        suggestion:
          "Your OpenAI / ChatGPT Codex usage limit was reached. Wait for reset or switch to another model.",
        raw,
        summaryKey: "harness.codex.quota",
      });
    }

    if (
      lower.includes("does not offer model") ||
      lower.includes("model not found") ||
      lower.includes("unsupported model") ||
      lower.includes("does not support")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Selected model is unavailable in Codex",
        suggestion:
          "Refresh the model list in Codex settings and select a supported model (e.g. `gpt-5.3-codex`).",
        raw,
        summaryKey: "harness.codex.model_unavailable",
      });
    }

    if (lower.includes("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "Codex response timed out (terminated, not retried)",
        suggestion:
          "Check network connectivity and OpenAI API status, or reduce reasoning effort / choose a faster model.",
        raw,
        summaryKey: "harness.codex.timeout",
      });
    }

    return null;
  }
}
