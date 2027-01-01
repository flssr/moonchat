import { createHash } from "node:crypto";
import {
  getGlobalPaths,
  readJsonSafe,
  resolveEffectiveArgs,
  resolveEffectiveCommand,
  writeJsonAtomic,
  type HarnessProbeReport,
  type HarnessProfileConfig,
  type HarnessTestResult,
  type HarnessVerification,
} from "@jadekaninchen/core";

interface VerificationRecord {
  fingerprint: string;
  verification: HarnessVerification;
}

type VerificationMap = Record<string, VerificationRecord>;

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

/**
 * Hashes the effective profile configuration so stored handshake results expire
 * whenever command, model, or environment inputs change. Secret values never
 * leave the digest.
 */
export function buildHarnessFingerprint(profile: HarnessProfileConfig): string {
  const canonical = {
    brand: profile.brand,
    command: resolveEffectiveCommand(profile),
    args: resolveEffectiveArgs(profile),
    model: profile.model?.trim() ?? "",
    effort: profile.effort?.trim() ?? "",
    brandOptions: sortedRecord(profile.brandOptions),
    cwd: profile.cwd?.trim() ?? "",
    env: sortedRecord(profile.env),
    passEnv: [...(profile.passEnv ?? [])].sort(),
    handshakeTimeoutMs: profile.handshakeTimeoutMs ?? null,
    idleTimeoutMs: profile.idleTimeoutMs ?? null,
    totalTimeoutMs: profile.totalTimeoutMs ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export class HarnessVerificationStore {
  private readonly filePath: string;

  constructor(homeDir: string) {
    this.filePath = getGlobalPaths(homeDir).harnessVerificationsFile;
  }

  private load(): VerificationMap {
    const raw = readJsonSafe<VerificationMap>(this.filePath, {});
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const clean: VerificationMap = {};
    for (const [id, record] of Object.entries(raw)) {
      if (
        record &&
        typeof record === "object" &&
        typeof record.fingerprint === "string" &&
        record.verification &&
        typeof record.verification === "object" &&
        (record.verification.status === "passed" ||
          record.verification.status === "failed")
      ) {
        clean[id] = record;
      }
    }
    return clean;
  }

  private save(map: VerificationMap): void {
    writeJsonAtomic(this.filePath, map);
  }

  record(
    profileId: string,
    profile: HarnessProfileConfig,
    result: HarnessTestResult,
    nowIso: string,
  ): HarnessVerification {
    const map = this.load();
    const checkedAt = result.checkedAt ?? nowIso;
    const existing = map[profileId];
    if (existing && existing.verification.checkedAt > checkedAt) {
      return existing.verification;
    }
    const verification: HarnessVerification = {
      status: result.ok ? "passed" : "failed",
      checkedAt,
      ...(result.ok ? { verifiedAt: checkedAt } : {}),
      latencyMs: result.latencyMs,
      resolvedCommand: result.resolvedCommand,
      version: result.version,
      ...(result.resolvedModel ? { resolvedModel: result.resolvedModel } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
    map[profileId] = {
      fingerprint: buildHarnessFingerprint(profile),
      verification,
    };
    this.save(map);
    return verification;
  }

  apply(
    profileId: string,
    profile: HarnessProfileConfig,
    report: HarnessProbeReport,
  ): HarnessProbeReport {
    const record = this.load()[profileId];
    if (!record) return report;
    if (record.fingerprint !== buildHarnessFingerprint(profile)) {
      return report;
    }
    const { verification } = record;
    if (verification.status === "passed") {
      if (STATIC_TERMINAL_AVAILABILITY.has(report.availability)) {
        return report;
      }
      if (
        report.availability !== "unverified" &&
        report.availability !== "ready"
      ) {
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
