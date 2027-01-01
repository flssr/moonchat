import os from "node:os";
import path from "node:path";
import {
  getHarnessBrandMeta,
  type HarnessAuthStatus,
  type HarnessEffortOption,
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
import { readEnvValue, resolveUserHomeDir } from "../../probe/path-search.js";
import {
  compareSemver,
  isNonEmptyFile,
  probeCliVersion,
} from "../../probe/version-probe.js";
import { AcpAgentAdapter } from "../../transport/acp/acp-adapter.js";
import { runDisposableAcpCompletion } from "../../transport/acp/acp-background-completion.js";
import { runDisposableAcpSessionProbe } from "../../transport/acp/acp-session-probe.js";
import {
  collapseAntigravityModelFamilies,
  isAntigravityPlaceholderModel,
  resolveAntigravityWireModel,
} from "./model-families.js";

/** Mandatory on Windows so background probes/sessions never pop an updater window. */
export const ANTIGRAVITY_EXTRA_ENV: Record<string, string> = {
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
};

function checkAntigravityLocalAuth(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { status: HarnessAuthStatus; detail?: string } {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const home = resolveUserHomeDir(env, platform) ?? os.homedir();
  const appData =
    readEnvValue(env, "APPDATA")?.trim() ||
    pathApi.join(home, "AppData", "Roaming");
  const localAppData =
    readEnvValue(env, "LOCALAPPDATA")?.trim() ||
    pathApi.join(home, "AppData", "Local");

  const candidates = [
    pathApi.join(home, ".gemini", "oauth_creds.json"),
    pathApi.join(home, ".gemini", "google_accounts.json"),
    pathApi.join(appData, "agy", "auth.json"),
    pathApi.join(appData, "antigravity", "auth.json"),
    pathApi.join(localAppData, "agy", "auth.json"),
  ];
  for (const candidate of candidates) {
    if (isNonEmptyFile(candidate)) {
      return {
        status: "authenticated",
        detail: `Detected local credentials in ${candidate}`,
      };
    }
  }
  return {
    status: "unknown",
    detail:
      "Run connection test to verify Google Antigravity sign-in (`agy login`).",
  };
}

export class AntigravityHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "antigravity" as const;
  readonly meta = getHarnessBrandMeta("antigravity");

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

    const version = await probeCliVersion(resolved.resolvedCommand, {
      env: { ...env, ...ANTIGRAVITY_EXTRA_ENV },
    });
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
          "harness.antigravity.outdated",
        ),
        checkedAt: new Date().toISOString(),
      };
    }

    const auth = checkAntigravityLocalAuth(env, platform);
    return {
      brand: this.brand,
      profileId: profile.id,
      availability:
        auth.status === "unauthenticated" ? "needs_auth" : "unverified",
      resolvedCommand: resolved.resolvedCommand,
      commandSource: resolved.commandSource,
      version,
      ...(minVersion ? { minVersion } : {}),
      authStatus: auth.status,
      authDetail: auth.detail,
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
    if (!resolved.resolvedCommand) {
      return {
        models: [],
        source: "none",
        warning:
          "Antigravity CLI (`agy`) is not installed or not found on PATH.",
        cachedAt,
      };
    }

    try {
      // `agy acp --app-data-dir` expects a relative subfolder under ~/.gemini (rejects absolute paths);
      // rely on the disposable probe cwd + AGY_CLI_DISABLE_AUTO_UPDATE instead.
      const probe = await runDisposableAcpSessionProbe({
        profile,
        extraEnv: ANTIGRAVITY_EXTRA_ENV,
        signal: options.signal,
      });

      const collapsed = collapseAntigravityModelFamilies(
        probe.modelOption?.entries ?? [],
        probe.modelOption?.currentValue,
      );
      if (collapsed.models.length === 0) {
        return {
          models: [],
          source: "session",
          warning:
            "Antigravity returned an empty model catalog; sign in with `agy login` and retry.",
          cachedAt,
        };
      }

      const sessionEfforts: HarnessEffortOption[] = (
        probe.effortOption?.entries ?? []
      ).map((entry) => ({
        value: entry.value,
        label: entry.name || entry.value,
        ...(entry.description ? { description: entry.description } : {}),
      }));
      const sessionDefaultEffort = probe.effortOption?.currentValue;
      const models =
        sessionEfforts.length > 0
          ? collapsed.models.map((model) =>
              model.efforts && model.efforts.length > 0
                ? model
                : {
                    ...model,
                    efforts: sessionEfforts,
                    ...(sessionDefaultEffort
                      ? { defaultEffort: sessionDefaultEffort }
                      : {}),
                  },
            )
          : collapsed.models;

      return {
        models,
        source: "session",
        defaultModel: collapsed.defaultFamily,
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
        error: this.classifyError("ENOENT agy not found")!,
      };
    }

    const version = await probeCliVersion(resolved.resolvedCommand, {
      env: { ...env, ...ANTIGRAVITY_EXTRA_ENV },
    });
    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
        extraEnv: ANTIGRAVITY_EXTRA_ENV,
        signal: options.signal,
      });
      const validEntries = (probe.modelOption?.entries ?? []).filter(
        (e) => !isAntigravityPlaceholderModel(e.value),
      );
      if (validEntries.length === 0) {
        return {
          ok: false,
          latencyMs: Date.now() - startedAt,
          resolvedCommand: resolved.resolvedCommand,
          version: version ?? probe.agentInfo?.version ?? null,
          error: this.classifyError(
            "Antigravity returned an empty model list",
          )!,
        };
      }

      const requestedModel = profile.model?.trim();
      let resolvedModel = probe.modelOption?.currentValue;
      if (requestedModel) {
        const wireModel = resolveAntigravityWireModel(
          requestedModel,
          profile.effort,
          validEntries,
        );
        const validated = await runDisposableAcpSessionProbe({
          profile,
          extraEnv: ANTIGRAVITY_EXTRA_ENV,
          validateWireModel: wireModel,
          signal: options.signal,
        });
        resolvedModel = validated.resolvedModel ?? wireModel;
      }

      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        resolvedCommand: resolved.resolvedCommand,
        version: version ?? probe.agentInfo?.version ?? null,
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
            title: "Antigravity connection test failed",
            suggestion:
              "Verify `agy` installation and sign in with `agy login`.",
            raw,
            summaryKey: "harness.antigravity.failed",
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
      dialect: {
        extraEnv: ANTIGRAVITY_EXTRA_ENV,
        resolveWireModel: (requested, effort, entries) =>
          resolveAntigravityWireModel(requested, effort, entries),
        effortEmbeddedInModel: (requested, wireModel) =>
          wireModel !== requested,
      },
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableAcpCompletion({
      ...params,
      extraEnv: ANTIGRAVITY_EXTRA_ENV,
      dialect: {
        resolveWireModel: (requested, effort, entries) =>
          resolveAntigravityWireModel(requested, effort, entries),
        effortEmbeddedInModel: (requested, wireModel) =>
          wireModel !== requested,
      },
    });
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    if (
      lower.includes("enoent") ||
      (lower.includes("not found") &&
        (lower.includes("agy") || lower.includes("antigravity")))
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "Antigravity CLI (`agy`) is not installed",
        suggestion:
          "Install Antigravity CLI or set the path to `agy` in Antigravity harness settings.",
        raw,
        summaryKey: "harness.antigravity.not_installed",
      });
    }

    if (
      lower.includes("verify your account") ||
      lower.includes("verification required") ||
      lower.includes("account verification")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "Google account verification required for Antigravity",
        suggestion:
          "Complete Google account verification in your browser and re-run `agy login`.",
        raw,
        summaryKey: "harness.antigravity.verification_required",
      });
    }

    if (
      raw.includes("-32000") ||
      lower.includes("authentication required") ||
      lower.includes("not authenticated") ||
      lower.includes("api key not valid") ||
      lower.includes("agy login")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "Antigravity requires sign-in",
        suggestion:
          "Run `agy login` in a terminal to sign in to your Google Antigravity account, then retry.",
        raw,
        summaryKey: "harness.antigravity.needs_auth",
      });
    }

    if (
      lower.includes("quota") ||
      lower.includes("usage limit") ||
      lower.includes("rate limit") ||
      lower.includes("resource_exhausted") ||
      lower.includes("429")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_quota_or_rate_limit",
        title: "Antigravity quota or rate limit reached",
        suggestion:
          "Your Antigravity usage quota is exhausted. Wait for quota reset or switch to another model.",
        raw,
        summaryKey: "harness.antigravity.quota",
      });
    }

    if (
      lower.includes("empty model") ||
      lower.includes("model_placeholder_") ||
      lower.includes("does not offer model") ||
      lower.includes("rejected model") ||
      lower.includes("is not offered")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Antigravity model catalog unavailable or model not offered",
        suggestion:
          "Ensure you are signed in (`agy login`), refresh the Antigravity model list, and choose an available model.",
        raw,
        summaryKey: "harness.antigravity.model_unavailable",
      });
    }

    if (lower.includes("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "Antigravity response timed out (terminated, not retried)",
        suggestion:
          "Check network connectivity and Google service reachability, or choose a faster model.",
        raw,
        summaryKey: "harness.antigravity.timeout",
      });
    }

    return null;
  }
}
