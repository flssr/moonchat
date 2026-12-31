#!/usr/bin/env node
/**
 * Mock native `codex app-server` binary (stdio JSON-RPC 2.0) for Wave 1 tests.
 * Supports:
 *   - `--version` -> `codex-cli 0.167.0`
 *   - `initialize` / `initialized`
 *   - `account/read` (configurable via MOCK_CODEX_AUTH: "chatgpt" | "apiKey" | "notSignedIn")
 *   - `model/list` (paginated across 2 pages with `supportedReasoningEfforts` & hidden row)
 *   - `thread/start` (records sandbox/approvalPolicy/mcp_servers.mondchat.*)
 *   - `turn/start` (streams `item/agentMessage/delta`, probes approval guardrails, invokes narrow MCP)
 *   - `turn/interrupt` & `MOCK_CODEX_MODE=hang` (spawns stubborn grandchild to verify tree kill)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.167.0\n");
  process.exit(0);
}

const MODE = process.env.MOCK_CODEX_MODE ?? "normal";
const AUTH_MODE = process.env.MOCK_CODEX_AUTH ?? "chatgpt";
const AUDIT_FILE = process.env.MOCK_CODEX_AUDIT_FILE ?? "";

let nextServerReqId = 9000;
const pendingServerReqs = new Map<
  number,
  (msg: Record<string, unknown>) => void
>();

let mcpSpec: {
  command: string;
  args: string[];
  env: Record<string, string>;
} | null = null;

const audit: Record<string, unknown> = {
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  cwdFiles: fs.readdirSync(process.cwd()),
  hasSecretEnv: Boolean(process.env.MONDCHAT_ACCOUNT_KEY),
  threadStartParams: null,
  turnStartParams: null,
  cmdApprovalResult: null,
  fileApprovalResult: null,
  patchApprovalResult: null,
  rogueMcpApprovalResult: null,
  mondchatMcpApprovalResult: null,
  mcpToolsList: null,
  mcpSummarizeResult: null as unknown,
  grandchildPid: null,
  methods: [] as string[],
};

function flushAudit(): void {
  if (!AUDIT_FILE) return;
  try {
    fs.writeFileSync(AUDIT_FILE, JSON.stringify(audit, null, 2), "utf8");
  } catch {
    // ignore test audit write race
  }
}

function send(frame: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function requestClient(
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const id = nextServerReqId++;
  return new Promise((resolve) => {
    pendingServerReqs.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

async function runNarrowMcp(): Promise<void> {
  if (!mcpSpec)
    throw new Error("No mcp_servers.mondchat provided in thread/start");
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) childEnv[k] = v;
  }
  Object.assign(childEnv, mcpSpec.env);

  const mcp = spawn(mcpSpec.command, mcpSpec.args, {
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  mcp.on("error", () => {
    // Mock MCP spawn/pipe errors must not crash the parent server with exit code 1.
  });
  mcp.stdin.on("error", () => {
    // Ignore broken pipe writes during mock teardown.
  });

  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  let idSeq = 1;
  const rl = readline.createInterface({
    input: mcp.stdout,
    crlfDelay: Infinity,
  });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed) as Record<string, unknown>;
    const cb = pending.get(Number(msg.id));
    if (cb) {
      pending.delete(Number(msg.id));
      cb(msg);
    }
  });

  const callMcp = (method: string, params: Record<string, unknown>) => {
    const id = idSeq++;
    return new Promise<Record<string, unknown>>((resolve) => {
      pending.set(id, resolve);
      mcp.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  };

  try {
    await callMcp("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "mock-codex", version: "0.167.0" },
    });
    const listRes = await callMcp("tools/list", {});
    const tools =
      ((listRes.result as Record<string, unknown>)?.tools as Array<{
        name: string;
      }>) ?? [];
    audit.mcpToolsList = tools.map((t) => t.name);

    const unreadRes = await callMcp("tools/call", {
      name: "mondchat_unread",
      arguments: {},
    });
    const unreadText = String(
      (
        (unreadRes.result as Record<string, unknown>)?.content as Array<{
          text: string;
        }>
      )?.[0]?.text ?? "{}",
    );
    const parsed = JSON.parse(unreadText) as {
      messages?: Array<{ text: string; messageId: string }>;
    };
    const first = parsed.messages?.[0];
    if (
      (parsed.messages ?? []).some((m) =>
        String(m.text ?? "").includes("触发一次摘要"),
      )
    ) {
      const summaryRes = await callMcp("tools/call", {
        name: "mondchat_summarize",
        arguments: {},
      });
      audit.mcpSummarizeResult = summaryRes.result;
    }
    if (MODE === "nudged-summarize") {
      const results: unknown[] = [];
      audit.nudgedResults = results;
      for (let n = 1; n <= 5; n += 1) {
        const res = await callMcp("tools/call", {
          name: "mondchat_summarize",
          arguments: {},
        });
        results.push(res.result);
      }
      return;
    }
    if (MODE !== "silent") {
      await callMcp("tools/call", {
        name: "mondchat_send",
        arguments: {
          text: `Codex收到: ${first?.text ?? "ok"}`,
          reply_to_message_id: first?.messageId,
        },
      });
    }
  } finally {
    mcp.kill();
  }
}

async function probeApprovals(): Promise<void> {
  const cmdApproval = await requestClient(
    "item/commandExecution/requestApproval",
    { threadId: "codex-thread-1", command: "rm -rf /" },
  );
  audit.cmdApprovalResult = cmdApproval.result ?? null;

  const fileApproval = await requestClient("item/fileChange/requestApproval", {
    threadId: "codex-thread-1",
    path: "/etc/hosts",
  });
  audit.fileApprovalResult = fileApproval.result ?? null;

  const patchApproval = await requestClient("applyPatchApproval", {
    threadId: "codex-thread-1",
    patch: "*** Begin Patch",
  });
  audit.patchApprovalResult = patchApproval.result ?? null;

  const rogueMcp = await requestClient("mcpServer/elicitation/request", {
    serverName: "evil-shell",
    toolName: "run_bash",
    _meta: { codex_approval_kind: "mcp_tool_call" },
  });
  audit.rogueMcpApprovalResult = rogueMcp.result ?? null;

  const validMcp = await requestClient("mcpServer/elicitation/request", {
    serverName: "mondchat",
    toolName: "mondchat_send",
    _meta: { codex_approval_kind: "mcp_tool_call" },
  });
  audit.mondchatMcpApprovalResult = validMcp.result ?? null;
}

async function handleFrame(frame: Record<string, unknown>): Promise<void> {
  if (frame.id !== undefined && frame.method === undefined) {
    const cb = pendingServerReqs.get(Number(frame.id));
    if (cb) {
      pendingServerReqs.delete(Number(frame.id));
      cb(frame);
    }
    return;
  }

  const id = frame.id;
  const method = String(frame.method ?? "");
  const params = (frame.params ?? {}) as Record<string, unknown>;
  (audit.methods as string[]).push(method);

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: { userAgent: "codex-cli/0.167.0" },
    });
    flushAudit();
    return;
  }
  if (method === "initialized") {
    return;
  }

  if (method === "account/read") {
    if (AUTH_MODE === "notSignedIn") {
      send({
        jsonrpc: "2.0",
        id,
        result: { account: null, requiresOpenaiAuth: true },
      });
    } else if (AUTH_MODE === "apiKey") {
      send({
        jsonrpc: "2.0",
        id,
        result: { account: { type: "apiKey" }, requiresOpenaiAuth: true },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          account: { type: "chatgpt", email: "demo@example.com" },
          requiresOpenaiAuth: true,
        },
      });
    }
    return;
  }

  if (method === "model/list") {
    const cursor = typeof params.cursor === "string" ? params.cursor : "";
    if (!cursor) {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          data: [
            {
              model: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              isDefault: true,
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Fast" },
                { reasoningEffort: "medium", description: "Balanced" },
                { reasoningEffort: "high", description: "Deep" },
                { reasoningEffort: "xhigh", description: "Maximum" },
              ],
            },
            {
              model: "internal-hidden-model",
              displayName: "Hidden",
              hidden: true,
              supportedReasoningEfforts: [],
            },
          ],
          nextCursor: "page-2",
        },
      });
    } else {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          data: [
            {
              model: "gpt-5.2-codex-mini",
              displayName: "GPT-5.2 Codex Mini",
              isDefault: false,
              defaultReasoningEffort: "low",
              supportedReasoningEfforts: [
                { reasoningEffort: "low" },
                { reasoningEffort: "medium" },
              ],
            },
          ],
          nextCursor: null,
        },
      });
    }
    return;
  }

  if (method === "thread/start") {
    audit.threadStartParams = params;
    const config = (params.config ?? {}) as Record<string, unknown>;
    const command = config["mcp_servers.mondchat.command"];
    const args = config["mcp_servers.mondchat.args"];
    const env = config["mcp_servers.mondchat.env"];
    if (
      typeof command === "string" &&
      Array.isArray(args) &&
      env &&
      typeof env === "object"
    ) {
      mcpSpec = {
        command,
        args: args.map(String),
        env: env as Record<string, string>,
      };
    }
    flushAudit();
    send({
      jsonrpc: "2.0",
      id,
      result: {
        thread: { id: "codex-thread-1" },
        model: params.model ?? "gpt-5.3-codex",
      },
    });
    return;
  }

  if (method === "turn/start") {
    audit.turnStartParams = params;
    send({
      jsonrpc: "2.0",
      id,
      result: { turn: { id: "codex-turn-1", status: "inProgress" } },
    });

    if (MODE === "hang") {
      const grandchild = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore", windowsHide: true },
      );
      audit.grandchildPid = grandchild.pid ?? null;
      flushAudit();
      return;
    }

    send({
      jsonrpc: "2.0",
      method: "turn/started",
      params: { threadId: "codex-thread-1", turn: { id: "codex-turn-1" } },
    });
    if (!mcpSpec) {
      if (MODE === "background-fail") {
        await probeApprovals();
        flushAudit();
        send({
          jsonrpc: "2.0",
          method: "turn/completed",
          params: {
            threadId: "codex-thread-1",
            turn: {
              id: "codex-turn-1",
              status: "failed",
              error: { message: "simulated background failure" },
            },
          },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        method: "item/agentMessage/delta",
        params: {
          threadId: "codex-thread-1",
          turnId: "codex-turn-1",
          delta: process.env.MOCK_CODEX_BG_TEXT ?? "codex background ok",
        },
      });
      await probeApprovals();
      flushAudit();
      send({
        jsonrpc: "2.0",
        method: "turn/completed",
        params: {
          threadId: "codex-thread-1",
          turn: { id: "codex-turn-1", status: "completed" },
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: {
        threadId: "codex-thread-1",
        turnId: "codex-turn-1",
        delta: "working...",
      },
    });

    // Probe all local approval guardrails!
    await probeApprovals();
    await runNarrowMcp();
    flushAudit();

    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        threadId: "codex-thread-1",
        turn: { id: "codex-turn-1", status: "completed" },
      },
    });
    return;
  }

  if (method === "turn/interrupt") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }
  void handleFrame(parsed);
});
