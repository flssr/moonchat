import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type {
  AccountConfig,
  AccountPublicView,
  AccountSecrets,
  AgentPresetConfig,
  GlobalConfig,
  GroupPolicyConfig,
  HarnessBrand,
  HarnessProfileConfig,
} from "../types.js";
import { readJsonSafe, writeJsonAtomic } from "./atomic-fs.js";
import {
  BUILTIN_HARNESS_BRANDS,
  buildDefaultHarnessProfile,
  DEFAULT_HARNESS_PROFILES,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  HARNESS_BRAND_META,
  isBuiltinHarnessBrand,
  isHarnessBrand,
  resolveEffectiveArgs,
  resolveEffectiveCommand,
} from "./harness-defaults.js";
import {
  ensureDir,
  getAccountPaths,
  getGlobalPaths,
  resolveHomeDir,
} from "./paths.js";

export const DEFAULT_GLOBAL_CONFIG: GlobalConfig = {
  controlHost: "127.0.0.1",
  controlPort: 17890,
  timezone: "Asia/Shanghai",
  language: "",
  defaultApiBase:
    process.env.MONDCHAT_DEFAULT_API_BASE?.trim() || "http://127.0.0.1:8080",
  defaultPresetId: "opencode",
  backlogThresholdMs: 30 * 60 * 1000,
  debounceMs: 3000,
  chunkPauseMs: 400,
};

export const DEFAULT_PRESETS: AgentPresetConfig[] =
  DEFAULT_HARNESS_PROFILES.map((p) => ({
    ...p,
    args: p.args ? [...p.args] : [],
    passEnv: p.passEnv ? [...p.passEnv] : [],
    env: p.env ? { ...p.env } : {},
    ...(p.brandOptions ? { brandOptions: { ...p.brandOptions } } : {}),
  }));

export const DEFAULT_GROUP_POLICY: GroupPolicyConfig = {
  requireMentionOrReply: true,
  allowedRoomIds: [],
  ignoreSenderIds: [],
  maxConsecutiveAutoReplies: 3,
  cooldownMs: 5 * 60 * 1000,
  aiChatEnabled: true,
  aiChatMaxTurns: 8,
  aiChatCooldownMs: 10 * 60 * 1000,
  aiChatMaxPerDay: 60,
};

function sanitizeStringRecord(
  raw: unknown,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmed = key.trim();
    if (!trimmed || value === undefined || value === null) continue;
    out[trimmed] = String(value).trim();
  }
  return out;
}

function sanitizePlainObject(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return { ...(raw as Record<string, unknown>) };
}

export function normalizeProfile(
  input: Partial<HarnessProfileConfig> & { id?: unknown; name?: unknown },
): HarnessProfileConfig {
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id) throw new Error("Harness profile id is required");

  const builtin = isBuiltinHarnessBrand(id);
  let brand: HarnessBrand;
  if (builtin) {
    brand = id;
  } else if (input.brand === undefined) {
    brand = "custom";
  } else if (isHarnessBrand(input.brand)) {
    brand = input.brand;
  } else {
    throw new Error(`Unsupported harness brand: ${String(input.brand)}`);
  }

  const meta = HARNESS_BRAND_META[brand];
  const name =
    typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : builtin
        ? meta.displayName
        : "";
  if (!name) throw new Error("Harness profile name is required");

  let model: string | undefined;
  if (input.model !== undefined) {
    if (typeof input.model !== "string") {
      throw new Error("Harness profile model must be a string");
    }
    const trimmed = input.model.trim();
    if (!trimmed) throw new Error("Harness profile model must not be empty");
    if (/\s/.test(trimmed)) {
      throw new Error("Harness profile model must not contain whitespace");
    }
    model = trimmed;
  }

  let effort: string | undefined;
  if (input.effort !== undefined) {
    if (typeof input.effort !== "string") {
      throw new Error("Harness profile effort must be a string");
    }
    const trimmed = input.effort.trim();
    if (trimmed) effort = trimmed;
  }

  const commandOverride =
    typeof input.commandOverride === "string" && input.commandOverride.trim()
      ? input.commandOverride.trim()
      : undefined;
  const argsOverride = Array.isArray(input.argsOverride)
    ? input.argsOverride.map(String)
    : undefined;
  const brandOptions = sanitizePlainObject(input.brandOptions);

  const draft: HarnessProfileConfig = {
    id,
    brand,
    builtin,
    name,
    description:
      typeof input.description === "string"
        ? input.description
        : builtin
          ? meta.description
          : undefined,
    command:
      typeof input.command === "string" && input.command.trim()
        ? input.command.trim()
        : undefined,
    args: Array.isArray(input.args) ? input.args.map(String) : undefined,
    commandOverride,
    argsOverride,
    model,
    effort,
    brandOptions,
    cwd:
      typeof input.cwd === "string" && input.cwd.trim()
        ? input.cwd.trim()
        : undefined,
    env: sanitizeStringRecord(input.env) ?? {},
    passEnv: Array.isArray(input.passEnv)
      ? input.passEnv.map((v) => String(v).trim()).filter(Boolean)
      : [...meta.defaultPassEnv],
    handshakeTimeoutMs:
      typeof input.handshakeTimeoutMs === "number" &&
      Number.isFinite(input.handshakeTimeoutMs)
        ? Math.max(1_000, Math.round(input.handshakeTimeoutMs))
        : undefined,
    idleTimeoutMs:
      typeof input.idleTimeoutMs === "number" &&
      Number.isFinite(input.idleTimeoutMs)
        ? Math.max(1_000, Math.round(input.idleTimeoutMs))
        : DEFAULT_IDLE_TIMEOUT_MS,
    totalTimeoutMs:
      typeof input.totalTimeoutMs === "number" &&
      Number.isFinite(input.totalTimeoutMs)
        ? Math.max(1_000, Math.round(input.totalTimeoutMs))
        : DEFAULT_TOTAL_TIMEOUT_MS,
    allowInBandFallback: Boolean(input.allowInBandFallback),
  };

  const effectiveCommand = resolveEffectiveCommand(draft);
  if (brand === "custom" && !effectiveCommand) {
    throw new Error("Custom harness profile requires a command");
  }
  draft.command = effectiveCommand;
  draft.args = resolveEffectiveArgs(draft);
  return draft;
}

export class ConfigStore {
  readonly homeDir: string;
  private readonly paths: ReturnType<typeof getGlobalPaths>;

  constructor(homeDirOverride?: string) {
    this.homeDir = resolveHomeDir(homeDirOverride);
    this.paths = getGlobalPaths(this.homeDir);
    ensureDir(this.homeDir);
    ensureDir(this.paths.accountsDir);
    this.ensureDefaults();
  }

  private ensureDefaults(): void {
    if (!fs.existsSync(this.paths.configFile)) {
      writeJsonAtomic(this.paths.configFile, DEFAULT_GLOBAL_CONFIG);
    }
    if (!fs.existsSync(this.paths.accountsFile)) {
      writeJsonAtomic(this.paths.accountsFile, []);
    }
    if (!fs.existsSync(this.paths.presetsFile)) {
      writeJsonAtomic(this.paths.presetsFile, DEFAULT_PRESETS);
      return;
    }

    // Idempotently align the four built-in brand profiles without overwriting user edits.
    const rawLoaded = readJsonSafe<unknown[]>(this.paths.presetsFile, []);
    const existing = Array.isArray(rawLoaded) ? rawLoaded : [];
    const aligned: HarnessProfileConfig[] = [];
    const seen = new Set<string>();
    let changed = false;

    for (const item of existing) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        changed = true;
        continue;
      }
      const record = item as Partial<HarnessProfileConfig>;
      try {
        const normalized = normalizeProfile(record);
        if (seen.has(normalized.id)) {
          changed = true;
          continue;
        }
        seen.add(normalized.id);
        aligned.push(normalized);
        if (
          record.brand !== normalized.brand ||
          record.builtin !== normalized.builtin
        ) {
          changed = true;
        }
      } catch {
        // Drop malformed entries rather than breaking startup.
        changed = true;
      }
    }

    for (const brand of BUILTIN_HARNESS_BRANDS) {
      if (!seen.has(brand)) {
        aligned.push(buildDefaultHarnessProfile(brand));
        seen.add(brand);
        changed = true;
      }
    }

    if (changed) {
      writeJsonAtomic(this.paths.presetsFile, aligned);
    }
  }

  getGlobalConfig(): GlobalConfig {
    const loaded = readJsonSafe<Partial<GlobalConfig>>(
      this.paths.configFile,
      {},
    );
    return { ...DEFAULT_GLOBAL_CONFIG, ...loaded };
  }

  updateGlobalConfig(patch: Partial<GlobalConfig>): GlobalConfig {
    const next = { ...this.getGlobalConfig(), ...patch };
    writeJsonAtomic(this.paths.configFile, next);
    return next;
  }

  listPresets(): HarnessProfileConfig[] {
    return readJsonSafe<HarnessProfileConfig[]>(
      this.paths.presetsFile,
      DEFAULT_PRESETS,
    );
  }

  getPreset(id: string): HarnessProfileConfig | undefined {
    return this.listPresets().find((p) => p.id === id);
  }

  upsertPreset(
    preset: Partial<HarnessProfileConfig> & { id: string; name: string },
  ): HarnessProfileConfig {
    const normalized = normalizeProfile(preset);
    const presets = this.listPresets();
    const idx = presets.findIndex((p) => p.id === normalized.id);
    if (idx >= 0) {
      presets[idx] = normalized;
    } else {
      presets.push(normalized);
    }
    writeJsonAtomic(this.paths.presetsFile, presets);
    return normalized;
  }

  resetPreset(id: string): HarnessProfileConfig {
    if (!isBuiltinHarnessBrand(id)) {
      throw new Error(`Only built-in harness profiles can be reset: ${id}`);
    }
    const fresh = buildDefaultHarnessProfile(id);
    const presets = this.listPresets();
    const idx = presets.findIndex((p) => p.id === id);
    if (idx >= 0) {
      presets[idx] = fresh;
    } else {
      presets.push(fresh);
    }
    writeJsonAtomic(this.paths.presetsFile, presets);
    return fresh;
  }

  deletePreset(id: string): boolean {
    const presets = this.listPresets();
    const target = presets.find((p) => p.id === id);
    if (!target) return false;
    if (target.builtin || isBuiltinHarnessBrand(target.id)) {
      throw new Error(
        `Built-in harness profile "${id}" cannot be deleted; use reset instead`,
      );
    }
    const next = presets.filter((p) => p.id !== id);
    writeJsonAtomic(this.paths.presetsFile, next);
    return true;
  }

  listAccounts(): AccountConfig[] {
    return readJsonSafe<AccountConfig[]>(this.paths.accountsFile, []);
  }

  getAccount(id: string): AccountConfig | undefined {
    return this.listAccounts().find((a) => a.id === id);
  }

  listAccountPublicViews(): AccountPublicView[] {
    const presetsById = new Map(this.listPresets().map((p) => [p.id, p]));
    return this.listAccounts().map((acc) =>
      this.toPublicView(acc, presetsById.get(acc.presetId)),
    );
  }

  toPublicView(
    acc: AccountConfig,
    resolvedPreset?: HarnessProfileConfig,
  ): AccountPublicView {
    const secrets = this.readSecrets(acc.id);
    const preset = resolvedPreset ?? this.getPreset(acc.presetId);
    return {
      ...acc,
      hasAccountKey: Boolean(secrets?.accountKey?.trim()),
      harnessBrand: preset?.brand,
    };
  }

  addAccount(input: {
    id?: string;
    label: string;
    apiBase?: string;
    presetId?: string;
    accountKey: string;
    enabled?: boolean;
    persona?: string;
    groupPolicy?: Partial<GroupPolicyConfig>;
    debounceMs?: number;
    chunkPauseMs?: number;
  }): AccountPublicView {
    if (!input.label?.trim()) throw new Error("Account label is required");
    if (!input.accountKey?.trim()) throw new Error("account_key is required");
    const globalCfg = this.getGlobalConfig();
    const now = new Date().toISOString();
    const id = input.id?.trim() || `acc_${randomUUID().slice(0, 8)}`;

    const accounts = this.listAccounts();
    if (accounts.some((a) => a.id === id)) {
      throw new Error(`Account ID already exists: ${id}`);
    }

    const record: AccountConfig = {
      id,
      label: input.label.trim(),
      apiBase: (input.apiBase?.trim() || globalCfg.defaultApiBase).replace(
        /\/+$/,
        "",
      ),
      presetId: input.presetId?.trim() || globalCfg.defaultPresetId,
      enabled: input.enabled ?? true,
      persona: input.persona,
      groupPolicy: {
        ...DEFAULT_GROUP_POLICY,
        ...(input.groupPolicy ?? {}),
      },
      debounceMs: input.debounceMs,
      chunkPauseMs: input.chunkPauseMs,
      createdAt: now,
      updatedAt: now,
    };

    accounts.push(record);
    writeJsonAtomic(this.paths.accountsFile, accounts);
    this.writeSecrets(id, {
      accountKey: input.accountKey.trim(),
    });
    return this.toPublicView(record);
  }

  updateAccount(
    id: string,
    patch: {
      label?: string;
      apiBase?: string;
      presetId?: string;
      enabled?: boolean;
      persona?: string;
      groupPolicy?: Partial<GroupPolicyConfig>;
      accountKey?: string;
      debounceMs?: number;
      chunkPauseMs?: number;
    },
  ): AccountPublicView {
    const accounts = this.listAccounts();
    const idx = accounts.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error(`Account not found: ${id}`);
    const prev = accounts[idx];
    const next: AccountConfig = {
      ...prev,
      label: patch.label !== undefined ? patch.label.trim() : prev.label,
      apiBase:
        patch.apiBase !== undefined
          ? patch.apiBase.trim().replace(/\/+$/, "")
          : prev.apiBase,
      presetId:
        patch.presetId !== undefined ? patch.presetId.trim() : prev.presetId,
      enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled,
      persona: patch.persona !== undefined ? patch.persona : prev.persona,
      debounceMs:
        patch.debounceMs !== undefined ? patch.debounceMs : prev.debounceMs,
      chunkPauseMs:
        patch.chunkPauseMs !== undefined
          ? patch.chunkPauseMs
          : prev.chunkPauseMs,
      groupPolicy: patch.groupPolicy
        ? { ...prev.groupPolicy, ...patch.groupPolicy }
        : prev.groupPolicy,
      updatedAt: new Date().toISOString(),
    };
    accounts[idx] = next;
    writeJsonAtomic(this.paths.accountsFile, accounts);

    if (patch.accountKey !== undefined) {
      const prevSecrets = this.readSecrets(id) ?? { accountKey: "" };
      this.writeSecrets(id, {
        accountKey: patch.accountKey.trim() || prevSecrets.accountKey,
      });
    }

    return this.toPublicView(next);
  }

  /**
   * Restores a complete prior AccountConfig snapshot (and optional secrets) so a
   * failed multi-field update rolls back atomically including cleared optional fields.
   */
  restoreAccount(
    snapshot: AccountConfig,
    secrets?: AccountSecrets | null,
  ): void {
    const accounts = this.listAccounts();
    const idx = accounts.findIndex((a) => a.id === snapshot.id);
    if (idx < 0) return;
    accounts[idx] = {
      ...snapshot,
      groupPolicy: { ...snapshot.groupPolicy },
    };
    writeJsonAtomic(this.paths.accountsFile, accounts);
    if (secrets) {
      this.writeSecrets(snapshot.id, secrets);
    }
  }

  deleteAccount(id: string): boolean {
    const accounts = this.listAccounts();
    const next = accounts.filter((a) => a.id !== id);
    if (next.length === accounts.length) return false;
    writeJsonAtomic(this.paths.accountsFile, next);
    return true;
  }

  writeSecrets(accountId: string, secrets: AccountSecrets): void {
    const accPaths = getAccountPaths(this.homeDir, accountId);
    ensureDir(accPaths.root);
    // 0o600 on POSIX; secrets never logged or serialized into accounts.json.
    writeJsonAtomic(accPaths.secretsFile, secrets, 0o600);
  }

  readSecrets(accountId: string): AccountSecrets | null {
    const accPaths = getAccountPaths(this.homeDir, accountId);
    return readJsonSafe<AccountSecrets | null>(accPaths.secretsFile, null);
  }
}
