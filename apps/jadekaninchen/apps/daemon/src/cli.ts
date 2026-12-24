#!/usr/bin/env node
import fs from "node:fs";
import {
  ConfigStore,
  getGlobalPaths,
  resolveHomeDir,
  sleep,
} from "@jadekaninchen/core";
import { installProcessErrorGuards, JadekaninchenDaemon } from "./daemon.js";
import { readPidFile, verifyDaemonPid } from "./pid-guard.js";

const SHELL_GONE_STOP_TIMEOUT_MS = 5_000;

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function getControlConnection(
  homeDir: string,
  flags: Record<string, string | boolean>,
): { url: string; token: string } {
  const info = readPidFile(getGlobalPaths(homeDir).pidFile);
  let host = typeof flags.host === "string" ? flags.host : "127.0.0.1";
  let port = typeof flags.port === "string" ? Number(flags.port) : 17890;
  if (!flags.host && !flags.port && info) {
    if (info.host) host = info.host;
    if (info.port) port = info.port;
  }
  return { url: `http://${host}:${port}`, token: info?.token ?? "" };
}

function printHelp(): void {
  console.log(`Jadekaninchen CLI (jk)

Usage:
  jk start [--host 127.0.0.1] [--port 17890] [--home <dir>]
  jk stop [--home <dir>]
  jk status [--home <dir>]
  jk logs [--limit 50] [--account <id>] [--home <dir>]
  jk account add --label <name> --key <account_key> [--preset opencode-acp] [--api-base <url>] [--llm-key <key>]
  jk account list [--home <dir>]
  jk preset add --id <id> --name <name> --type <acp|direct-llm> [--command <cmd>] [--args "acp"] [--base-url <url>] [--model <model>]
  jk preset list [--home <dir>]
`);
}

async function main(): Promise<void> {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];
  const sub = positional[1];
  const homeDir = resolveHomeDir(
    typeof flags.home === "string" ? flags.home : undefined,
  );

  if (!cmd || cmd === "help" || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "start") {
    const envControlToken = process.env.JK_CONTROL_TOKEN?.trim() || undefined;
    const managedByDesktop = Boolean(envControlToken);
    const omitTokenFromPidFile = process.env.JK_OMIT_PID_TOKEN === "1";
    const daemon = new JadekaninchenDaemon({
      homeDir,
      host: typeof flags.host === "string" ? flags.host : undefined,
      port: typeof flags.port === "string" ? Number(flags.port) : undefined,
      controlToken: envControlToken,
      omitTokenFromPidFile,
      onLog: (entry) => {
        if (!managedByDesktop) {
          console.log(
            `[${entry.ts}] [${entry.level.toUpperCase()}] [${entry.scope}${entry.accountId ? `:${entry.accountId}` : ""}] ${entry.message}`,
          );
        }
      },
    });
    const detachErrorGuards = installProcessErrorGuards((kind, err) => {
      daemon.accountManager.log({
        level: "error",
        scope: "process",
        message: `Captured unhandled error (${kind}); daemon stays running: ${err.message}`,
      });
      console.error(`[process:${kind}]`, err);
    });
    const addr = await daemon.start();
    if (process.env.JK_EXIT_ON_STDIN_CLOSE === "1") {
      // The desktop shell holds the other end of this pipe, so it closes however the shell
      // ends (including a crash). Error guards stay on and nothing is printed, because
      // stdout and stderr are broken pipes by then.
      const stopWithShell = () => {
        void Promise.race([
          daemon.stop(),
          sleep(SHELL_GONE_STOP_TIMEOUT_MS, true),
        ]).finally(() => process.exit(0));
      };
      process.stdin.once("close", stopWithShell);
      process.stdin.resume();
    }
    if (managedByDesktop) {
      // Structured stdout handshake for the desktop shell (never prints token!)
      process.stdout.write(
        `JK_DAEMON_READY ${JSON.stringify({
          host: addr.host,
          port: addr.port,
          version: daemon.version,
          pid: process.pid,
        })}\n`,
      );
    } else {
      console.log(
        `Jadekaninchen daemon running (v${daemon.version}): ${addr.url}`,
      );
      console.log("Press Ctrl+C to stop the daemon.");
    }

    const shutdown = async () => {
      console.log(
        "\nStopping Jadekaninchen gracefully (closing connections and ACP process trees)...",
      );
      detachErrorGuards();
      await daemon.stop();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
    return;
  }

  if (cmd === "stop") {
    const { url, token } = getControlConnection(homeDir, flags);
    try {
      const res = await fetch(`${url}/api/shutdown`, {
        method: "POST",
        headers: token ? { "x-jk-token": token } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        console.log("Sent shutdown request to daemon.");
        return;
      }
    } catch {
      // fallback to verified pid file check
    }
    const pidFile = getGlobalPaths(homeDir).pidFile;
    const info = readPidFile(pidFile);
    if (info?.pid) {
      const check = verifyDaemonPid(info);
      if (check.match) {
        try {
          process.kill(info.pid, "SIGTERM");
          console.log(
            `Verified daemon process identity and sent SIGTERM to PID ${info.pid}.`,
          );
          return;
        } catch {
          // process exited between verify and kill
        }
      } else {
        console.warn(
          `Skipped SIGTERM: PID ${info.pid} identity check failed (${check.reason}); removing stale daemon.pid.`,
        );
      }
    }
    if (fs.existsSync(pidFile)) {
      fs.unlinkSync(pidFile);
    }
    console.log("No running Jadekaninchen daemon detected.");
    return;
  }

  if (cmd === "status") {
    const { url, token } = getControlConnection(homeDir, flags);
    try {
      const res = await fetch(`${url}/api/status`, {
        headers: token ? { "x-jk-token": token } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        pid: number;
        uptimeSec: number;
        homeDir: string;
        accounts: Array<{
          id: string;
          label: string;
          presetId: string;
          runtime: {
            syncState: string;
            platformAccountId: string | null;
            lastError: string | null;
          };
        }>;
      };
      console.log(
        `Running (PID=${data.pid}, uptime=${Math.floor(data.uptimeSec)}s, home=${data.homeDir})`,
      );
      if (data.accounts.length === 0) {
        console.log(
          "No accounts configured. Run `jk account add --label <name> --key <account_key>` to add one.",
        );
      } else {
        for (const a of data.accounts) {
          const err = a.runtime.lastError
            ? ` | error: ${a.runtime.lastError}`
            : "";
          console.log(
            `- ${a.label} (${a.id}) preset=${a.presetId} state=${a.runtime.syncState} platformId=${a.runtime.platformAccountId ?? "-"}${err}`,
          );
        }
      }
    } catch {
      console.log(`Daemon is not running (${url} unreachable).`);
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "logs") {
    const limit = typeof flags.limit === "string" ? Number(flags.limit) : 50;
    const accountId =
      typeof flags.account === "string" ? flags.account : undefined;
    const { url, token } = getControlConnection(homeDir, flags);
    try {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (accountId) qs.set("accountId", accountId);
      const res = await fetch(`${url}/api/logs?${qs.toString()}`, {
        headers: token ? { "x-jk-token": token } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        logs: Array<{
          ts: string;
          level: string;
          scope: string;
          accountId?: string;
          message: string;
        }>;
      };
      for (const l of data.logs) {
        console.log(
          `[${l.ts}] [${l.level.toUpperCase()}] [${l.scope}${l.accountId ? `:${l.accountId}` : ""}] ${l.message}`,
        );
      }
      return;
    } catch {
      // Fallback to reading local daemon.log tail if daemon is stopped.
      const logFile = getGlobalPaths(homeDir).logFile;
      if (fs.existsSync(logFile)) {
        const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
        console.log(lines.slice(-limit).join("\n"));
      } else {
        console.log("No log entries yet.");
      }
    }
    return;
  }

  if (cmd === "account" && sub === "add") {
    const label = typeof flags.label === "string" ? flags.label : "";
    const key = typeof flags.key === "string" ? flags.key : "";
    const presetId =
      typeof flags.preset === "string" ? flags.preset : "opencode-acp";
    const apiBase =
      typeof flags["api-base"] === "string" ? flags["api-base"] : undefined;
    const llmKey =
      typeof flags["llm-key"] === "string" ? flags["llm-key"] : undefined;
    if (!label || !key) {
      console.error(
        "Missing required arguments: --label <name> --key <account_key>",
      );
      process.exitCode = 1;
      return;
    }
    const store = new ConfigStore(homeDir);
    const created = store.addAccount({
      label,
      accountKey: key,
      presetId,
      apiBase,
      llmApiKey: llmKey,
    });
    console.log(
      `Added account ${created.label} (id=${created.id}, preset=${created.presetId}, apiBase=${created.apiBase}); account_key stored in 0600 secrets.json.`,
    );
    return;
  }

  if (cmd === "account" && sub === "list") {
    const store = new ConfigStore(homeDir);
    const list = store.listAccountPublicViews();
    if (list.length === 0) {
      console.log("No accounts configured.");
      return;
    }
    for (const a of list) {
      console.log(
        `- ${a.id} | ${a.label} | preset=${a.presetId} | key=${a.hasAccountKey ? "configured" : "missing"} | ${a.apiBase}`,
      );
    }
    return;
  }

  if (cmd === "preset" && sub === "add") {
    const id = typeof flags.id === "string" ? flags.id : "";
    const name = typeof flags.name === "string" ? flags.name : id;
    const type = flags.type === "direct-llm" ? "direct-llm" : "acp";
    if (!id) {
      console.error("Missing required argument: --id <presetId>");
      process.exitCode = 1;
      return;
    }
    const store = new ConfigStore(homeDir);
    if (type === "acp") {
      const command = typeof flags.command === "string" ? flags.command : "";
      const argsStr = typeof flags.args === "string" ? flags.args : "";
      if (!command) {
        console.error("ACP preset requires --command <executable>");
        process.exitCode = 1;
        return;
      }
      const model = typeof flags.model === "string" ? flags.model.trim() : "";
      store.upsertPreset({
        id,
        name,
        type: "acp",
        command,
        args: argsStr ? argsStr.split(/\s+/).filter(Boolean) : [],
        model: model || undefined,
        idleTimeoutMs: 45_000,
        totalTimeoutMs: 180_000,
      });
    } else {
      store.upsertPreset({
        id,
        name,
        type: "direct-llm",
        baseUrl:
          typeof flags["base-url"] === "string"
            ? flags["base-url"]
            : "https://api.deepseek.com/v1",
        model: typeof flags.model === "string" ? flags.model : "deepseek-chat",
        apiKeyEnv: "JADEKANINCHEN_LLM_API_KEY",
      });
    }
    console.log(`Saved preset ${id} (${type}).`);
    return;
  }

  if (cmd === "preset" && sub === "list") {
    const store = new ConfigStore(homeDir);
    for (const p of store.listPresets()) {
      const detail =
        p.type === "acp"
          ? `${p.command} ${p.args.join(" ")}${p.model ? ` [model=${p.model}]` : ""}`
          : `${p.baseUrl} (${p.model})`;
      console.log(`- ${p.id} [${p.type}] ${p.name}: ${detail}`);
    }
    return;
  }

  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(
    "Command failed:",
    err instanceof Error ? err.message : String(err),
  );
  process.exitCode = 1;
});
