import { readEnvValue, resolveCommandPath } from "./agent-probe.js";

export interface ResolvedSpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

function quoteBatchArgument(arg: string): string {
  if (/[\r\n]/.test(arg)) {
    throw new Error(
      "ACP command arguments cannot contain line breaks on Windows",
    );
  }
  let quoted = '"';
  let backslashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      backslashes += 1;
      continue;
    }
    if (char === '"') {
      quoted += "\\".repeat(backslashes * 2) + '""';
    } else {
      quoted += "\\".repeat(backslashes) + char;
    }
    backslashes = 0;
  }
  quoted += `${"\\".repeat(backslashes * 2)}"`;
  // `%VAR%` expands even inside quotes; `%cd:~,%` is an empty substring that breaks expansion.
  return quoted.replace(/%/g, "%%cd:~,%");
}

function quoteBatchCommand(command: string): string {
  if (/[\r\n]/.test(command)) {
    throw new Error("ACP command cannot contain line breaks on Windows");
  }
  return `"${command.replace(/%/g, "%%cd:~,%")}"`;
}

/**
 * Resolves a preset command for spawning. On Windows, Node cannot execute `.cmd`/`.bat`
 * batch shims directly (e.g. npm/pnpm-installed CLIs found on PATH or via probing), so route
 * batch files through `cmd.exe` with arguments quoted for cmd's second parse of `%*`.
 * Bare commands fall back to known installer paths and Start Menu shortcuts when PATH misses.
 */
export function resolveSpawnSpec(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  } = {},
): ResolvedSpawnSpec {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const probeEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (platform === "win32") {
      const upper = key.toUpperCase();
      for (const existing of Object.keys(probeEnv)) {
        if (existing.toUpperCase() === upper) delete probeEnv[existing];
      }
    }
    probeEnv[key] = value;
  }
  const resolved = resolveCommandPath(command, {
    env: probeEnv,
    cwd: options.cwd,
    platform,
  });
  if (platform !== "win32") {
    return resolved ? { command: resolved.path, args } : { command, args };
  }
  if (!resolved) return { command, args };
  if (!/\.(cmd|bat)$/i.test(resolved.path)) {
    return { command: resolved.path, args };
  }

  // Batch files re-parse `%*`, so keep meta chars inside double quotes instead of caret escaping.
  const cmdLine = [
    quoteBatchCommand(resolved.path),
    ...args.map(quoteBatchArgument),
  ].join(" ");
  return {
    command: readEnvValue(env, "COMSPEC") || "cmd.exe",
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  };
}
