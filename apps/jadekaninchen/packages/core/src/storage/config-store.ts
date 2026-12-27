import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type {
  AccountConfig,
  AccountPublicView,
  AccountSecrets,
  AgentPresetConfig,
  GlobalConfig,
  GroupPolicyConfig,
} from "../types.js";
import { readJsonSafe, writeJsonAtomic } from "./atomic-fs.js";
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
  defaultPresetId: "opencode-acp",
  backlogThresholdMs: 30 * 60 * 1000,
  debounceMs: 3000,
  chunkPauseMs: 400,
};

export const DEFAULT_PRESETS: AgentPresetConfig[] = [
  {
    id: "opencode-acp",
    name: "OpenCode (ACP)",
    type: "acp",
    description:
      "Open-source native ACP agent supporting DeepSeek / OpenAI / Anthropic / Gemini / Ollama",
    command: "opencode",
    args: ["acp"],
    env: {},
    passEnv: [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GEMINI_API_KEY",
      "DEEPSEEK_API_KEY",
      "OPENROUTER_API_KEY",
      "OLLAMA_HOST",
    ],
    idleTimeoutMs: 45_000,
    totalTimeoutMs: 180_000,
    allowInBandFallback: false,
  },
  {
    id: "antigravity-acp",
    name: "Antigravity (ACP)",
    type: "acp",
    description:
      "Google Antigravity agent via `agy acp` (sign in with `agy login` first)",
    command: "agy",
    args: ["acp"],
    env: {},
    passEnv: [],
    idleTimeoutMs: 45_000,
    totalTimeoutMs: 180_000,
    allowInBandFallback: false,
  },
  {
    id: "codex-acp",
    name: "Codex (ACP)",
    type: "acp",
    description:
      "OpenAI Codex via the codex-acp adapter (sign in with `codex login`; install @agentclientprotocol/codex-acp)",
    command: "codex-acp",
    args: [],
    env: {},
    passEnv: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"],
    idleTimeoutMs: 45_000,
    totalTimeoutMs: 180_000,
    allowInBandFallback: false,
  },
  {
    id: "dsh-acp",
    name: "DeepSeek Harness (ACP)",
    type: "acp",
    description: "DeepSeek Harness ACP profile via `dsh --profile acp`",
    command: "dsh",
    args: ["--profile", "acp"],
    env: {},
    passEnv: ["DEEPSEEK_API_KEY", "DSH_HOME"],
    idleTimeoutMs: 45_000,
    totalTimeoutMs: 180_000,
    allowInBandFallback: false,
  },
];

export const DEFAULT_GROUP_POLICY: GroupPolicyConfig = {
  requireMentionOrReply: true,
  allowedRoomIds: [],
  ignoreSenderIds: [],
  maxConsecutiveAutoReplies: 3,
  cooldownMs: 5 * 60 * 1000,
};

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

  listPresets(): AgentPresetConfig[] {
    return readJsonSafe<AgentPresetConfig[]>(
      this.paths.presetsFile,
      DEFAULT_PRESETS,
    );
  }

  getPreset(id: string): AgentPresetConfig | undefined {
    return this.listPresets().find((p) => p.id === id);
  }

  upsertPreset(preset: AgentPresetConfig): AgentPresetConfig {
    if (!preset.id?.trim()) throw new Error("Preset id is required");
    if (!preset.name?.trim()) throw new Error("Preset name is required");
    if (preset.type !== "acp") {
      throw new Error("Only ACP presets are supported");
    }
    let normalized = preset;
    if (preset.model !== undefined) {
      if (typeof preset.model !== "string") {
        throw new Error("ACP preset model must be a string");
      }
      const model = preset.model.trim();
      if (!model) throw new Error("ACP preset model must not be empty");
      if (/\s/.test(model))
        throw new Error("ACP preset model must not contain whitespace");
      normalized = { ...preset, model };
    }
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

  deletePreset(id: string): boolean {
    const presets = this.listPresets();
    const next = presets.filter((p) => p.id !== id);
    if (next.length === presets.length) return false;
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
    return this.listAccounts().map((acc) => this.toPublicView(acc));
  }

  toPublicView(acc: AccountConfig): AccountPublicView {
    const secrets = this.readSecrets(acc.id);
    return {
      ...acc,
      hasAccountKey: Boolean(secrets?.accountKey?.trim()),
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
