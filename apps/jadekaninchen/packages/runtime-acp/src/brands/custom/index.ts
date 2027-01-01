import {
  getHarnessBrandMeta,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
  type HarnessModelOption,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessTestResult,
} from "@jadekaninchen/core";
import {
  buildBrandHumanError,
  buildNotInstalledReport,
  resolveProfileCommandInfo,
  type HarnessBrandAdapter,
  type HarnessDiscoverOptions,
  type HarnessProbeContext,
  type BackgroundCompletionParams,
} from "../../harness-adapter.js";
import { probeCliVersion } from "../../probe/version-probe.js";
import { AcpAgentAdapter } from "../../transport/acp/acp-adapter.js";
import { runDisposableAcpCompletion } from "../../transport/acp/acp-background-completion.js";
import { runDisposableAcpSessionProbe } from "../../transport/acp/acp-session-probe.js";

export class CustomHarnessAdapter implements HarnessBrandAdapter {
  readonly brand = "custom" as const;
  readonly meta = getHarnessBrandMeta("custom");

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
    return {
      brand: this.brand,
      profileId: profile.id,
      availability: "unverified",
      resolvedCommand: resolved.resolvedCommand,
      commandSource: resolved.commandSource,
      version,
      authStatus: "unknown",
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
          "Custom ACP command was not found on PATH or at the configured path.",
        cachedAt,
      };
    }

    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
        signal: options.signal,
      });
      const models: HarnessModelOption[] = (
        probe.modelOption?.entries ?? []
      ).map((entry) => ({
        id: entry.value,
        displayName: entry.name || entry.value,
        ...(entry.description ? { description: entry.description } : {}),
        ...(probe.modelOption?.currentValue === entry.value
          ? { isDefault: true }
          : {}),
      }));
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
        error: this.classifyError("ENOENT custom ACP command not found")!,
      };
    }

    const version = await probeCliVersion(resolved.resolvedCommand, { env });
    try {
      const probe = await runDisposableAcpSessionProbe({
        profile,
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
            title: "Custom ACP connection test failed",
            suggestion:
              "Verify the custom command path, arguments, and required credentials.",
            raw,
            summaryKey: "harness.custom.failed",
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
      onLog: params.onLog,
    });
  }

  runBackgroundCompletion(params: BackgroundCompletionParams) {
    return runDisposableAcpCompletion(params);
  }

  classifyError(rawMessage: string): HarnessHumanError | null {
    const raw = rawMessage.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    if (lower.includes("enoent") || lower.includes("spawn failed")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_not_installed",
        title: "Custom ACP executable was not found",
        suggestion:
          "Verify that the configured command is on PATH or specify its absolute path.",
        raw,
        summaryKey: "harness.custom.not_installed",
      });
    }

    if (
      lower.includes("does not offer model") ||
      lower.includes("rejected model") ||
      lower.includes("is not offered")
    ) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_model_unavailable",
        title: "Selected model is unavailable in Custom ACP",
        suggestion:
          "Check the model ID offered by your ACP agent or leave the model blank to use its default.",
        raw,
        summaryKey: "harness.custom.model_unavailable",
      });
    }

    if (lower.includes("timeout")) {
      return buildBrandHumanError({
        brand: this.brand,
        code: "harness_turn_timeout",
        title: "Custom ACP response timed out (terminated, not retried)",
        suggestion:
          "Check the custom agent logs, network connectivity, or increase timeout settings.",
        raw,
        summaryKey: "harness.custom.timeout",
      });
    }

    return null;
  }
}
