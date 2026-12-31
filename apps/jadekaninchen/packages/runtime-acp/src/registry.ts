import {
  HARNESS_BRAND_META_LIST,
  type AccountConfig,
  type ConversationRuntime,
  type HarnessBrand,
  type HarnessBrandMeta,
  type HarnessHumanError,
  type HarnessModelDiscoveryResult,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessTestResult,
  type LogEntry,
} from "@jadekaninchen/core";
import { AntigravityHarnessAdapter } from "./brands/antigravity/index.js";
import { ClaudeHarnessAdapter } from "./brands/claude/index.js";
import { CodexHarnessAdapter } from "./brands/codex/index.js";
import { CustomHarnessAdapter } from "./brands/custom/index.js";
import { DshHarnessAdapter } from "./brands/dsh/index.js";
import { OpenCodeHarnessAdapter } from "./brands/opencode/index.js";
import type {
  BackgroundCompletionParams,
  BackgroundCompletionResult,
  HarnessBrandAdapter,
  HarnessDiscoverOptions,
  HarnessProbeContext,
} from "./harness-adapter.js";

export class HarnessRegistry {
  private readonly adapters: ReadonlyMap<HarnessBrand, HarnessBrandAdapter>;

  constructor(adapters?: readonly HarnessBrandAdapter[]) {
    const list = adapters ?? [
      new OpenCodeHarnessAdapter(),
      new DshHarnessAdapter(),
      new CodexHarnessAdapter(),
      new ClaudeHarnessAdapter(),
      new AntigravityHarnessAdapter(),
      new CustomHarnessAdapter(),
    ];
    this.adapters = new Map(list.map((adapter) => [adapter.brand, adapter]));
  }

  getAdapter(brand: HarnessBrand): HarnessBrandAdapter {
    const adapter = this.adapters.get(brand);
    if (!adapter) {
      throw new Error(`Unsupported harness brand: ${brand}`);
    }
    return adapter;
  }

  listBrandMetas(): readonly HarnessBrandMeta[] {
    return HARNESS_BRAND_META_LIST;
  }

  createRuntime(params: {
    account?: AccountConfig;
    profile: HarnessProfileConfig;
    onLog?: (entry: Omit<LogEntry, "ts">) => void;
  }): ConversationRuntime {
    return this.getAdapter(params.profile.brand).createRuntime(params);
  }

  runBackgroundCompletion(
    params: BackgroundCompletionParams,
  ): Promise<BackgroundCompletionResult> {
    return this.getAdapter(params.profile.brand).runBackgroundCompletion(
      params,
    );
  }

  probeProfile(
    profile: HarnessProfileConfig,
    options?: HarnessProbeContext,
  ): Promise<HarnessProbeReport> {
    return this.getAdapter(profile.brand).probe(profile, options);
  }

  async probeAll(
    profiles: readonly HarnessProfileConfig[],
    options?: HarnessProbeContext,
  ): Promise<Record<string, HarnessProbeReport>> {
    const entries = await Promise.all(
      profiles.map(async (profile) => {
        try {
          const report = await this.probeProfile(profile, options);
          return [profile.id, report] as const;
        } catch (err) {
          const report: HarnessProbeReport = {
            brand: profile.brand,
            profileId: profile.id,
            availability: "error",
            resolvedCommand: null,
            commandSource: "none",
            version: null,
            authStatus: "unknown",
            authDetail: err instanceof Error ? err.message : String(err),
            checkedAt: new Date().toISOString(),
          };
          return [profile.id, report] as const;
        }
      }),
    );
    return Object.fromEntries(entries);
  }

  discoverModels(
    profile: HarnessProfileConfig,
    options?: HarnessDiscoverOptions,
  ): Promise<HarnessModelDiscoveryResult> {
    return this.getAdapter(profile.brand).discoverModels(profile, options);
  }

  testConnection(
    profile: HarnessProfileConfig,
    options?: HarnessDiscoverOptions,
  ): Promise<HarnessTestResult> {
    return this.getAdapter(profile.brand).testConnection(profile, options);
  }

  classifyError(
    brand: HarnessBrand,
    rawMessage: string,
  ): HarnessHumanError | null {
    return this.getAdapter(brand).classifyError(rawMessage);
  }
}

export const defaultHarnessRegistry = new HarnessRegistry();

export function getHarnessAdapter(brand: HarnessBrand): HarnessBrandAdapter {
  return defaultHarnessRegistry.getAdapter(brand);
}

export function createHarnessRuntime(params: {
  account?: AccountConfig;
  profile: HarnessProfileConfig;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}): ConversationRuntime {
  return defaultHarnessRegistry.createRuntime(params);
}

export function probeAllHarnesses(
  profiles: readonly HarnessProfileConfig[],
  options?: HarnessProbeContext,
): Promise<Record<string, HarnessProbeReport>> {
  return defaultHarnessRegistry.probeAll(profiles, options);
}
