import type http from "node:http";
import {
  buildDefaultHarnessProfile,
  isBuiltinHarnessBrand,
  isHarnessBrand,
  type AccountManager,
  type ConfigStore,
  type HarnessModelDiscoveryResult,
  type HarnessProbeReport,
  type HarnessProfileConfig,
} from "@jadekaninchen/core";
import type { HarnessRegistry } from "@jadekaninchen/runtime-acp";
import {
  mergeDraftProfile,
  parseProfileBody,
} from "./harness-profile-payload.js";
import {
  HarnessVerificationStore,
  redactHarnessError,
} from "./harness-verification.js";

const PROBE_CACHE_TTL_MS = 15_000;
const MODEL_CACHE_TTL_MS = 5 * 60_000;

export interface HarnessRouteContext {
  req: http.IncomingMessage;
  method: string;
  pathname: string;
  url: URL;
  readJsonBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (status: number, body: unknown) => void;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Isolated Control API router for Harness discovery, probing, model listing,
 * connection testing, profile CRUD, and built-in reset.
 */
export class HarnessRouteController {
  private readonly store: ConfigStore;
  private readonly accountManager: AccountManager;
  private readonly registry: HarnessRegistry;
  private readonly verifications: HarnessVerificationStore;
  private readonly probeCache = new Map<
    string,
    CacheEntry<HarnessProbeReport>
  >();
  private readonly inFlightProbes = new Map<
    string,
    Promise<HarnessProbeReport>
  >();
  private readonly modelCache = new Map<
    string,
    CacheEntry<HarnessModelDiscoveryResult>
  >();
  private readonly inFlightModels = new Map<
    string,
    Promise<HarnessModelDiscoveryResult>
  >();

  constructor(options: {
    store: ConfigStore;
    accountManager: AccountManager;
    registry: HarnessRegistry;
  }) {
    this.store = options.store;
    this.accountManager = options.accountManager;
    this.registry = options.registry;
    this.verifications = new HarnessVerificationStore(options.store.homeDir);
  }

  invalidateProfile(profileId: string): void {
    this.probeCache.delete(profileId);
    this.modelCache.delete(profileId);
  }

  private async probeOne(
    profile: HarnessProfileConfig,
    options: { refresh?: boolean; liveAuthCheck?: boolean } = {},
  ): Promise<HarnessProbeReport> {
    const overlay = (report: HarnessProbeReport): HarnessProbeReport =>
      this.verifications.apply(profile.id, profile, report);
    const now = Date.now();
    if (!options.refresh) {
      const cached = this.probeCache.get(profile.id);
      if (cached && cached.expiresAt > now) {
        return overlay(cached.value);
      }
    }

    const existing = this.inFlightProbes.get(profile.id);
    if (existing) return overlay(await existing);

    const promise = this.registry
      .probeProfile(profile, { liveAuthCheck: options.liveAuthCheck })
      .then((report) => {
        this.probeCache.set(profile.id, {
          value: report,
          expiresAt: Date.now() + PROBE_CACHE_TTL_MS,
        });
        return report;
      })
      .finally(() => {
        this.inFlightProbes.delete(profile.id);
      });

    this.inFlightProbes.set(profile.id, promise);
    return overlay(await promise);
  }

  private async discoverModelsFor(
    profile: HarnessProfileConfig,
    options: { refresh?: boolean; hasDraft?: boolean },
  ): Promise<HarnessModelDiscoveryResult> {
    if (options.hasDraft) {
      return this.registry.discoverModels(profile);
    }

    const now = Date.now();
    if (!options.refresh) {
      const cached = this.modelCache.get(profile.id);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
    }

    const existing = this.inFlightModels.get(profile.id);
    if (existing) return existing;

    const promise = this.registry
      .discoverModels(profile)
      .then((result) => {
        if (result.models.length > 0 || !result.warning) {
          this.modelCache.set(profile.id, {
            value: result,
            expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
          });
        }
        return result;
      })
      .finally(() => {
        this.inFlightModels.delete(profile.id);
      });

    this.inFlightModels.set(profile.id, promise);
    return promise;
  }

  private resolveTargetProfile(
    profileId: string,
    draft: unknown,
  ): HarnessProfileConfig {
    const stored = this.store.getPreset(profileId);
    if (stored) {
      return mergeDraftProfile(stored, draft);
    }
    if (isBuiltinHarnessBrand(profileId)) {
      return mergeDraftProfile(buildDefaultHarnessProfile(profileId), draft);
    }
    if (draft && typeof draft === "object" && !Array.isArray(draft)) {
      const patch = draft as Record<string, unknown>;
      const brand = isHarnessBrand(patch.brand) ? patch.brand : "custom";
      const base: HarnessProfileConfig = {
        id: profileId,
        brand,
        builtin: false,
        name: typeof patch.name === "string" ? patch.name : profileId,
        command: typeof patch.command === "string" ? patch.command : "",
        args: Array.isArray(patch.args) ? patch.args.map(String) : [],
      };
      return mergeDraftProfile(base, draft);
    }
    throw new Error(`Harness profile not found: ${profileId}`);
  }

  private async reloadBoundRunningAccounts(
    profile: HarnessProfileConfig,
  ): Promise<{
    reloadedAccounts: string[];
    reloadFailedAccounts: Array<{ accountId: string; error: string }>;
  }> {
    const reloadedAccounts: string[] = [];
    const reloadFailedAccounts: Array<{ accountId: string; error: string }> =
      [];
    for (const acc of this.store.listAccounts()) {
      if (acc.presetId !== profile.id) continue;
      const status = this.accountManager.getAccountStatus(acc.id);
      if (!status?.running) continue;
      try {
        await this.accountManager.reloadAccountRuntime(acc.id, profile);
        reloadedAccounts.push(acc.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reloadFailedAccounts.push({ accountId: acc.id, error: message });
        this.accountManager.log({
          level: "warn",
          accountId: acc.id,
          scope: "harness",
          message: `Failed to hot-reload runtime after profile update (${profile.id}): ${message}`,
        });
      }
    }
    return { reloadedAccounts, reloadFailedAccounts };
  }

  async handle(ctx: HarnessRouteContext): Promise<boolean> {
    const { method, pathname, url, req, readJsonBody, json } = ctx;

    if (method === "GET" && pathname === "/api/harnesses") {
      const refresh =
        url.searchParams.get("refresh") === "1" ||
        url.searchParams.get("refresh") === "true";
      const profiles = this.store.listPresets();
      const probeEntries = await Promise.all(
        profiles.map(
          async (p) => [p.id, await this.probeOne(p, { refresh })] as const,
        ),
      );
      json(200, {
        brands: this.registry.listBrandMetas(),
        profiles,
        probes: Object.fromEntries(probeEntries),
      });
      return true;
    }

    if (method === "POST" && pathname === "/api/harnesses/probe") {
      const body = await readJsonBody(req);
      const allProfiles = this.store.listPresets();
      const requestedIds = Array.isArray(body.profileIds)
        ? new Set(body.profileIds.map(String))
        : null;
      const requestedBrand =
        typeof body.brand === "string" && isHarnessBrand(body.brand)
          ? body.brand
          : null;
      const liveAuthCheck = Boolean(body.liveAuthCheck);

      const targets = allProfiles.filter((profile) => {
        if (requestedIds && !requestedIds.has(profile.id)) return false;
        if (requestedBrand && profile.brand !== requestedBrand) return false;
        return true;
      });

      const entries = await Promise.all(
        targets.map(
          async (profile) =>
            [
              profile.id,
              await this.probeOne(profile, { refresh: true, liveAuthCheck }),
            ] as const,
        ),
      );
      json(200, { probes: Object.fromEntries(entries) });
      return true;
    }

    if (pathname === "/api/presets" || pathname === "/api/harnesses/profiles") {
      if (method === "GET") {
        const profiles = this.store.listPresets();
        json(200, { presets: profiles, profiles });
        return true;
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        const existingId = typeof body.id === "string" ? body.id.trim() : "";
        const existing = existingId
          ? this.store.getPreset(existingId)
          : undefined;
        const parsed = parseProfileBody(body, existing);
        const saved = this.store.upsertPreset(parsed);
        this.invalidateProfile(saved.id);
        const { reloadedAccounts, reloadFailedAccounts } =
          await this.reloadBoundRunningAccounts(saved);
        json(200, {
          preset: saved,
          profile: saved,
          reloadedAccounts,
          reloadFailedAccounts,
        });
        return true;
      }
    }

    const deleteMatch =
      pathname.match(/^\/api\/presets\/([^/]+)$/) ??
      pathname.match(/^\/api\/harnesses\/profiles\/([^/]+)$/);
    if (deleteMatch && method === "DELETE") {
      const id = decodeURIComponent(deleteMatch[1]);
      const deleted = this.store.deletePreset(id);
      if (deleted) {
        this.invalidateProfile(id);
        this.verifications.delete(id);
      }
      json(deleted ? 200 : 404, { ok: deleted });
      return true;
    }

    const actionMatch = pathname.match(
      /^\/api\/harnesses\/([^/]+)\/(models|test|reset)$/,
    );
    if (actionMatch && method === "POST") {
      const profileId = decodeURIComponent(actionMatch[1]);
      const action = actionMatch[2];

      if (action === "models") {
        const body = await readJsonBody(req);
        const hasDraft = Boolean(
          body.draft &&
            typeof body.draft === "object" &&
            !Array.isArray(body.draft),
        );
        const profile = this.resolveTargetProfile(profileId, body.draft);
        const result = await this.discoverModelsFor(profile, {
          refresh: Boolean(body.refresh),
          hasDraft,
        });
        json(200, result);
        return true;
      }

      if (action === "test") {
        const body = await readJsonBody(req);
        const profile = this.resolveTargetProfile(profileId, body.draft);
        const checkedAt = new Date().toISOString();
        const result = await this.registry.testConnection(profile);
        const withTime = { ...result, checkedAt };
        this.verifications.record(profile.id, profile, withTime, checkedAt);
        this.invalidateProfile(profile.id);
        const response = result.error
          ? { ...withTime, error: redactHarnessError(result.error, profile) }
          : withTime;
        json(200, response);
        return true;
      }

      if (action === "reset") {
        const profile = this.store.resetPreset(profileId);
        this.invalidateProfile(profileId);
        this.verifications.delete(profileId);
        const { reloadedAccounts, reloadFailedAccounts } =
          await this.reloadBoundRunningAccounts(profile);
        json(200, {
          profile,
          preset: profile,
          reloadedAccounts,
          reloadFailedAccounts,
        });
        return true;
      }
    }

    return false;
  }
}
