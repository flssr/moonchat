export interface AcpSelectOptionEntry {
  value: string;
  name: string;
  description?: string;
}

export interface AcpModelConfigOption {
  id: string;
  options: string[];
  entries?: AcpSelectOptionEntry[];
  currentValue?: string;
}

export interface AcpConfigOptionDetails {
  id: string;
  category?: string;
  currentValue?: string;
  entries: AcpSelectOptionEntry[];
}

function collectSelectEntries(rawOptions: unknown): AcpSelectOptionEntry[] {
  if (!Array.isArray(rawOptions)) return [];
  const entries: AcpSelectOptionEntry[] = [];
  for (const item of rawOptions) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    // Support grouped option containers (`{ group, options: [...] }`) as well as flat entries.
    if (Array.isArray(obj.options)) {
      entries.push(...collectSelectEntries(obj.options));
      continue;
    }
    const rawValue = obj.value;
    if (typeof rawValue !== "string") continue;
    const value = rawValue.trim();
    const allowEmptyValue = rawValue === "";
    if (!value && !allowEmptyValue) continue;
    const name =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim()
        : value || "Default";
    const description =
      typeof obj.description === "string" && obj.description.trim()
        ? obj.description.trim()
        : undefined;
    entries.push({
      value: allowEmptyValue ? "" : value,
      name,
      ...(description ? { description } : {}),
    });
  }
  return entries;
}

export function extractAcpConfigOption(
  configOptions: unknown,
  predicate: (item: Record<string, unknown>) => boolean,
  fallbackId: string,
): AcpConfigOptionDetails | null {
  if (!Array.isArray(configOptions)) return null;
  const items = configOptions.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === "object",
  );
  const option = items.find(predicate);
  if (!option) return null;
  const id =
    typeof option.id === "string" && option.id.trim()
      ? option.id.trim()
      : fallbackId;
  const category =
    typeof option.category === "string" && option.category.trim()
      ? option.category.trim()
      : undefined;
  const entries = collectSelectEntries(option.options);
  return {
    id,
    ...(category ? { category } : {}),
    entries,
    currentValue:
      typeof option.currentValue === "string" ? option.currentValue : undefined,
  };
}

export function extractAcpModelConfigOption(
  configOptions: unknown,
): AcpModelConfigOption | null {
  const details = extractAcpConfigOption(
    configOptions,
    (item) => item.id === "model" || item.category === "model",
    "model",
  );
  if (!details) return null;
  return {
    id: details.id,
    options: details.entries.map((e) => e.value).filter(Boolean),
    currentValue: details.currentValue,
  };
}

export function extractAcpModelEntries(
  sessionNewResult: Record<string, unknown>,
): AcpConfigOptionDetails | null {
  const fromConfig = extractAcpConfigOption(
    sessionNewResult.configOptions,
    (item) => item.id === "model" || item.category === "model",
    "model",
  );
  if (fromConfig && fromConfig.entries.length > 0) {
    return fromConfig;
  }

  // Fallback for agents returning `models: { availableModels: [{ modelId, name }], currentModelId }`.
  const modelsObj = sessionNewResult.models;
  if (modelsObj && typeof modelsObj === "object" && !Array.isArray(modelsObj)) {
    const rec = modelsObj as Record<string, unknown>;
    const rawList = Array.isArray(rec.availableModels)
      ? rec.availableModels
      : Array.isArray(rec.models)
        ? rec.models
        : [];
    const entries: AcpSelectOptionEntry[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const m = item as Record<string, unknown>;
      const id =
        typeof m.modelId === "string"
          ? m.modelId.trim()
          : typeof m.id === "string"
            ? m.id.trim()
            : "";
      if (!id) continue;
      const name =
        typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
      const description =
        typeof m.description === "string" && m.description.trim()
          ? m.description.trim()
          : undefined;
      entries.push({
        value: id,
        name,
        ...(description ? { description } : {}),
      });
    }
    if (entries.length > 0 || fromConfig) {
      return {
        id: fromConfig?.id ?? "model",
        category: "model",
        currentValue:
          typeof rec.currentModelId === "string"
            ? rec.currentModelId
            : fromConfig?.currentValue,
        entries,
      };
    }
  }
  return fromConfig;
}

const EFFORT_OPTION_IDS = new Set([
  "reasoning_effort",
  "effort",
  "thought_level",
  "thinking_level",
  "variant",
]);

export function extractAcpEffortConfigOption(
  configOptions: unknown,
): AcpConfigOptionDetails | null {
  return extractAcpConfigOption(
    configOptions,
    (item) => {
      const id = typeof item.id === "string" ? item.id.toLowerCase() : "";
      const cat =
        typeof item.category === "string" ? item.category.toLowerCase() : "";
      return EFFORT_OPTION_IDS.has(id) || EFFORT_OPTION_IDS.has(cat);
    },
    "reasoning_effort",
  );
}

export interface AcpSelectionDialect {
  resolveWireModel?: (
    requestedModel: string,
    effort: string | undefined,
    entries: readonly AcpSelectOptionEntry[],
  ) => string;
  resolveWireEffort?: (effort: string) => string;
  effortEmbeddedInModel?: (
    requestedModel: string,
    resolvedWireModel: string,
  ) => boolean;
}

/**
 * Applies optional model and effort selection on a freshly opened ACP session
 * via `session/set_config_option`, validating offered options before prompting.
 */
export async function applyAcpModelAndEffortSelection(params: {
  sessionId: string;
  presetName: string;
  newSessionRes: Record<string, unknown>;
  requestedModel?: string;
  requestedEffort?: string;
  timeoutMs: number;
  dialect?: AcpSelectionDialect;
  request: (
    method: string,
    rpcParams: Record<string, unknown>,
    timeoutMs?: number,
  ) => Promise<unknown>;
  onWarn?: (message: string) => void;
}): Promise<void> {
  const requestedModel = params.requestedModel?.trim();
  const requestedEffort = params.requestedEffort?.trim();
  let latestConfigOptions = params.newSessionRes?.configOptions;
  let resolvedWireModel: string | undefined;

  if (requestedModel) {
    const modelOption = extractAcpModelConfigOption(
      params.newSessionRes?.configOptions,
    );
    const modelEntries =
      extractAcpModelEntries(params.newSessionRes)?.entries ?? [];
    const wireModel =
      params.dialect?.resolveWireModel?.(
        requestedModel,
        requestedEffort,
        modelEntries,
      ) ?? requestedModel;

    if (
      modelOption &&
      modelOption.options.length > 0 &&
      !modelOption.options.includes(wireModel)
    ) {
      const preview = modelOption.options.slice(0, 12).join(", ");
      const suffix =
        modelOption.options.length > 12
          ? `, ... (${modelOption.options.length} total)`
          : "";
      throw new Error(
        `ACP agent does not offer model "${requestedModel}" for preset "${params.presetName}" (available: ${preview}${suffix})`,
      );
    }

    const configId = modelOption?.id || "model";
    let response: Record<string, unknown> | undefined;
    try {
      response = (await params.request(
        "session/set_config_option",
        { sessionId: params.sessionId, configId, value: wireModel },
        params.timeoutMs,
      )) as Record<string, unknown> | undefined;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("(-32601)") || /method not found/i.test(message)) {
        throw new Error(
          `ACP agent does not support selecting model "${requestedModel}" via session/set_config_option: ${message}`,
        );
      }
      throw new Error(
        `ACP agent rejected model "${requestedModel}" for preset "${params.presetName}": ${message}`,
      );
    }

    const selectedOption = extractAcpModelConfigOption(response?.configOptions);
    if (
      selectedOption?.currentValue &&
      selectedOption.currentValue !== wireModel
    ) {
      throw new Error(
        `ACP agent did not apply model "${requestedModel}" for preset "${params.presetName}" (current model is "${selectedOption.currentValue}")`,
      );
    }
    resolvedWireModel = wireModel;
    if (response?.configOptions !== undefined) {
      latestConfigOptions = response.configOptions;
    }
  }

  if (
    requestedEffort &&
    !(
      requestedModel &&
      resolvedWireModel &&
      params.dialect?.effortEmbeddedInModel?.(requestedModel, resolvedWireModel)
    )
  ) {
    const effortOption = extractAcpEffortConfigOption(latestConfigOptions);
    if (!effortOption) return;
    const wireEffort =
      params.dialect?.resolveWireEffort?.(requestedEffort) ?? requestedEffort;
    const offeredValues = effortOption.entries.map((entry) => entry.value);
    if (offeredValues.length > 0 && !offeredValues.includes(wireEffort)) {
      return;
    }
    try {
      await params.request(
        "session/set_config_option",
        {
          sessionId: params.sessionId,
          configId: effortOption.id,
          value: wireEffort,
        },
        params.timeoutMs,
      );
    } catch (err) {
      params.onWarn?.(
        `Failed to apply effort "${requestedEffort}" (${effortOption.id}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
