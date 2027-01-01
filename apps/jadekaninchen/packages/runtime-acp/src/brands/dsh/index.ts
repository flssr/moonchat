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
import {
  compareSemver,
  hasNonEmptyEnvVar,
  isNonEmptyFile,
  probeCliVersion,
} from "../../probe/version-probe.js";
import { AcpAgentAdapter } from "../../transport/acp/acp-adapter.js";
import { runDisposableAcpCompletion } from "../../transport/acp/acp-background-completion.js";
import { runDisposableAcpSessionProbe } from "../../transport/acp/acp-session-probe.js";
import {
  createDshIsolatedPatchArgs,
  formatDshModelFriendlyId,
  mapDshEffortFromWire,
  mapDshEffortToWire,
  readDshConfiguredModelHint,
  resolveDshHomeDir,
  resolveDshWireModel,
} from "./dialect.js";

const DSH_SCRUB_ENV_KEYS = ["DSH_PERMISSION_MODE"] as const;

function checkDshAuth(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): { status: HarnessAuthStatus; detail?: string } {
  const effectiveEnv: NodeJS.ProcessEnv = { ...env, ...(profile.env ?? {}) };
  const foundKey = hasNonEmptyEnvVar(effectiveEnv, ["DEEPSEEK_API_KEY"]);
  if (foundKey) {
    return { status: "authenticated", detail: `Detected ${foundKey}` };
  }
  const dshHome = resolveDshHomeDir(profile, env, platform);
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  for (const name of [".credentials.yaml", ".env", "cordis.patch.yml"]) {
    const candidate = pathApi.join(dshHome, name);
    if (isNonEmptyFile(candidate)) {
      return {
        status: "authenticated",
        detail: `Detected DSH configuration in ${candidate}`,
      };
    }
  }
  return {
    status: "unauthenticated",
    detail:
      "No DEEPSEEK_API_KEY or $DSH_HOME credentials detected; run `dsh web` to sign in.",
  };
}

function buildDshExtraEnv(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const explicitHome =
    typeof profile.brandOptions?.dshHome === "string" &&
    profile.brandOptions.dshHome.trim()
      ? profile.brandOptions.dshHome.trim()
      : undefined;
  return explicitHome
    ? { DSH_HOME: explicitHome }
    : env.DSH_HOME
      ? { DSH_HOME: env.DSH_HOME }
      : {};
}

export class DshHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "dsh" as const;
  readonly meta = getHarnessBrandMeta("dsh");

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
        remediation: buildBrandRemediation(this.brand, "harness.dsh.outdated"),
        checkedAt: new Date().toISOString(),
      };
    }

    const auth = checkDshAuth(profile, env, platform);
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
              "harness.dsh.needs_auth",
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
    const dshHome = resolveDshHomeDir(profile, env);
    const configuredHint = readDshConfiguredModelHint(dshHome);

    if (!resolved.resolvedCommand) {
      return {
        models: [],
        source: "none",
        defaultModel: configuredHint,
        warning:
          "DeepSeek Harness (`dsh`) is not installed or not found on PATH.",
        cachedAt,
      };
    }

    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
        prepareTempDir: (tempDir) => ({
          extraArgs: createDshIsolatedPatchArgs(tempDir),
        }),
        extraEnv: buildDshExtraEnv(profile, env),
        scrubEnvKeys: DSH_SCRUB_ENV_KEYS,
        signal: options.signal,
      });

      const efforts: HarnessEffortOption[] = (
        probe.effortOption?.entries ?? []
      ).map((entry) => mapDshEffortFromWire(entry.value));
      const defaultEffort =
        probe.effortOption?.currentValue !== undefined
          ? mapDshEffortFromWire(probe.effortOption.currentValue).value
          : undefined;

      const currentFriendly = probe.modelOption?.currentValue
        ? formatDshModelFriendlyId(probe.modelOption.currentValue).id
        : configuredHint;

      const models: HarnessModelOption[] = (
        probe.modelOption?.entries ?? []
      ).map((entry) => {
        const friendly = formatDshModelFriendlyId(entry.value);
        return {
          id: friendly.id,
          displayName: friendly.displayName,
          ...(friendly.provider ? { provider: friendly.provider } : {}),
          ...(entry.description ? { description: entry.description } : {}),
          ...(currentFriendly === friendly.id ? { isDefault: true } : {}),
          ...(efforts.length > 0 ? { efforts } : {}),
          ...(defaultEffort ? { defaultEffort } : {}),
        };
      });

      return {
        models,
        source: "session",
        defaultModel: currentFriendly,
        cachedAt,
      };
    } catch (err) {
      return {
        models: [],
        source: configuredHint ? "config" : "none",
        defaultModel: configuredHint,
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
        error: this.classifyError("ENOENT dsh not found")!,
      };
    }

    const version = await probeCliVersion(resolved.resolvedCommand, { env });
    try {
      // First open session to obtain offered JSON tuples if we need to map a friendly model id.
      const requestedModel = profile.model?.trim();
      const probe = await runDisposableAcpSessionProbe({
        profile,
        prepareTempDir: (tempDir) => ({
          extraArgs: createDshIsolatedPatchArgs(tempDir),
        }),
        extraEnv: buildDshExtraEnv(profile, env),
        scrubEnvKeys: DSH_SCRUB_ENV_KEYS,
        signal: options.signal,
      });

      let resolvedModel = probe.modelOption?.currentValue
        ? formatDshModelFriendlyId(probe.modelOption.currentValue).id
        : undefined;

      if (requestedModel) {
        const wireModel = resolveDshWireModel(
          requestedModel,
          probe.modelOption?.entries ?? [],
        );
        const validated = await runDisposableAcpSessionProbe({
          profile,
          prepareTempDir: (tempDir) => ({
            extraArgs: createDshIsolatedPatchArgs(tempDir),
          }),
          extraEnv: buildDshExtraEnv(profile, env),
          scrubEnvKeys: DSH_SCRUB_ENV_KEYS,
          validateWireModel: wireModel,
          signal: options.signal,
        });
        resolvedModel = validated.resolvedModel
          ? formatDshModelFriendlyId(validated.resolvedModel).id
          : formatDshModelFriendlyId(wireModel).id;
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
            title: "DeepSeek Harness connection test failed",
            suggestion:
              "Verify DSH installation and credentials (`dsh web` or DEEPSEEK_API_KEY).",
            raw,
            summaryKey: "harness.dsh.failed",
          }),
      };
    }
  }

  createRuntime(params: {
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<import("@jadekaninchen/core").LogEntry, "ts">) => void;
  }) {
    const extraEnv = buildDshExtraEnv(params.profile, process.env);
    return new AcpAgentAdapter({
      preset: params.profile,
      dialect: {
        extraEnv,
        scrubEnvKeys: DSH_SCRUB_ENV_KEYS,
        resolveWireModel: (requested, _effort, entries) =>
          resolveDshWireModel(requested, entries),
        resolveWireEffort: mapDshEffortToWire,
      },
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableAcpCompletion({
      ...params,
      prepareTempDir: (tempDir) => ({
        extraArgs: createDshIsolatedPatchArgs(tempDir),
      }),
      extraEnv: buildDshExtraEnv(params.profile, process.env),
      scrubEnvKeys: DSH_SCRUB_ENV_KEYS,
      dialect: {
        resolveWireModel: (requested, _effort, entries) =>
          resolveDshWireModel(requested, entries),
        resolveWireEffort: mapDshEffortToWire,
      },
    });
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    if (
      lower.includes("enoent") ||
      (lower.includes("not found") && lower.includes("dsh"))
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "DeepSeek Harness (`dsh`) is not installed",
        suggestion:
          "Install DeepSeek Harness or set the path to `dsh.cmd` / `dsh` in DeepSeek Harness settings.",
        raw,
        summaryKey: "harness.dsh.not_installed",
      });
    }

    if (
      /no api key for provider route|deepseek_api_key|api key.*missing|unauthorized|authentication required|invalid api key|not signed in/i.test(
        raw,
      )
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_auth_required",
        title: "DeepSeek Harness is missing authentication",
        suggestion:
          "Run `dsh web` to sign in or configure `DEEPSEEK_API_KEY` in the DeepSeek Harness settings.",
        raw,
        summaryKey: "harness.dsh.needs_auth",
      });
    }

    if (
      /mcp-client\([^()\n]+\): initial connection or tool synchronization failed/i.test(
        raw,
      )
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_failed",
        title: "DeepSeek Harness failed to synchronize MCP tools",
        suggestion:
          "Check `$DSH_HOME` MCP configuration and ensure no conflicting external MCP server blocks startup.",
        raw,
        summaryKey: "harness.dsh.mcp_sync_failed",
      });
    }

    if (
      lower.includes("does not offer model") ||
      lower.includes("rejected model") ||
      lower.includes("is not offered") ||
      lower.includes("deepseek-v4-flash")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Selected model is unavailable or retired in DeepSeek Harness",
        suggestion:
          "Refresh the DeepSeek Harness model list and pick a currently offered model (e.g. `deepseek-official/deepseek-flash`).",
        raw,
        summaryKey: "harness.dsh.model_unavailable",
      });
    }

    if (lower.includes("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "DeepSeek Harness response timed out (terminated, not retried)",
        suggestion:
          "Check network connectivity and DeepSeek API status, or try a faster model.",
        raw,
        summaryKey: "harness.dsh.timeout",
      });
    }

    return null;
  }
}
