import fs from "node:fs";
import path from "node:path";

export interface ResolvedSpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

function findFile(base: string, pathExt: string[]): string | undefined {
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  if (path.extname(base)) return undefined;
  for (const ext of pathExt) {
    const candidate = `${base}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
      return candidate;
  }
  return undefined;
}

function resolveWindowsCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd?: string,
): string | undefined {
  const pathExt = (readEnv(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter(Boolean);

  if (/[\\/]/.test(command) || /^[a-zA-Z]:/.test(command)) {
    const base = path.isAbsolute(command)
      ? command
      : path.resolve(cwd ?? process.cwd(), command);
    return findFile(base, pathExt);
  }

  const pathValue = readEnv(env, "PATH") ?? "";
  for (const rawDir of pathValue.split(";")) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const found = findFile(path.join(dir, command), pathExt);
    if (found) return found;
  }
  return undefined;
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
 * batch shims directly (e.g. npm/pnpm-installed CLIs found on PATH), so route batch files
 * through `cmd.exe` with arguments quoted for cmd's second parse of `%*` (BatBadBut-safe).
 * POSIX and direct executables are returned unchanged.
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
  if (platform !== "win32") return { command, args };

  const env = options.env ?? process.env;
  const resolved = resolveWindowsCommand(command, env, options.cwd);
  if (!resolved || !/\.(cmd|bat)$/i.test(resolved)) return { command, args };

  // Batch files re-parse `%*`, so keep meta chars inside double quotes instead of caret escaping.
  const cmdLine = [
    quoteBatchCommand(resolved),
    ...args.map(quoteBatchArgument),
  ].join(" ");
  return {
    command: readEnv(env, "COMSPEC") || "cmd.exe",
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${cmdLine}"`],
    windowsVerbatimArguments: true,
  };
}
