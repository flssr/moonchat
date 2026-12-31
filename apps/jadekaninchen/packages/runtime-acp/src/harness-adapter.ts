import {
  getHarnessBrandMeta,
  resolveEffectiveCommand,
  type AccountConfig,
  type BackgroundLlmMessage,
  type ConversationRuntime,
  type HarnessBrand,
  type HarnessBrandMeta,
  type HarnessErrorCode,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessRemediation,
  type HarnessTestResult,
  type LogEntry,
} from "@jadekaninchen/core";
import { resolveCommandPath } from "./probe/path-search.js";

export interface HarnessProbeContext {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** When true, brands that support live auth RPC (e.g. Codex account/read) may query it. */
  liveAuthCheck?: boolean;
}

export interface HarnessDiscoverOptions {
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export interface BackgroundCompletionParams {
  profile: HarnessProfileConfig;
  messages: BackgroundLlmMessage[];
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

export interface BackgroundCompletionResult {
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface HarnessBrandAdapter {
  readonly brand: HarnessBrand;
  readonly meta: HarnessBrandMeta;

  probe(
    profile: HarnessProfileConfig,
    options?: HarnessProbeContext,
  ): Promise<HarnessProbeReport>;

  discoverModels(
    profile: HarnessProfileConfig,
    options?: HarnessDiscoverOptions,
  ): Promise<HarnessModelDiscoveryResult>;

  testConnection(
    profile: HarnessProfileConfig,
    options?: HarnessDiscoverOptions,
  ): Promise<HarnessTestResult>;

  createRuntime(params: {
    account?: AccountConfig;
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }): ConversationRuntime;

  runBackgroundCompletion(
    params: BackgroundCompletionParams,
  ): Promise<BackgroundCompletionResult>;

  classifyError(rawMessage: string): HarnessHumanError | null;
}

export function resolveProfileCommandInfo(
  profile: HarnessProfileConfig,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {},
): {
  command: string;
  resolvedCommand: string | null;
  commandSource: HarnessProbeReport["commandSource"];
} {
  const override = profile.commandOverride?.trim();
  const command = resolveEffectiveCommand(profile);
  if (!command) {
    return { command: "", resolvedCommand: null, commandSource: "none" };
  }
  const resolved = resolveCommandPath(command, {
    cwd: profile.cwd,
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
  });
  if (!resolved) {
    return { command, resolvedCommand: null, commandSource: "none" };
  }
  return {
    command,
    resolvedCommand: resolved.path,
    commandSource: override ? "override" : resolved.source,
  };
}

export function buildBrandRemediation(
  brand: HarnessBrand,
  summaryKey: string,
  extra: Partial<HarnessRemediation> = {},
): HarnessRemediation {
  const meta = getHarnessBrandMeta(brand);
  return {
    summaryKey,
    ...((extra.installCommand ?? meta.installCommand)
      ? { installCommand: extra.installCommand ?? meta.installCommand }
      : {}),
    ...((extra.loginCommand ?? meta.loginCommand)
      ? { loginCommand: extra.loginCommand ?? meta.loginCommand }
      : {}),
    ...((extra.docsUrl ?? meta.docsUrl)
      ? { docsUrl: extra.docsUrl ?? meta.docsUrl }
      : {}),
  };
}

export function buildBrandHumanError(params: {
  brand: HarnessBrand;
  code: HarnessErrorCode;
  title: string;
  suggestion: string;
  raw: string;
  summaryKey?: string;
  remediation?: HarnessRemediation;
}): HarnessHumanError {
  return {
    category: "harness",
    code: params.code,
    brand: params.brand,
    title: params.title,
    suggestion: params.suggestion,
    remediation:
      params.remediation ??
      (params.summaryKey
        ? buildBrandRemediation(params.brand, params.summaryKey)
        : undefined),
    raw: params.raw,
  };
}

export function buildNotInstalledReport(
  profile: HarnessProfileConfig,
): HarnessProbeReport {
  const meta = getHarnessBrandMeta(profile.brand);
  return {
    brand: profile.brand,
    profileId: profile.id,
    availability: "not_installed",
    resolvedCommand: null,
    commandSource: "none",
    version: null,
    ...(meta.minVersion ? { minVersion: meta.minVersion } : {}),
    authStatus: "unknown",
    remediation: buildBrandRemediation(
      profile.brand,
      `harness.${profile.brand}.not_installed`,
    ),
    checkedAt: new Date().toISOString(),
  };
}
