/**
 * Pure model for the four-section account detail page (S7): base + group
 * policy + proactive dirty comparison, the write-only secret replacement state
 * machine, and group number / sender id parsing. No DOM, no React.
 */

import type { DictKey } from "../locale/index.js";
import type {
  AccountItem,
  GroupPolicyConfig,
  ProactiveConfig,
} from "../types.js";

export type DetailAnchor = "base" | "persona" | "policy" | "credentials";

export const DETAIL_ANCHORS: readonly DetailAnchor[] = [
  "base",
  "persona",
  "policy",
  "credentials",
];

export const DETAIL_ANCHOR_IDS: Record<DetailAnchor, string> = {
  base: "sec-base",
  persona: "sec-persona",
  policy: "sec-policy",
  credentials: "sec-credentials",
};

/* ── Drafts ──────────────────────────────────────────────────────────────── */

export interface BaseDraft {
  label: string;
  presetId: string;
  apiBase: string;
}

export interface PolicyDraft {
  requireMention: boolean;
  whitelistText: string;
  ignoreSendersText: string;
  maxReplies: number;
  cooldownMin: number;
}

export interface ProactiveDraft {
  enabled: boolean;
  quietHours: string;
  idleMinutes: number;
  maxPerHourPerConv: number;
  maxPerDayPerConv: number;
  accountMaxPerHour: number;
  allowGroupSilence: boolean;
  allowGroupProactive: boolean;
}

/** A secret is either untouched (stored server-side) or being replaced with a new value. */
export interface SecretDraft {
  replacing: boolean;
  value: string;
}

export interface AccountDetailDrafts {
  base: BaseDraft;
  policy: PolicyDraft;
  proactive: ProactiveDraft;
  accountKey: SecretDraft;
  llmApiKey: SecretDraft;
}

export const DEFAULT_PROACTIVE_DRAFT: ProactiveDraft = {
  enabled: true,
  quietHours: "23:00-08:00",
  idleMinutes: 120,
  maxPerHourPerConv: 1,
  maxPerDayPerConv: 3,
  accountMaxPerHour: 6,
  allowGroupSilence: false,
  allowGroupProactive: false,
};

export function baseDraftFrom(account: AccountItem): BaseDraft {
  return {
    label: account.label,
    presetId: account.presetId,
    apiBase: account.apiBase,
  };
}

export function policyDraftFrom(account: AccountItem): PolicyDraft {
  const policy = account.groupPolicy;
  return {
    requireMention: policy?.requireMentionOrReply !== false,
    whitelistText: (policy?.allowedRoomIds ?? []).join(", "),
    ignoreSendersText: (policy?.ignoreSenderIds ?? []).join(", "),
    maxReplies: policy?.maxConsecutiveAutoReplies ?? 3,
    cooldownMin: Math.round((policy?.cooldownMs ?? 300_000) / 60_000),
  };
}

export function proactiveDraftFrom(
  config: ProactiveConfig | null | undefined,
): ProactiveDraft {
  if (!config) return { ...DEFAULT_PROACTIVE_DRAFT };
  return {
    enabled: config.enabled,
    quietHours: config.quietHours ?? "",
    idleMinutes: config.idleMinutes,
    maxPerHourPerConv: config.maxPerHourPerConv,
    maxPerDayPerConv: config.maxPerDayPerConv,
    accountMaxPerHour: config.accountMaxPerHour,
    allowGroupSilence: config.allowGroupSilence,
    allowGroupProactive: config.allowGroupProactive,
  };
}

/** True while the form still shows the defaults seeded before its config loads. */
export function isDefaultProactiveDraft(draft: ProactiveDraft): boolean {
  return JSON.stringify(draft) === JSON.stringify(DEFAULT_PROACTIVE_DRAFT);
}

export function draftsFromAccount(
  account: AccountItem,
  proactiveConfig: ProactiveConfig | null | undefined,
): AccountDetailDrafts {
  return {
    base: baseDraftFrom(account),
    policy: policyDraftFrom(account),
    proactive: proactiveDraftFrom(proactiveConfig),
    accountKey: emptySecret(),
    llmApiKey: emptySecret(),
  };
}

/* ── Secret replacement state machine ────────────────────────────────────── */

export function emptySecret(): SecretDraft {
  return { replacing: false, value: "" };
}

export function beginSecretReplace(): SecretDraft {
  return { replacing: true, value: "" };
}

export function cancelSecretReplace(): SecretDraft {
  return { replacing: false, value: "" };
}

export function updateSecretValue(
  secret: SecretDraft,
  value: string,
): SecretDraft {
  return { ...secret, value };
}

/**
 * Only a non-empty replacement is dirty. Merely opening the replace field must
 * never make the sticky bar appear or submit an empty key.
 */
export function isSecretReplaceDirty(secret: SecretDraft): boolean {
  return secret.replacing && secret.value.trim().length > 0;
}

/* ── Group number & sender id parsing ────────────────────────────────────── */

export interface ParsedNumbers {
  numbers: string[];
  invalid: string[];
}

function splitTokens(value: string): string[] {
  return String(value ?? "")
    .split(/[,，\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

/** Accepts `G1`, `g1` and `1`; every other token is reported as invalid. */
export function parseGroupNumbersStrict(value: string): ParsedNumbers {
  const numbers: string[] = [];
  const invalid: string[] = [];
  for (const token of splitTokens(value)) {
    const clean = token.replace(/^[Gg]/, "");
    if (/^\d+$/.test(clean)) {
      if (!numbers.includes(clean)) numbers.push(clean);
    } else {
      invalid.push(token);
    }
  }
  return { numbers, invalid };
}

/** Sender ids are plain digits; anything else is rejected instead of dropped. */
export function parseSenderIds(value: string): ParsedNumbers {
  const numbers: string[] = [];
  const invalid: string[] = [];
  for (const token of splitTokens(value)) {
    if (/^\d+$/.test(token)) {
      if (!numbers.includes(token)) numbers.push(token);
    } else {
      invalid.push(token);
    }
  }
  return { numbers, invalid };
}

/* ── Dirty comparison ────────────────────────────────────────────────────── */

function text(value: string | undefined | null): string {
  return (value ?? "").trim();
}

function sameNumber(left: number, right: number): boolean {
  return Number(left) === Number(right);
}

function sameNumberSet(left: string[], right: string[]): boolean {
  const a = [...left].sort();
  const b = [...right].sort();
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function isBaseDirty(draft: BaseDraft, account: AccountItem): boolean {
  return (
    text(draft.label) !== text(account.label) ||
    text(draft.presetId) !== text(account.presetId) ||
    text(draft.apiBase) !== text(account.apiBase)
  );
}

export function isPolicyDirty(
  draft: PolicyDraft,
  account: AccountItem,
): boolean {
  const base = policyDraftFrom(account);
  return (
    draft.requireMention !== base.requireMention ||
    !sameNumberSet(
      parseGroupNumbersStrict(draft.whitelistText).numbers,
      parseGroupNumbersStrict(base.whitelistText).numbers,
    ) ||
    !sameNumberSet(
      parseSenderIds(draft.ignoreSendersText).numbers,
      parseSenderIds(base.ignoreSendersText).numbers,
    ) ||
    !sameNumber(draft.maxReplies, base.maxReplies) ||
    !sameNumber(draft.cooldownMin, base.cooldownMin)
  );
}

/** Nothing to compare while the proactive config is still loading. */
export function isProactiveDirty(
  draft: ProactiveDraft,
  config: ProactiveConfig | null | undefined,
): boolean {
  if (!config) return false;
  const base = proactiveDraftFrom(config);
  return (
    draft.enabled !== base.enabled ||
    text(draft.quietHours) !== text(base.quietHours) ||
    !sameNumber(draft.idleMinutes, base.idleMinutes) ||
    !sameNumber(draft.maxPerHourPerConv, base.maxPerHourPerConv) ||
    !sameNumber(draft.maxPerDayPerConv, base.maxPerDayPerConv) ||
    !sameNumber(draft.accountMaxPerHour, base.accountMaxPerHour) ||
    draft.allowGroupSilence !== base.allowGroupSilence ||
    draft.allowGroupProactive !== base.allowGroupProactive
  );
}

export interface DetailDirty {
  base: boolean;
  policy: boolean;
  proactive: boolean;
  credentials: boolean;
  any: boolean;
}

/** Aggregate dirty flags; the sticky bar and the leave guard use `any`. */
export function accountDetailDirty(
  drafts: AccountDetailDrafts,
  account: AccountItem,
  proactiveConfig: ProactiveConfig | null | undefined,
): DetailDirty {
  const base = isBaseDirty(drafts.base, account);
  const policy = isPolicyDirty(drafts.policy, account);
  const proactive = isProactiveDirty(drafts.proactive, proactiveConfig);
  const credentials =
    isSecretReplaceDirty(drafts.accountKey) ||
    isSecretReplaceDirty(drafts.llmApiKey);
  return {
    base,
    policy,
    proactive,
    credentials,
    any: base || policy || proactive || credentials,
  };
}

/* ── Validation ──────────────────────────────────────────────────────────── */

export type DetailField =
  | "label"
  | "apiBase"
  | "whitelist"
  | "ignoreSenders"
  | "numbers"
  | "quietHours";

export interface DetailFieldError {
  field: DetailField;
  messageKey: DictKey;
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return new URL(value).host.length > 0;
  } catch {
    return false;
  }
}

function isPositiveInteger(value: number): boolean {
  return Number.isInteger(Number(value)) && Number(value) >= 1;
}

/** Ordered by visual position so the view can focus the first invalid field. */
export function accountDetailErrors(
  drafts: AccountDetailDrafts,
  proactiveConfig: ProactiveConfig | null | undefined,
): DetailFieldError[] {
  const errors: DetailFieldError[] = [];
  if (!text(drafts.base.label)) {
    errors.push({ field: "label", messageKey: "accountErrLabel" });
  }
  if (!isHttpUrl(text(drafts.base.apiBase))) {
    errors.push({ field: "apiBase", messageKey: "accountErrApiBase" });
  }
  if (parseGroupNumbersStrict(drafts.policy.whitelistText).invalid.length > 0) {
    errors.push({ field: "whitelist", messageKey: "accountErrWhitelist" });
  }
  if (parseSenderIds(drafts.policy.ignoreSendersText).invalid.length > 0) {
    errors.push({
      field: "ignoreSenders",
      messageKey: "accountErrIgnoreSenders",
    });
  }
  if (
    !isPositiveInteger(drafts.policy.maxReplies) ||
    !isPositiveInteger(drafts.policy.cooldownMin)
  ) {
    errors.push({ field: "numbers", messageKey: "accountErrNumber" });
  }
  if (proactiveConfig) {
    if (
      !isPositiveInteger(drafts.proactive.idleMinutes) ||
      !isPositiveInteger(drafts.proactive.maxPerHourPerConv) ||
      !isPositiveInteger(drafts.proactive.maxPerDayPerConv) ||
      !isPositiveInteger(drafts.proactive.accountMaxPerHour)
    ) {
      errors.push({ field: "numbers", messageKey: "accountErrNumber" });
    }
    const quiet = text(drafts.proactive.quietHours);
    if (quiet && !/^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(quiet)) {
      errors.push({ field: "quietHours", messageKey: "accountErrQuietHours" });
    }
  }
  return errors;
}

/* ── Payload builders ────────────────────────────────────────────────────── */

export interface AccountPatch {
  label?: string;
  presetId?: string;
  apiBase?: string;
  groupPolicy?: GroupPolicyConfig;
  accountKey?: string;
  llmApiKey?: string;
}

export function groupPolicyFromDraft(draft: PolicyDraft): GroupPolicyConfig {
  return {
    requireMentionOrReply: draft.requireMention,
    allowedRoomIds: parseGroupNumbersStrict(draft.whitelistText).numbers,
    ignoreSenderIds: parseSenderIds(draft.ignoreSendersText).numbers,
    maxConsecutiveAutoReplies: Math.max(
      1,
      Math.round(Number(draft.maxReplies) || 1),
    ),
    cooldownMs:
      Math.max(1, Math.round(Number(draft.cooldownMin) || 1)) * 60_000,
  };
}

export interface ProactivePatch {
  enabled: boolean;
  quietHours: string;
  idleMinutes: number;
  maxPerHourPerConv: number;
  maxPerDayPerConv: number;
  accountMaxPerHour: number;
  allowGroupSilence: boolean;
  allowGroupProactive: boolean;
}

function clampPositive(value: number): number {
  return Math.max(1, Math.round(Number(value) || 1));
}

/**
 * Only dirty segments are included. Secrets appear only after the user opened
 * the replace field and typed something, so an untouched key is never echoed
 * back into a request body.
 */
export function buildAccountPatch(
  drafts: AccountDetailDrafts,
  account: AccountItem,
): AccountPatch {
  const patch: AccountPatch = {};
  if (isBaseDirty(drafts.base, account)) {
    patch.label = text(drafts.base.label);
    patch.presetId = text(drafts.base.presetId);
    patch.apiBase = text(drafts.base.apiBase);
  }
  if (isPolicyDirty(drafts.policy, account)) {
    patch.groupPolicy = groupPolicyFromDraft(drafts.policy);
  }
  if (isSecretReplaceDirty(drafts.accountKey)) {
    patch.accountKey = drafts.accountKey.value.trim();
  }
  if (isSecretReplaceDirty(drafts.llmApiKey)) {
    patch.llmApiKey = drafts.llmApiKey.value.trim();
  }
  return patch;
}

export function buildProactivePatch(
  drafts: AccountDetailDrafts,
  config: ProactiveConfig | null | undefined,
): ProactivePatch | null {
  if (!isProactiveDirty(drafts.proactive, config)) return null;
  const draft = drafts.proactive;
  return {
    enabled: draft.enabled,
    quietHours: text(draft.quietHours),
    idleMinutes: clampPositive(draft.idleMinutes),
    maxPerHourPerConv: clampPositive(draft.maxPerHourPerConv),
    maxPerDayPerConv: clampPositive(draft.maxPerDayPerConv),
    accountMaxPerHour: clampPositive(draft.accountMaxPerHour),
    allowGroupSilence: draft.allowGroupSilence,
    allowGroupProactive: draft.allowGroupProactive,
  };
}
