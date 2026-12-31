import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessProfileConfig } from "@jadekaninchen/core";
import { readEnvValue, resolveUserHomeDir } from "../../probe/path-search.js";
import type { AcpSelectOptionEntry } from "../../transport/acp/acp-model-option.js";

export const DSH_PROVIDER_DEFAULT_EFFORT = "default";

const DSH_RETIRED_MODELS: ReadonlyMap<string, string> = new Map([
  ["deepseek-v4-flash", "deepseek-flash"],
  ["deepseek-v4-flash-vision-exp", "deepseek-flash"],
]);

/**
 * DSH names a model on the wire by its JSON `[provider, model]` tuple,
 * e.g. `["deepseek-official","deepseek-chat"]`.
 */
export function parseDshModelTuple(
  wireId: string,
): readonly [string, string] | null {
  if (!wireId.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(wireId);
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0].trim() &&
      parsed[1].trim()
      ? [parsed[0].trim(), parsed[1].trim()]
      : null;
  } catch {
    // Non-JSON model IDs fall back to plain string handling.
    return null;
  }
}

export function formatDshModelFriendlyId(wireId: string): {
  id: string;
  provider?: string;
  displayName: string;
} {
  const tuple = parseDshModelTuple(wireId);
  if (!tuple) {
    const slash = wireId.indexOf("/");
    return slash > 0 && slash < wireId.length - 1
      ? {
          id: wireId,
          provider: wireId.slice(0, slash),
          displayName: wireId.slice(slash + 1),
        }
      : { id: wireId, displayName: wireId };
  }
  const [provider, model] = tuple;
  return {
    id: `${provider}/${model}`,
    provider,
    displayName: model,
  };
}

function splitDshRoute(value: string): readonly [string | null, string] {
  const tuple = parseDshModelTuple(value);
  if (tuple) return tuple;
  const slash = value.indexOf("/");
  return slash > 0 && slash < value.length - 1
    ? [value.slice(0, slash), value.slice(slash + 1)]
    : [null, value];
}

function findMatchingWireId(
  value: string,
  listedWireIds: readonly string[],
): string | null {
  if (listedWireIds.includes(value)) return value;
  const slash = value.indexOf("/");
  const qualifiedWireId =
    slash > 0 && slash < value.length - 1
      ? JSON.stringify([value.slice(0, slash), value.slice(slash + 1)])
      : null;
  let bareMatch: string | null = null;
  let bareAmbiguous = false;
  for (const entry of listedWireIds) {
    if (qualifiedWireId && entry === qualifiedWireId) {
      return entry;
    }
    const tuple = parseDshModelTuple(entry);
    if (!bareAmbiguous && tuple && tuple[1] === value) {
      if (bareMatch !== null) {
        bareAmbiguous = true;
        bareMatch = null;
      } else {
        bareMatch = entry;
      }
    }
  }
  return bareMatch;
}

/**
 * Translates a friendly `provider/model` ID, unambiguous bare model name,
 * or retired DeepSeek model alias back into DSH's JSON tuple wire ID.
 */
export function resolveDshWireModel(
  requestedModel: string,
  listedEntries: readonly Pick<AcpSelectOptionEntry, "value">[],
): string {
  const trimmed = requestedModel.trim();
  if (!trimmed) return trimmed;
  const listedIds = listedEntries.map((e) => e.value);

  const direct = findMatchingWireId(trimmed, listedIds);
  if (direct) return direct;

  // Map retired model IDs to their listed successor when no longer advertised.
  const [provider, model] = splitDshRoute(trimmed);
  const successor = DSH_RETIRED_MODELS.get(model);
  if (successor) {
    const candidate = provider ? `${provider}/${successor}` : successor;
    const mapped = findMatchingWireId(candidate, listedIds);
    if (mapped) return mapped;
  }

  // If no listing was returned (e.g. empty configOptions), convert `provider/model` to tuple.
  if (listedIds.length === 0 && parseDshModelTuple(trimmed) === null) {
    const slash = trimmed.indexOf("/");
    if (slash > 0 && slash < trimmed.length - 1) {
      return JSON.stringify([
        trimmed.slice(0, slash),
        trimmed.slice(slash + 1),
      ]);
    }
  }
  return trimmed;
}

export function mapDshEffortToWire(effort: string): string {
  const trimmed = effort.trim();
  if (!trimmed || trimmed.toLowerCase() === DSH_PROVIDER_DEFAULT_EFFORT) {
    return "";
  }
  return trimmed;
}

export function mapDshEffortFromWire(wireValue: string): {
  value: string;
  label: string;
} {
  if (wireValue === "") {
    return { value: DSH_PROVIDER_DEFAULT_EFFORT, label: "Default" };
  }
  const label = `${wireValue.charAt(0).toUpperCase()}${wireValue.slice(1)}`;
  return { value: wireValue, label };
}

export function resolveDshHomeDir(
  profile: HarnessProfileConfig,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const fromOpt =
    typeof profile.brandOptions?.dshHome === "string"
      ? profile.brandOptions.dshHome.trim()
      : "";
  if (fromOpt) return fromOpt;
  const fromProfileEnv = profile.env?.DSH_HOME?.trim();
  if (fromProfileEnv) return fromProfileEnv;
  const fromHostEnv = readEnvValue(env, "DSH_HOME")?.trim();
  if (fromHostEnv) return fromHostEnv;
  const home = resolveUserHomeDir(env, platform) ?? os.homedir();
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return pathApi.join(home, ".dsh");
}

function parseCordisDefaultRoute(content: string): string | undefined {
  // Lightweight extraction of `id: agent-default-model` block's provider & model
  // without adding an external YAML dependency.
  const lines = content.split(/\r?\n/);
  let inTarget = false;
  let disabled = false;
  let provider = "";
  let model = "";

  const commit = (): string | undefined => {
    if (!disabled && provider && model) {
      return `${provider}/${model}`;
    }
    return undefined;
  };

  let resolved: string | undefined;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idMatch = /^(?:-\s*)?id:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
    if (idMatch) {
      if (inTarget) {
        const found = commit();
        if (found) resolved = found;
      }
      inTarget = idMatch[1] === "agent-default-model";
      disabled = false;
      provider = "";
      model = "";
      continue;
    }
    if (!inTarget) continue;
    if (/^disabled:\s*true\b/i.test(trimmed)) {
      disabled = true;
    }
    const provMatch = /^provider:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
    if (provMatch) provider = provMatch[1];
    const modMatch = /^model:\s*["']?([^"'\s#]+)["']?/.exec(trimmed);
    if (modMatch) model = modMatch[1];
  }
  if (inTarget) {
    const found = commit();
    if (found) resolved = found;
  }
  return resolved;
}

/**
 * Reads DSH's configured default model hint from `$DSH_HOME/cordis.patch.yml`
 * and profile patches (`acp` / `desktop`).
 */
export function readDshConfiguredModelHint(
  dshHome: string,
): string | undefined {
  const candidates = [
    path.join(dshHome, "cordis.patch.yml"),
    path.join(dshHome, "profiles", "acp", "cordis.patch.yml"),
    path.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
  ];
  for (const filePath of candidates) {
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      const content = fs.readFileSync(filePath, "utf8");
      const found = parseCordisDefaultRoute(content);
      if (found) return found;
    } catch {
      // Missing patch file is normal when user hasn't customized that profile.
    }
  }
  return undefined;
}

/**
 * Writes a temporary DSH `--patch` redirecting `session-persistence-jsonl` into
 * an isolated folder so read-only model/connection probes never pollute user history.
 */
export function createDshIsolatedPatchArgs(tempDir: string): string[] {
  const absTempDir = path.resolve(tempDir);
  const sessionsRoot = path.join(absTempDir, "sessions");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  const patchPath = path.join(absTempDir, "session-persistence.patch.json");
  const patch = JSON.stringify([
    { id: "session-persistence-jsonl", config: { root: sessionsRoot } },
    { id: "session-query-sqlite", disabled: true },
  ]);
  fs.writeFileSync(patchPath, patch, "utf8");
  return ["--patch", patchPath];
}
