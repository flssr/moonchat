import type {
  HarnessEffortOption,
  HarnessModelOption,
} from "@jadekaninchen/core";

export const OPENCODE_DEFAULT_VARIANT = "default";

function formatVariantLabel(variant: string): string {
  return variant
    .split(/[_-]/)
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");
}

function isModelIdLine(line: string): boolean {
  const slash = line.indexOf("/");
  return (
    slash > 0 &&
    slash < line.length - 1 &&
    !/\s/.test(line) &&
    !line.startsWith("{")
  );
}

/**
 * Parses OpenCode 1.x `opencode models --verbose` stdout:
 * each `provider/model` line may be followed by an indented JSON metadata block
 * declaring `name` and `variants`.
 */
export function parseOpenCodeModelListing(
  stdout: string,
): HarnessModelOption[] {
  const lines = stdout.split(/\r?\n/);
  const models = new Map<string, HarnessModelOption>();

  const closesObject = (line: string, first: boolean): boolean =>
    line.trimEnd() === "}" || (first && line.trimEnd() === "{}");

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const id = rawLine.split(" — ")[0].trim();
    if (!isModelIdLine(id)) continue;

    let metadata: Record<string, unknown> | undefined;
    if (lines[i + 1]?.startsWith("{")) {
      const start = i + 1;
      let end = start;
      while (
        end < lines.length &&
        !closesObject(lines[end] ?? "", end === start)
      ) {
        end += 1;
      }
      const jsonText = lines.slice(start, end + 1).join("\n");
      i = end;
      try {
        const parsed = JSON.parse(jsonText) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          metadata = parsed as Record<string, unknown>;
        }
      } catch {
        // Retain model ID even when metadata JSON is truncated or malformed.
      }
    }

    if (models.has(id)) continue;
    const slash = id.indexOf("/");
    const provider = id.slice(0, slash);
    const rawName =
      typeof metadata?.name === "string" && metadata.name.trim()
        ? metadata.name.trim()
        : id.slice(slash + 1);
    const rawVariants =
      metadata?.variants &&
      typeof metadata.variants === "object" &&
      !Array.isArray(metadata.variants)
        ? Object.keys(metadata.variants as Record<string, unknown>)
        : [];
    const defaultVariant = rawVariants.includes(OPENCODE_DEFAULT_VARIANT)
      ? OPENCODE_DEFAULT_VARIANT
      : rawVariants[0];
    const efforts: HarnessEffortOption[] =
      rawVariants.length > 0
        ? [...new Set([OPENCODE_DEFAULT_VARIANT, ...rawVariants])].map(
            (value) => ({
              value,
              label: formatVariantLabel(value),
            }),
          )
        : [];

    models.set(id, {
      id,
      displayName: rawName,
      provider,
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultVariant ? { defaultEffort: defaultVariant } : {}),
    });
  }

  return [...models.values()];
}
