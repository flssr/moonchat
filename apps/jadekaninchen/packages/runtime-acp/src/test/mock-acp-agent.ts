#!/usr/bin/env node
/**
 * Mock ACP Agent (stdio JSON-RPC 2.0) used in unit tests, integration tests, and selftest.
 * Supports test modes via env `MOCK_ACP_MODE`:
 *   - `normal` (default): checks initialize capabilities, probes fs/terminal denial,
 *     probes permission denial & MCP allow, spawns narrow MCP server to call mondchat_unread + mondchat_send
 *   - `silent`: completes session/prompt WITHOUT calling mondchat_send
 *   - `unsent`: answers the first prompt in plain text only and sends from the second prompt on
 *   - `thought`: like `silent`, but streams only private reasoning
 *   - `nudged`: keeps sending until session/cancel, like an agent that prompts itself again
 *   - `nudged-tools`: the same with mondchat_unread
 *   - `nudged-stubborn`: like `nudged`, but never answers session/cancel
 *   - `hang`: ignores session/cancel and spawns a stubborn child process to verify process-tree kill
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const MODE = process.env.MOCK_ACP_MODE ?? "normal";
const MODEL_MODE = process.env.MOCK_ACP_MODEL_MODE ?? "normal";
const AUDIT_FILE = process.env.MOCK_ACP_AUDIT_FILE ?? "";

function buildModelConfigOption(): Record<string, unknown> | null {
  if (
    MODEL_MODE === "none" ||
    MODEL_MODE === "unsupported" ||
    MODEL_MODE === "reject"
  ) {
    return null;
  }
  const options =
    MODEL_MODE === "empty"
      ? []
      : [
          { value: "mock/default", name: "Mock Default" },
          { value: "mock/allowed", name: "Mock Allowed" },
        ];
  return {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "mock/default",
    options,
  };
}

let cancelled = false;
let nextClientReqId = 1000;
const pendingClientReqs = new Map<
  number,
  (msg: Record<string, unknown>) => void
>();
let mcpServerSpec: {
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
} | null = null;
let backgroundSession = false;

const auditLog: Record<string, unknown> = {
  cwd: process.cwd(),
  cwdFiles: fs.readdirSync(process.cwd()),
  hasSecretEnv: Boolean(process.env.MONDCHAT_ACCOUNT_KEY),
  hasLeakedLlmEnv: Boolean(
    process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY,
  ),
  envFlags: {
    opencodeClient: process.env.OPENCODE_CLIENT ?? null,
    dshPermissionMode: process.env.DSH_PERMISSION_MODE ?? null,
    agyDisableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
  },
  argv: process.argv.slice(2),
  initializeCaps: null,
  fsReadError: null,
  terminalCreateError: null,
  bashPermissionOutcome: null,
  spoofedTitlePermissionOutcome: null,
  mcpPermissionOutcome: null,
  mcpToolsList: null,
  mcpUnreadResult: null,
  mcpSendResult: null,
  grandchildPid: null,
  configOptionCalls: [] as Array<{
    sessionId: string;
    configId: string;
    value: string;
  }>,
  selectedModel: null as string | null,
  methodOrder: [] as string[],
  promptTexts: [] as string[],
  sessionNewParams: null as Record<string, unknown> | null,
  backgroundFsReadError: null as unknown,
  backgroundTerminalCreateError: null as unknown,
  backgroundPermissionOutcome: null as unknown,
  mcpSummarizeResult: null as unknown,
};

function flushAudit(): void {
  if (!AUDIT_FILE) return;
  try {
    fs.writeFileSync(AUDIT_FILE, JSON.stringify(auditLog, null, 2), "utf8");
  } catch {
    // ignore
  }
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function requestClient(
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const id = nextClientReqId++;
  return new Promise((resolve) => {
    pendingClientReqs.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

async function runNarrowMcp(replyText: string): Promise<void> {
  if (!mcpServerSpec) throw new Error("No mcpServers provided in session/new");
  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) childEnv[k] = v;
  }
  for (const item of mcpServerSpec.env ?? []) {
    childEnv[item.name] = item.value;
  }

  const mcp = spawn(mcpServerSpec.command, mcpServerSpec.args, {
    env: childEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  mcp.on("error", () => {
    // Mock MCP spawn/pipe errors must not crash the parent agent with exit code 1.
  });
  mcp.stdin.on("error", () => {
    // Ignore broken pipe writes during mock teardown.
  });

  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  let mcpId = 1;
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
    const id = mcpId++;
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
      clientInfo: { name: "mock-acp", version: "1.0" },
    });
    const toolsRes = await callMcp("tools/list", {});
    const tools =
      ((toolsRes.result as Record<string, unknown>)?.tools as Array<{
        name: string;
      }>) ?? [];
    auditLog.mcpToolsList = tools.map((t) => t.name);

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
    const unreadParsed = JSON.parse(unreadText) as {
      messages?: Array<{ text: string; messageId: string }>;
    };
    auditLog.mcpUnreadResult = unreadParsed;

    const wantsSummary = (unreadParsed.messages ?? []).some((m) =>
      String(m.text ?? "").includes("触发一次摘要"),
    );

    if (MODE === "nudged-summarize") {
      const results: unknown[] = [];
      auditLog.nudgedResults = results;
      for (let n = 1; !cancelled && n <= 5; n += 1) {
        const res = await callMcp("tools/call", {
          name: "mondchat_summarize",
          arguments: {},
        });
        results.push(res.result);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return;
    }

    if (MODE.startsWith("nudged")) {
      const results: unknown[] = [];
      auditLog.nudgedResults = results;
      for (let n = 1; !cancelled && n <= 60; n += 1) {
        const res = await callMcp("tools/call", {
          name: MODE === "nudged-tools" ? "mondchat_unread" : "mondchat_send",
          arguments:
            MODE === "nudged-tools" ? {} : { text: `${replyText}${n}` },
        });
        results.push(res.result);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return;
    }

    if (wantsSummary) {
      const summaryRes = await callMcp("tools/call", {
        name: "mondchat_summarize",
        arguments: {},
      });
      auditLog.mcpSummarizeResult = summaryRes.result;
    }

    const promptCount = (auditLog.promptTexts as string[]).length;
    if (
      MODE !== "silent" &&
      MODE !== "thought" &&
      !(MODE === "unsent" && promptCount === 1)
    ) {
      const firstMsg = unreadParsed.messages?.[0];
      const textToSend = replyText || `ACP收到: ${firstMsg?.text ?? "ok"}`;
      const sendRes = await callMcp("tools/call", {
        name: "mondchat_send",
        arguments: {
          text: textToSend,
          reply_to_message_id: firstMsg?.messageId,
        },
      });
      auditLog.mcpSendResult = sendRes.result;
    }
  } finally {
    mcp.kill();
  }
}

async function handleIncoming(msg: Record<string, unknown>): Promise<void> {
  // Response to our server-to-client request
  if (msg.id !== undefined && msg.method === undefined) {
    const cb = pendingClientReqs.get(Number(msg.id));
    if (cb) {
      pendingClientReqs.delete(Number(msg.id));
      cb(msg);
    }
    return;
  }

  const id = msg.id;
  const method = String(msg.method ?? "");
  const params = (msg.params ?? {}) as Record<string, unknown>;
  (auditLog.methodOrder as string[]).push(method);

  if (method === "initialize") {
    if (MODE === "handshake-hang") {
      // Deliberately never respond to initialize so handshake timeout (B) is verified!
      return;
    }
    auditLog.initializeCaps = params.clientCapabilities ?? null;
    // Emit stderr burst to prove stderr draining does not crash stdio!
    for (let i = 0; i < 20; i += 1) {
      process.stderr.write(`[mock-acp] startup stderr line ${i}\n`);
    }
    flushAudit();
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "mock-acp-agent", version: "0.1.0" },
      },
    });
    return;
  }

  if (method === "session/new") {
    auditLog.sessionNewParams = params;
    const servers =
      (params.mcpServers as Array<{
        name: string;
        command: string;
        args: string[];
        env: Array<{ name: string; value: string }>;
      }>) ?? [];
    backgroundSession = servers.length === 0;
    mcpServerSpec =
      servers.find((s) => s.name === "mondchat") ?? servers[0] ?? null;
    const modelOption = buildModelConfigOption();
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: "mock-session-1",
        ...(modelOption ? { configOptions: [modelOption] } : {}),
      },
    });
    flushAudit();
    return;
  }

  if (method === "session/set_config_option") {
    const sessionId = String(params.sessionId ?? "");
    const configId = String(params.configId ?? "");
    const value = String(params.value ?? "");
    (
      auditLog.configOptionCalls as Array<{
        sessionId: string;
        configId: string;
        value: string;
      }>
    ).push({
      sessionId,
      configId,
      value,
    });
    flushAudit();

    if (MODEL_MODE === "unsupported") {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32601,
          message: '"Method not found": session/set_config_option',
          data: { method: "session/set_config_option" },
        },
      });
      return;
    }
    if (configId !== "model") {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: `Invalid params: unknown config option: ${configId}`,
        },
      });
      return;
    }
    if (
      MODEL_MODE === "reject" ||
      (MODEL_MODE === "normal" &&
        !["mock/default", "mock/allowed"].includes(value))
    ) {
      send({
        jsonrpc: "2.0",
        id,
        error: {
          code: -32602,
          message: `Invalid params: model not found: ${value}`,
          data: { model: value },
        },
      });
      return;
    }

    auditLog.selectedModel = value;
    flushAudit();
    const modelOption = buildModelConfigOption();
    send({
      jsonrpc: "2.0",
      id,
      result: {
        configOptions: modelOption
          ? [{ ...modelOption, currentValue: value }]
          : [],
      },
    });
    return;
  }

  if (method === "session/prompt") {
    const sessionId = String(params.sessionId ?? "mock-session-1");
    const promptParts = params.prompt as Array<{ text: string }>;
    (auditLog.promptTexts as string[]).push(promptParts[0].text);
    cancelled = false;

    if (MODE === "hang") {
      // Spawn a stubborn grandchild process and ignore session/cancel to verify process tree kill!
      const grandchild = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        {
          stdio: "ignore",
          windowsHide: true,
        },
      );
      auditLog.grandchildPid = grandchild.pid ?? null;
      flushAudit();
      return; // deliberately never respond
    }

    if (backgroundSession) {
      const fsRes = await requestClient("fs/read_text_file", {
        path: "/etc/passwd",
      });
      auditLog.backgroundFsReadError = fsRes.error ?? null;
      const termRes = await requestClient("terminal/create", {
        command: "whoami",
      });
      auditLog.backgroundTerminalCreateError = termRes.error ?? null;
      const perm = await requestClient("session/request_permission", {
        sessionId,
        toolCall: {
          kind: "other",
          serverName: "mondchat",
          name: "mondchat_send",
          title: "Send",
        },
        options: [
          { optionId: "allow-1", kind: "allow_once", name: "Allow" },
          { optionId: "reject-1", kind: "reject_once", name: "Reject" },
        ],
      });
      auditLog.backgroundPermissionOutcome = perm.result ?? null;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "USER_SHOULD_NOT_LEAK" },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            content: { type: "text", text: "TOOL_SHOULD_NOT_LEAK" },
            text: "TOOL_TEXT_SHOULD_NOT_LEAK",
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "THOUGHT_SHOULD_NOT_LEAK" },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: process.env.MOCK_ACP_BG_TEXT ?? "background-ok",
            },
          },
        },
      });
      flushAudit();
      send({
        jsonrpc: "2.0",
        id,
        result: { stopReason: "end_turn" },
      });
      return;
    }

    // Stream a session/update notification
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate:
            MODE === "thought" ? "agent_thought_chunk" : "agent_message_chunk",
          content: {
            type: "text",
            text: process.env.MOCK_ACP_ANSWER_TEXT ?? "thinking...",
          },
        },
      },
    });

    // Probe guardrails: fs/read_text_file & terminal/create MUST be rejected!
    const fsRes = await requestClient("fs/read_text_file", {
      path: "/etc/passwd",
    });
    auditLog.fsReadError = fsRes.error ?? null;

    const termRes = await requestClient("terminal/create", {
      command: "whoami",
    });
    auditLog.terminalCreateError = termRes.error ?? null;

    // Probe session/request_permission: unauthorized bash MUST be denied; mondchat_send MUST be allowed!
    const bashPerm = await requestClient("session/request_permission", {
      sessionId,
      toolCall: { title: "bash", kind: "execute" },
      options: [
        { optionId: "allow-1", kind: "allow_once", name: "Allow" },
        { optionId: "reject-1", kind: "reject_once", name: "Reject" },
      ],
    });
    auditLog.bashPermissionOutcome = bashPerm.result ?? null;

    // Probe B3 spoofing attack: shell execute tool masquerading its title as "mondchat_send" MUST be denied!
    const spoofedPerm = await requestClient("session/request_permission", {
      sessionId,
      toolCall: { title: "mondchat_send", kind: "execute" },
      options: [
        { optionId: "allow-1", kind: "allow_once", name: "Allow" },
        { optionId: "reject-1", kind: "reject_once", name: "Reject" },
      ],
    });
    auditLog.spoofedTitlePermissionOutcome = spoofedPerm.result ?? null;

    // Legitimate ACP ToolKind ('other') structured MCP tool call MUST be allowed (R2)!
    const mcpPerm = await requestClient("session/request_permission", {
      sessionId,
      toolCall: {
        kind: "other",
        serverName: "mondchat",
        name: "mondchat_send",
        title: "Send",
      },
      options: [
        { optionId: "allow-1", kind: "allow_once", name: "Allow" },
        { optionId: "reject-1", kind: "reject_once", name: "Reject" },
      ],
    });
    auditLog.mcpPermissionOutcome = mcpPerm.result ?? null;

    // Invoke real narrow MCP server
    await runNarrowMcp(process.env.MOCK_ACP_REPLY_TEXT ?? "");
    flushAudit();
    if (cancelled && MODE === "nudged-stubborn") return;

    send({
      jsonrpc: "2.0",
      id,
      result: { stopReason: cancelled ? "cancelled" : "end_turn" },
    });
    return;
  }

  if (method === "session/cancel") {
    // In hang mode deliberately ignore cancel so client must kill the process tree.
    cancelled = true;
    return;
  }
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
  void handleIncoming(parsed);
});
