import { createHash } from "node:crypto";
import {
  getGlobalPaths,
  type HarnessHumanError,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessRemediation,
  type HarnessTestResult,
  type HarnessVerification,
  normalizeProfile,
  readJsonSafe,
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  writeJsonAtomic,
} from "@jadekaninchen/core";

interface VerificationRecord {
  fingerprint: string;
  verification: HarnessVerification;
}

type ProfileVerificationSlots = VerificationRecord[];
type VerificationMap = Record<string, ProfileVerificationSlots>;

const MAX_SLOTS_PER_PROFILE = 4;
const STATIC_TERMINAL_AVAILABILITY = new Set([
  "not_installed",
  "outdated",
  "error",
]);

function sortedRecord(
  source: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const entries = Object.entries(source ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return Object.fromEntries(entries);
}

function redactRawText(raw: string, profile?: HarnessProfileConfig): string {
  let text = raw;
  for (const value of Object.values(profile?.env ?? {})) {
    if (typeof value !== "string" || !value) continue;
    text = text.split(value).join("[redacted]");
    const trimmed = value.trim();
    if (trimmed && trimmed !== value) {
      text = text.split(trimmed).join("[redacted]");
    }
  }
  text = text.replace(/sk-[A-Za-z0-9_-]+/gi, "[redacted]");
  text = text.replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]");
  return text.replace(
    /[^\r\n]*(?:api[_-]?key|token|secret|authorization|password)[^\r\n]*/gi,
    "[redacted]",
  );
}

function sanitizeStoredError(error: unknown): HarnessHumanError | undefined {
  if (!error || typeof error !== "object" || Array.isArray(error)) {
    return undefined;
  }
  const value = error as Partial<HarnessHumanError>;
  const category =
    typeof value.category === "string" && value.category
      ? value.category
      : "unknown";
  const code =
    typeof value.code === "string" && value.code ? value.code : "unknown";
  const remediation =
    value.remediation &&
    typeof value.remediation === "object" &&
    !Array.isArray(value.remediation)
      ? (value.remediation as HarnessRemediation)
      : undefined;
  return {
    category: category as HarnessHumanError["category"],
    code: code as HarnessHumanError["code"],
    ...(typeof value.brand === "string"
      ? { brand: value.brand as HarnessHumanError["brand"] }
      : {}),
    title: typeof value.title === "string" ? value.title : "",
    suggestion: typeof value.suggestion === "string" ? value.suggestion : "",
    ...(remediation ? { remediation } : {}),
    raw: "",
  };
}

export function sanitizeHarnessErrorForStorage(
  error?: HarnessHumanError,
): HarnessHumanError | undefined {
  return sanitizeStoredError(error);
}

export function redactHarnessError(
  error: HarnessHumanError,
  profile: HarnessProfileConfig,
): HarnessHumanError {
  return {
    ...error,
    raw: redactRawText(error.raw ?? "", profile),
  };
}

/**
 * Hashes the normalized effective profile configuration so stored handshake
 * results expire whenever command, model, or environment inputs change. Secret
 * values never leave the digest.
 */
export function buildHarnessFingerprint(profile: HarnessProfileConfig): string {
  const normalized = normalizeProfile(profile);
  const canonical = {
    brand: normalized.brand,
    command: resolveEffectiveCommand(normalized),
    args: resolveEffectiveArgs(normalized),
    model: normalized.model?.trim() ?? "",
    effort: normalized.effort?.trim() ?? "",
    brandOptions: sortedRecord(normalized.brandOptions),
    cwd: normalized.cwd?.trim() ?? "",
    env: sortedRecord(normalized.env),
    passEnv: [...(normalized.passEnv ?? [])].sort(),
    handshakeTimeoutMs: normalized.handshakeTimeoutMs ?? null,
    idleTimeoutMs: normalized.idleTimeoutMs ?? null,
    totalTimeoutMs: normalized.totalTimeoutMs ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function parseVerification(raw: unknown): HarnessVerification | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value.status !== "passed" && value.status !== "failed") return null;
  if (typeof value.checkedAt !== "string" || !value.checkedAt.trim()) {
    return null;
  }
  if (
    typeof value.latencyMs !== "number" ||
    !Number.isFinite(value.latencyMs) ||
    value.latencyMs < 0
  ) {
    return null;
  }
  if (
    value.verifiedAt !== undefined &&
    (typeof value.verifiedAt !== "string" || !value.verifiedAt.trim())
  ) {
    return null;
  }
  if (
    value.resolvedCommand !== undefined &&
    value.resolvedCommand !== null &&
    typeof value.resolvedCommand !== "string"
  ) {
    return null;
  }
  if (
    value.version !== undefined &&
    value.version !== null &&
    typeof value.version !== "string"
  ) {
    return null;
  }
  if (
    value.resolvedModel !== undefined &&
    typeof value.resolvedModel !== "string"
  ) {
    return null;
  }
  const error =
    value.error !== undefined ? sanitizeStoredError(value.error) : undefined;
  if (value.error !== undefined && !error) return null;
  return {
    status: value.status,
    checkedAt: value.checkedAt,
    ...(typeof value.verifiedAt === "string"
      ? { verifiedAt: value.verifiedAt }
      : {}),
    latencyMs: value.latencyMs,
    resolvedCommand:
      typeof value.resolvedCommand === "string" ? value.resolvedCommand : null,
    version: typeof value.version === "string" ? value.version : null,
    ...(typeof value.resolvedModel === "string"
      ? { resolvedModel: value.resolvedModel }
      : {}),
    ...(error ? { error } : {}),
  };
}

function parseRecord(raw: unknown): VerificationRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.fingerprint !== "string" || !value.fingerprint.trim()) {
    return null;
  }
  const verification = parseVerification(value.verification);
  if (!verification) return null;
  return { fingerprint: value.fingerprint, verification };
}

export class HarnessVerificationStore {
  private readonly filePath: string;

  constructor(homeDir: string) {
    this.filePath = getGlobalPaths(homeDir).harnessVerificationsFile;
  }

  private load(): VerificationMap {
    const raw = readJsonSafe<Record<string, unknown>>(this.filePath, {});
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const clean: VerificationMap = {};
    for (const [id, value] of Object.entries(raw)) {
      const candidates = Array.isArray(value)
        ? value
        : value && typeof value === "object"
          ? [value]
          : [];
      const records = candidates
        .map((candidate) => parseRecord(candidate))
        .filter((record): record is VerificationRecord => record !== null)
        .sort((a, b) =>
          b.verification.checkedAt.localeCompare(a.verification.checkedAt),
        )
        .slice(0, MAX_SLOTS_PER_PROFILE);
      if (records.length > 0) {
        clean[id] = records;
      }
    }
    return clean;
  }

  private save(map: VerificationMap): void {
    writeJsonAtomic(this.filePath, map, 0o600);
  }

  record(
    profileId: string,
    profile: HarnessProfileConfig,
    result: HarnessTestResult,
    nowIso: string,
  ): HarnessVerification {
    const fingerprint = buildHarnessFingerprint(profile);
    const checkedAt = result.checkedAt ?? nowIso;
    const map = this.load();
    const slots = map[profileId] ?? [];
    const existing = slots.find((slot) => slot.fingerprint === fingerprint);
    if (existing && existing.verification.checkedAt > checkedAt) {
      return existing.verification;
    }
    const error = result.ok
      ? undefined
      : sanitizeHarnessErrorForStorage(result.error);
    const verification: HarnessVerification = {
      status: result.ok ? "passed" : "failed",
      checkedAt,
      ...(result.ok ? { verifiedAt: checkedAt } : {}),
      latencyMs:
        Number.isFinite(result.latencyMs) && result.latencyMs >= 0
          ? result.latencyMs
          : 0,
      resolvedCommand: result.resolvedCommand,
      version: result.version,
      ...(result.resolvedModel ? { resolvedModel: result.resolvedModel } : {}),
      ...(error ? { error } : {}),
    };
    const nextSlots = [
      { fingerprint, verification },
      ...slots.filter((slot) => slot.fingerprint !== fingerprint),
    ]
      .sort((a, b) =>
        b.verification.checkedAt.localeCompare(a.verification.checkedAt),
      )
      .slice(0, MAX_SLOTS_PER_PROFILE);
    map[profileId] = nextSlots;
    this.save(map);
    return verification;
  }

  apply(
    profileId: string,
    profile: HarnessProfileConfig,
    report: HarnessProbeReport,
  ): HarnessProbeReport {
    const slots = this.load()[profileId] ?? [];
    const fingerprint = buildHarnessFingerprint(profile);
    const record = slots.find((slot) => slot.fingerprint === fingerprint);
    if (!record) return report;
    const { verification } = record;
    if (verification.status === "passed") {
      if (STATIC_TERMINAL_AVAILABILITY.has(report.availability)) {
        return report;
      }
      return {
        ...report,
        availability: "ready",
        verification,
      };
    }
    if (STATIC_TERMINAL_AVAILABILITY.has(report.availability)) {
      return report;
    }
    return {
      ...report,
      availability: "failed",
      verification,
      remediation: verification.error?.remediation ?? report.remediation,
    };
  }

  delete(profileId: string): void {
    const map = this.load();
    if (!(profileId in map)) return;
    delete map[profileId];
    this.save(map);
  }
}
