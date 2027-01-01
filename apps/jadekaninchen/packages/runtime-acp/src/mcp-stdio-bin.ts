#!/usr/bin/env node
/**
 * Narrow single-conversation MCP stdio server (JSON-RPC 2.0 over newline-delimited JSON).
 * Always exposes:
 *   - `mondchat_unread`: read batched unread messages for the current conversation
 *   - `mondchat_send`: send a reply to the current conversation (not calling it = stay silent)
 * and, where the daemon allows them, the memory tools and `mondchat_call`.
 *
 * Scoped strictly via ephemeral loopback bridge (`JK_BRIDGE_URL` + `JK_BRIDGE_TOKEN`).
 */
import readline from "node:readline";

const BRIDGE_URL = process.env.JK_BRIDGE_URL ?? "";
const BRIDGE_TOKEN = process.env.JK_BRIDGE_TOKEN ?? "";
const CONV_KEY = process.env.JK_CONV_KEY ?? "unknown";
const ENABLE_MEMORY_TOOLS = process.env.JK_ENABLE_MEMORY_TOOLS === "1";

const ENABLE_CALL_TOOL = process.env.JK_ENABLE_CALL_TOOL === "1";

const BASE_TOOLS = [
  {
    name: "mondchat_unread",
    description:
      "Fetch the unread incoming messages for the current MondChat conversation. Scoped strictly to this single conversation.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "mondchat_send",
    description:
      "Send a text reply to the current MondChat conversation. If you choose to remain silent, simply do NOT call this tool.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description:
            "Reply text to send to this conversation. Write [表情:名字] to send a built-in sticker (names are listed in AGENTS.md).",
        },
        reply_to_message_id: {
          type: "string",
          description:
            "Optional message_id in this conversation to quote-reply to.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
];

const MEMORY_TOOLS = [
  {
    name: "mondchat_recall",
    description:
      "Search persistent memory (MEMORY.md, topic notes, raw logs) strictly for the current conversation.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to search in this conversation memory.",
        },
        limit: {
          type: "number",
          description: "Max snippets to return (default 6).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "mondchat_remember",
    description:
      "Save an explicit long-term fact for the current conversation when the user asks you to remember something.",
    inputSchema: {
      type: "object",
      properties: {
        fact: {
          type: "string",
          description: "Single concise fact to remember.",
        },
        topic: { type: "string", description: "Optional short topic slug." },
      },
      required: ["fact"],
      additionalProperties: false,
    },
  },
  {
    name: "mondchat_summarize",
    description:
      "Generate and save a rolling conversation summary (summary.md) and extract long-term facts for the current conversation via the background summarizer. Always call this tool when the user asks to trigger a summary, compact memory, or update summary.md; do not just summarize in chat text without calling this tool.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const CALL_TOOL = {
  name: "mondchat_call",
  description:
    "Ring the person in this private chat for a video call with you. They may refuse, and that is fine. Use it rarely; see AGENTS.md.",
  inputSchema: {
    type: "object",
    properties: {
      reason: {
        type: "string",
        description:
          "One short sentence said to them, in their language: why you are calling. It is shown while it rings and is the first thing you say.",
      },
    },
    required: ["reason"],
    additionalProperties: false,
  },
};

const TOOLS = [
  ...BASE_TOOLS,
  ...(ENABLE_MEMORY_TOOLS ? MEMORY_TOOLS : []),
  ...(ENABLE_CALL_TOOL ? [CALL_TOOL] : []),
];
const ALLOWED_TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

function sendJsonRpc(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function callBridge(
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) {
    throw new Error(
      "MCP bridge environment (JK_BRIDGE_URL / JK_BRIDGE_TOKEN) is not configured",
    );
  }
  const res = await fetch(`${BRIDGE_URL}/tool`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-jk-bridge-token": BRIDGE_TOKEN,
    },
    body: JSON.stringify({ tool, args }),
    // S4 + (c): Budget hierarchy: sendOutbound total budget (120s incl. 25s REST headroom)
    // < MCP bridge timeout (150s) < ACP turn timeout (180s), so multi-chunk sends return a retryable error before bridge timeout.
    signal: AbortSignal.timeout(150_000),
  });
  const body = (await res.json()) as {
    ok?: boolean;
    result?: unknown;
    error?: string;
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error || `Bridge error HTTP ${res.status}`);
  }
  return body.result;
}

async function handleRequest(msg: Record<string, unknown>): Promise<void> {
  const id = msg.id;
  const method = String(msg.method ?? "");
  const params = (msg.params ?? {}) as Record<string, unknown>;

  // Notifications carry no id.
  if (id === undefined) {
    return;
  }

  try {
    if (method === "initialize") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: {
            name: "jadekaninchen-mondchat-mcp",
            version: "0.1.0",
          },
          instructions: `Single-conversation MondChat MCP bridge scoped strictly to ${CONV_KEY}.`,
        },
      });
      return;
    }

    if (method === "ping") {
      sendJsonRpc({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendJsonRpc({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (!ALLOWED_TOOL_NAMES.has(name)) {
        sendJsonRpc({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Tool denied: ${name}` }],
          },
        });
        return;
      }

      const result = await callBridge(name, args);
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
        },
      });
      return;
    }

    sendJsonRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: err instanceof Error ? err.message : String(err),
          },
        ],
      },
    });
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
  void handleRequest(parsed);
});
