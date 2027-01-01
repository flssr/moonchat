import {
  isBuiltinHarnessBrand,
  isHarnessBrand,
  normalizeProfile,
  type HarnessBrand,
  type HarnessProfileConfig,
} from "@jadekaninchen/core";

export function parseProfileBody(
  body: Record<string, unknown>,
  existing?: HarnessProfileConfig,
): Partial<HarnessProfileConfig> & { id: string; name: string } {
  const id =
    typeof body.id === "string" ? body.id.trim() : (existing?.id ?? "");
  if (
    body.type !== undefined &&
    body.type !== "acp" &&
    body.type !== "codex-app-server" &&
    body.type !== "claude-stream-json"
  ) {
    throw new Error(`Unsupported harness transport type: ${String(body.type)}`);
  }

  let brand: HarnessBrand | undefined;
  if (body.brand !== undefined) {
    if (!isHarnessBrand(body.brand)) {
      throw new Error(`Unsupported harness brand: ${String(body.brand)}`);
    }
    brand = body.brand;
  } else if (isBuiltinHarnessBrand(id)) {
    brand = id;
  } else {
    brand = existing?.brand ?? "custom";
  }

  let model: string | undefined;
  if (body.model !== undefined && body.model !== null) {
    if (typeof body.model !== "string") {
      throw new Error("Harness profile model must be a string");
    }
    model = body.model.trim() || undefined;
  }

  let effort: string | undefined;
  if (body.effort !== undefined && body.effort !== null) {
    if (typeof body.effort !== "string") {
      throw new Error("Harness profile effort must be a string");
    }
    effort = body.effort.trim() || undefined;
  }

  return {
    id,
    brand,
    builtin: isBuiltinHarnessBrand(id),
    name: typeof body.name === "string" ? body.name : (existing?.name ?? ""),
    description:
      typeof body.description === "string"
        ? body.description
        : existing?.description,
    command:
      typeof body.command === "string" ? body.command : existing?.command,
    args: Array.isArray(body.args) ? body.args.map(String) : existing?.args,
    commandOverride:
      typeof body.commandOverride === "string"
        ? body.commandOverride.trim() || undefined
        : body.commandOverride === null
          ? undefined
          : existing?.commandOverride,
    argsOverride: Array.isArray(body.argsOverride)
      ? body.argsOverride.map(String)
      : body.argsOverride === null
        ? undefined
        : existing?.argsOverride,
    model,
    effort,
    brandOptions:
      body.brandOptions &&
      typeof body.brandOptions === "object" &&
      !Array.isArray(body.brandOptions)
        ? (body.brandOptions as Record<string, unknown>)
        : existing?.brandOptions,
    cwd:
      typeof body.cwd === "string"
        ? body.cwd.trim() || undefined
        : body.cwd === null
          ? undefined
          : existing?.cwd,
    env:
      body.env && typeof body.env === "object" && !Array.isArray(body.env)
        ? (body.env as Record<string, string>)
        : existing?.env,
    passEnv: Array.isArray(body.passEnv)
      ? body.passEnv.map(String)
      : existing?.passEnv,
    handshakeTimeoutMs:
      typeof body.handshakeTimeoutMs === "number"
        ? body.handshakeTimeoutMs
        : existing?.handshakeTimeoutMs,
    idleTimeoutMs:
      typeof body.idleTimeoutMs === "number"
        ? body.idleTimeoutMs
        : (existing?.idleTimeoutMs ?? 45_000),
    totalTimeoutMs:
      typeof body.totalTimeoutMs === "number"
        ? body.totalTimeoutMs
        : (existing?.totalTimeoutMs ?? 180_000),
    allowInBandFallback:
      body.allowInBandFallback !== undefined
        ? Boolean(body.allowInBandFallback)
        : (existing?.allowInBandFallback ?? false),
  };
}

export function mergeDraftProfile(
  base: HarnessProfileConfig,
  draft: unknown,
): HarnessProfileConfig {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) {
    return base;
  }
  const patch = draft as Record<string, unknown>;
  const has = (key: string) => Object.hasOwn(patch, key);
  const plainObject = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const envPatch = has("env") ? plainObject(patch.env) : undefined;
  const brandOptionsPatch = has("brandOptions")
    ? plainObject(patch.brandOptions)
    : undefined;
  const merged: Partial<HarnessProfileConfig> & { id: string; name: string } = {
    ...base,
    ...(typeof patch.description === "string"
      ? { description: patch.description }
      : {}),
    ...(typeof patch.name === "string" && patch.name.trim()
      ? { name: patch.name.trim() }
      : {}),
    ...(typeof patch.command === "string"
      ? { command: patch.command.trim() }
      : {}),
    ...(Array.isArray(patch.args) ? { args: patch.args.map(String) } : {}),
    ...(typeof patch.commandOverride === "string"
      ? { commandOverride: patch.commandOverride.trim() || undefined }
      : patch.commandOverride === null
        ? { commandOverride: undefined }
        : {}),
    ...(Array.isArray(patch.argsOverride)
      ? { argsOverride: patch.argsOverride.map(String) }
      : patch.argsOverride === null
        ? { argsOverride: undefined }
        : {}),
    ...(typeof patch.model === "string"
      ? { model: patch.model.trim() || undefined }
      : patch.model === null
        ? { model: undefined }
        : {}),
    ...(typeof patch.effort === "string"
      ? { effort: patch.effort.trim() || undefined }
      : patch.effort === null
        ? { effort: undefined }
        : {}),
    ...(has("brandOptions")
      ? {
          brandOptions: brandOptionsPatch
            ? { ...brandOptionsPatch }
            : undefined,
        }
      : {}),
    ...(typeof patch.cwd === "string"
      ? { cwd: patch.cwd.trim() || undefined }
      : patch.cwd === null
        ? { cwd: undefined }
        : {}),
    ...(has("env")
      ? { env: envPatch ? (envPatch as Record<string, string>) : {} }
      : {}),
    ...(Array.isArray(patch.passEnv)
      ? { passEnv: patch.passEnv.map(String) }
      : {}),
    ...(typeof patch.handshakeTimeoutMs === "number"
      ? { handshakeTimeoutMs: patch.handshakeTimeoutMs }
      : patch.handshakeTimeoutMs === null
        ? { handshakeTimeoutMs: undefined }
        : {}),
    ...(typeof patch.idleTimeoutMs === "number"
      ? { idleTimeoutMs: patch.idleTimeoutMs }
      : patch.idleTimeoutMs === null
        ? { idleTimeoutMs: undefined }
        : {}),
    ...(typeof patch.totalTimeoutMs === "number"
      ? { totalTimeoutMs: patch.totalTimeoutMs }
      : patch.totalTimeoutMs === null
        ? { totalTimeoutMs: undefined }
        : {}),
    ...(typeof patch.allowInBandFallback === "boolean"
      ? { allowInBandFallback: patch.allowInBandFallback }
      : {}),
    ...(patch.brand !== undefined &&
    isHarnessBrand(patch.brand) &&
    !base.builtin
      ? { brand: patch.brand }
      : {}),
  };
  return normalizeProfile(merged);
}
