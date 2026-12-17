/**
 * Pure model for the S8 preset list + drawer: ACP / Direct-LLM grouping, usage
 * counts derived from accounts, draft <-> preset conversion, env parsing and
 * required-field validation. No DOM, no React.
 */

import type { DictKey } from "../locale/index.js";
import type { AccountItem, PresetItem } from "../types.js";
import {
  cancelSecretReplace,
  emptySecret,
  isSecretReplaceDirty,
  type SecretDraft,
} from "./account-detail-model.ts";

export type PresetType = "acp" | "direct-llm";

export interface PresetDraft {
  id: string;
  name: string;
  type: PresetType;
  description: string;
  // ACP fields
  command: string;
  args: string;
  acpModel: string;
  cwd: string;
  passEnv: string;
  extraEnv: string;
  idleTimeoutMs: number;
  totalTimeoutMs: number;
  allowInBandFallback: boolean;
  // Direct-LLM fields
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  /** Write-only replacement, mirroring the S7 credential state machine. */
  apiKey: SecretDraft;
  timeoutMs: number;
}

export const EMPTY_PRESET_DRAFT: PresetDraft = {
  id: "",
  name: "",
  type: "acp",
  description: "",
  command: "",
  args: "",
  acpModel: "",
  cwd: "",
  passEnv: "",
  extraEnv: "",
  idleTimeoutMs: 45_000,
  totalTimeoutMs: 180_000,
  allowInBandFallback: false,
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  apiKeyEnv: "JADEKANINCHEN_LLM_API_KEY",
  apiKey: emptySecret(),
  timeoutMs: 45_000,
};

export function emptyPresetDraft(type: PresetType = "acp"): PresetDraft {
  return { ...EMPTY_PRESET_DRAFT, type, apiKey: emptySecret() };
}

export function presetToDraft(preset: PresetItem): PresetDraft {
  if (preset.type === "acp") {
    return {
      ...emptyPresetDraft("acp"),
      id: preset.id,
      name: preset.name,
      description: preset.description ?? "",
      command: preset.command,
      args: (preset.args ?? []).join(" "),
      acpModel: preset.model ?? "",
      cwd: preset.cwd ?? "",
      passEnv: (preset.passEnv ?? []).join(", "),
      extraEnv: Object.entries(preset.env ?? {})
        .map(([key, value]) => `${key}=${value}`)
        .join("\n"),
      idleTimeoutMs: preset.idleTimeoutMs ?? 45_000,
      totalTimeoutMs: preset.totalTimeoutMs ?? 180_000,
      allowInBandFallback: Boolean(preset.allowInBandFallback),
    };
  }
  return {
    ...emptyPresetDraft("direct-llm"),
    id: preset.id,
    name: preset.name,
    description: preset.description ?? "",
    baseUrl: preset.baseUrl,
    model: preset.model,
    apiKeyEnv: preset.apiKeyEnv ?? "JADEKANINCHEN_LLM_API_KEY",
    timeoutMs: preset.timeoutMs ?? 45_000,
  };
}

/** A copy opens as a new preset with a free id; the API key is never copied. */
export function copyPresetDraft(
  preset: PresetItem,
  existingIds: readonly string[],
): PresetDraft {
  const baseId = `${preset.id}-copy`;
  let id = baseId;
  let counter = 2;
  while (existingIds.includes(id)) {
    id = `${baseId}-${counter}`;
    counter += 1;
  }
  return {
    ...presetToDraft(preset),
    id,
    name: `${preset.name} (copy)`,
    apiKey: cancelSecretReplace(),
  };
}

/* ── Grouping and usage ──────────────────────────────────────────────────── */

export interface PresetGroup {
  type: PresetType;
  titleKey: DictKey;
  descKey: DictKey;
}

export const PRESET_GROUPS: readonly PresetGroup[] = [
  { type: "acp", titleKey: "presetGroupAcp", descKey: "presetGroupAcpDesc" },
  {
    type: "direct-llm",
    titleKey: "presetGroupDirectLlm",
    descKey: "presetGroupDirectLlmDesc",
  },
];

export function groupPresets(
  presets: readonly PresetItem[],
): Record<PresetType, PresetItem[]> {
  return {
    acp: presets.filter((preset) => preset.type === "acp"),
    "direct-llm": presets.filter((preset) => preset.type === "direct-llm"),
  };
}

export function countPresetUsage(
  accounts: readonly AccountItem[],
): Record<string, number> {
  const usage: Record<string, number> = {};
  for (const account of accounts) {
    const id = account.presetId?.trim();
    if (!id) continue;
    usage[id] = (usage[id] ?? 0) + 1;
  }
  return usage;
}

export function presetUsageCount(
  accounts: readonly AccountItem[],
  presetId: string,
): number {
  return accounts.filter((account) => account.presetId === presetId).length;
}

/* ── Parsing helpers ─────────────────────────────────────────────────────── */

export function parseEnvLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

export function parsePassEnv(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,，\s]+/)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  ];
}

export function parseArgs(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

export function presetCommandLine(preset: PresetItem): string {
  if (preset.type === "acp") {
    return [preset.command, ...(preset.args ?? [])].join(" ").trim();
  }
  return `${preset.baseUrl} · ${preset.model}`;
}

/* ── Validation ──────────────────────────────────────────────────────────── */

export type PresetField = "id" | "name" | "command" | "baseUrl" | "model";

export interface PresetFieldError {
  field: PresetField;
  messageKey: DictKey;
}

/**
 * Required fields in visual order. A field belonging to the other preset type
 * never satisfies the selected type: an ACP draft with only a Base URL still
 * fails `command`, and a Direct-LLM draft with only a command still fails its
 * endpoint fields.
 */
export function presetErrors(draft: PresetDraft): PresetFieldError[] {
  const errors: PresetFieldError[] = [];
  if (!draft.id.trim()) errors.push({ field: "id", messageKey: "presetErrId" });
  if (!draft.name.trim())
    errors.push({ field: "name", messageKey: "presetErrName" });
  if (draft.type === "acp") {
    if (!draft.command.trim()) {
      errors.push({ field: "command", messageKey: "presetErrCommand" });
    }
  } else {
    if (!draft.baseUrl.trim()) {
      errors.push({ field: "baseUrl", messageKey: "presetErrBaseUrl" });
    }
    if (!draft.model.trim()) {
      errors.push({ field: "model", messageKey: "presetErrModel" });
    }
  }
  return errors;
}

export function buildPresetPayload(
  draft: PresetDraft,
): Record<string, unknown> {
  const base = {
    id: draft.id.trim(),
    name: draft.name.trim(),
    type: draft.type,
    description: draft.description.trim() || undefined,
  };
  if (draft.type === "acp") {
    return {
      ...base,
      command: draft.command.trim(),
      args: parseArgs(draft.args),
      ...(draft.acpModel.trim() ? { model: draft.acpModel.trim() } : {}),
      cwd: draft.cwd.trim() || undefined,
      passEnv: parsePassEnv(draft.passEnv),
      env: parseEnvLines(draft.extraEnv),
      idleTimeoutMs: Number(draft.idleTimeoutMs) || 45_000,
      totalTimeoutMs: Number(draft.totalTimeoutMs) || 180_000,
      allowInBandFallback: draft.allowInBandFallback,
    };
  }
  return {
    ...base,
    baseUrl: draft.baseUrl.trim(),
    model: draft.model.trim(),
    apiKeyEnv: draft.apiKeyEnv.trim() || "JADEKANINCHEN_LLM_API_KEY",
    ...(draft.apiKey.replacing && draft.apiKey.value.trim()
      ? { apiKey: draft.apiKey.value.trim() }
      : {}),
    timeoutMs: Number(draft.timeoutMs) || 45_000,
  };
}

/* ── Dirty comparison ────────────────────────────────────────────────────── */

function text(value: string): string {
  return value.trim();
}

function sameStringSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  const a = [...left].sort();
  const b = [...right].sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameEnv(left: string, right: string): boolean {
  return (
    JSON.stringify(parseEnvLines(left)) === JSON.stringify(parseEnvLines(right))
  );
}

export function presetDraftDirty(
  draft: PresetDraft,
  baseline: PresetDraft,
): boolean {
  return (
    text(draft.id) !== text(baseline.id) ||
    text(draft.name) !== text(baseline.name) ||
    draft.type !== baseline.type ||
    text(draft.description) !== text(baseline.description) ||
    (draft.type === "acp" &&
      (text(draft.command) !== text(baseline.command) ||
        !sameStringSet(parseArgs(draft.args), parseArgs(baseline.args)) ||
        text(draft.acpModel) !== text(baseline.acpModel) ||
        text(draft.cwd) !== text(baseline.cwd) ||
        !sameStringSet(
          parsePassEnv(draft.passEnv),
          parsePassEnv(baseline.passEnv),
        ) ||
        !sameEnv(draft.extraEnv, baseline.extraEnv) ||
        Number(draft.idleTimeoutMs) !== Number(baseline.idleTimeoutMs) ||
        Number(draft.totalTimeoutMs) !== Number(baseline.totalTimeoutMs) ||
        draft.allowInBandFallback !== baseline.allowInBandFallback)) ||
    (draft.type === "direct-llm" &&
      (text(draft.baseUrl) !== text(baseline.baseUrl) ||
        text(draft.model) !== text(baseline.model) ||
        text(draft.apiKeyEnv) !== text(baseline.apiKeyEnv) ||
        Number(draft.timeoutMs) !== Number(baseline.timeoutMs))) ||
    isSecretReplaceDirty(draft.apiKey)
  );
}
