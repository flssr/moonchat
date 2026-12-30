import type {
  HarnessEffortOption,
  HarnessModelOption,
} from "@jadekaninchen/core";
import type { AcpSelectOptionEntry } from "../../transport/acp/acp-model-option.js";

export const ANTIGRAVITY_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type AntigravityEffortLevel = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number];

const EFFORT_LABELS: Readonly<Record<AntigravityEffortLevel, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const LEVEL_SUFFIX_RE = new RegExp(
  `^(.+)[-:](${ANTIGRAVITY_EFFORT_LEVELS.join("|")})$`,
  "i",
);

const PAREN_LEVEL_RE =
  /\s*\((None|Minimal|Low|Medium|High|Extra\s*high|XHigh|Max)\)$/i;

const PLACEHOLDER_RE =
  /^(?:MODEL_PLACEHOLDER_|PLACEHOLDER_|MODEL_UNSPECIFIED|UNSPECIFIED)/i;

export function isAntigravityPlaceholderModel(modelId: string): boolean {
  const trimmed = modelId.trim();
  return !trimmed || PLACEHOLDER_RE.test(trimmed);
}

function normalizeEffortToken(raw: string): AntigravityEffortLevel | null {
  const lower = raw.trim().toLowerCase().replace(/\s+/g, "");
  if (lower === "extrahigh") return "xhigh";
  return (ANTIGRAVITY_EFFORT_LEVELS as readonly string[]).includes(lower)
    ? (lower as AntigravityEffortLevel)
    : null;
}

export function parseAntigravityLevelModelId(modelId: string): {
  family: string;
  separator: ":" | "-" | "paren";
  level: AntigravityEffortLevel;
} | null {
  const trimmed = modelId.trim();
  const suffix = LEVEL_SUFFIX_RE.exec(trimmed);
  if (suffix) {
    const rawFamily = suffix[1];
    const separator = trimmed[rawFamily.length] === ":" ? ":" : "-";
    const family = rawFamily.trim();
    const level = normalizeEffortToken(suffix[2]);
    if (family && level) return { family, separator, level };
  }
  const paren = PAREN_LEVEL_RE.exec(trimmed);
  if (paren) {
    const level = normalizeEffortToken(paren[1]);
    const family = trimmed.slice(0, paren.index).trim();
    if (family && level) return { family, separator: "paren", level };
  }
  return null;
}

function stripParenthesizedLevel(name: string): string {
  return name.replace(/\s*\([^()]+\)$/, "").trim();
}

function effortLabelFromName(
  name: string,
  level: AntigravityEffortLevel,
): string {
  const paren = /\(([^()]+)\)$/.exec(name);
  return paren?.[1]?.trim() || EFFORT_LABELS[level];
}

function orderEfforts(
  levels: ReadonlyMap<AntigravityEffortLevel, string>,
): HarnessEffortOption[] {
  const out: HarnessEffortOption[] = [];
  for (const level of ANTIGRAVITY_EFFORT_LEVELS) {
    const label = levels.get(level);
    if (label !== undefined) out.push({ value: level, label });
  }
  return out;
}

/**
 * Collapses flat Antigravity leveled variants (`model:high`, `model-low`,
 * `Gemini Neon (High)`) into a single model family row with ordered `efforts`,
 * while filtering internal placeholder model enums.
 */
export function collapseAntigravityModelFamilies(
  entries: readonly AcpSelectOptionEntry[],
  currentWireModel?: string,
): {
  models: HarnessModelOption[];
  defaultFamily?: string;
  defaultEffort?: string;
} {
  const filtered = entries.filter(
    (entry) => !isAntigravityPlaceholderModel(entry.value),
  );
  const rawIds = new Set(filtered.map((entry) => entry.value));

  // Count how many leveled entries share each family so singletons aren't collapsed unnecessarily.
  const familyCounts = new Map<string, number>();
  for (const entry of filtered) {
    const parsed = parseAntigravityLevelModelId(entry.value);
    if (!parsed) continue;
    if (
      parsed.separator === ":" ||
      parsed.separator === "paren" ||
      !rawIds.has(parsed.family)
    ) {
      familyCounts.set(
        parsed.family,
        (familyCounts.get(parsed.family) ?? 0) + 1,
      );
    }
  }

  const currentParsed = currentWireModel
    ? parseAntigravityLevelModelId(currentWireModel)
    : null;
  const currentCollapsedFamily =
    currentParsed && (familyCounts.get(currentParsed.family) ?? 0) > 1
      ? currentParsed.family
      : currentWireModel;
  const currentCollapsedEffort =
    currentParsed && (familyCounts.get(currentParsed.family) ?? 0) > 1
      ? currentParsed.level
      : undefined;

  const grouped = new Map<
    string,
    {
      id: string;
      displayName: string;
      description?: string;
      levels: Map<AntigravityEffortLevel, string>;
    }
  >();

  for (const entry of filtered) {
    const parsed = parseAntigravityLevelModelId(entry.value);
    const shouldCollapse =
      parsed !== null &&
      (parsed.separator === ":" ||
        parsed.separator === "paren" ||
        !rawIds.has(parsed.family)) &&
      (familyCounts.get(parsed.family) ?? 0) > 1;

    if (shouldCollapse && parsed) {
      let group = grouped.get(parsed.family);
      if (!group) {
        const cleanName = stripParenthesizedLevel(entry.name);
        group = {
          id: parsed.family,
          displayName: cleanName || parsed.family,
          description: entry.description,
          levels: new Map(),
        };
        grouped.set(parsed.family, group);
      }
      if (!group.levels.has(parsed.level)) {
        group.levels.set(
          parsed.level,
          effortLabelFromName(entry.name, parsed.level),
        );
      }
      continue;
    }

    if (!grouped.has(entry.value)) {
      grouped.set(entry.value, {
        id: entry.value,
        displayName: entry.name || entry.value,
        description: entry.description,
        levels: new Map(),
      });
    }
  }

  const models: HarnessModelOption[] = [];
  for (const group of grouped.values()) {
    const efforts = orderEfforts(group.levels);
    const isDefault = currentCollapsedFamily === group.id;
    models.push({
      id: group.id,
      displayName: group.displayName,
      provider: "google",
      ...(group.description ? { description: group.description } : {}),
      ...(isDefault ? { isDefault: true } : {}),
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(isDefault && currentCollapsedEffort
        ? { defaultEffort: currentCollapsedEffort }
        : efforts.length > 0
          ? { defaultEffort: efforts[efforts.length - 1].value }
          : {}),
    });
  }

  return {
    models,
    defaultFamily: currentCollapsedFamily,
    defaultEffort: currentCollapsedEffort,
  };
}

/**
 * Reconstructs the wire model variant ID expected by `agy acp` from a collapsed
 * family ID + effort selection against the raw offered `configOptions` list.
 */
export function resolveAntigravityWireModel(
  requestedModel: string,
  requestedEffort: string | undefined,
  rawEntries: readonly Pick<AcpSelectOptionEntry, "value">[],
): string {
  const trimmedModel = requestedModel.trim();
  const rawEffort = requestedEffort?.trim();
  const normalizedEffort = rawEffort ? normalizeEffortToken(rawEffort) : null;
  const effectiveEffort = normalizedEffort ?? rawEffort?.toLowerCase();
  const rawValues = rawEntries.map((e) => e.value);

  // If caller passed a family + effort, match `<family>:<effort>`, `<family>-<effort>`, or `<family> (<Effort>)`.
  if (effectiveEffort) {
    const candidates = [
      `${trimmedModel}:${effectiveEffort}`,
      `${trimmedModel}-${effectiveEffort}`,
    ];
    if (normalizedEffort) {
      candidates.push(`${trimmedModel} (${EFFORT_LABELS[normalizedEffort]})`);
    }
    for (const candidate of candidates) {
      if (rawValues.includes(candidate)) return candidate;
    }
    const matchedByParse = rawValues.find((value) => {
      const parsed = parseAntigravityLevelModelId(value);
      return (
        parsed !== null &&
        parsed.family.trim() === trimmedModel &&
        parsed.level === effectiveEffort
      );
    });
    if (matchedByParse) return matchedByParse;
  }

  if (rawValues.includes(trimmedModel)) return trimmedModel;

  // Fallback to any variant of the same family when the base ID is not directly listed.
  const firstVariant = rawValues.find((value) => {
    const parsed = parseAntigravityLevelModelId(value);
    return parsed !== null && parsed.family.trim() === trimmedModel;
  });
  if (firstVariant) return firstVariant;

  return effectiveEffort && rawValues.length === 0
    ? `${trimmedModel}:${effectiveEffort}`
    : trimmedModel;
}
