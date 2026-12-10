#!/usr/bin/env node
/**
 * Narrow single-conversation MCP stdio server (JSON-RPC 2.0 over newline-delimited JSON).
 * Exposes ONLY two tools in Phase 0:
 *   - `mondchat_unread`: read batched unread messages for the current conversation
 *   - `mondchat_send`: send a reply to the current conversation (not calling it = stay silent)
 *
 * Scoped strictly via ephemeral loopback bridge (`JK_BRIDGE_URL` + `JK_BRIDGE_TOKEN`).
 */
import readline from 'node:readline';

const BRIDGE_URL = process.env.JK_BRIDGE_URL ?? '';
const BRIDGE_TOKEN = process.env.JK_BRIDGE_TOKEN ?? '';
const CONV_KEY = process.env.JK_CONV_KEY ?? 'unknown';

const TOOLS = [
  {
    name: 'mondchat_unread',
    description:
      'Fetch the unread incoming messages for the current MondChat conversation. Scoped strictly to this single conversation.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'mondchat_send',
    description:
      'Send a text reply to the current MondChat conversation. If you choose to remain silent, simply do NOT call this tool.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Reply text to send to this conversation.',
        },
        reply_to_message_id: {
          type: 'string',
          description: 'Optional message_id in this conversation to quote-reply to.',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
];

function sendJsonRpc(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function callBridge(tool: string, args: Record<string, unknown>): Promise<unknown> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) {
    throw new Error('MCP bridge environment (JK_BRIDGE_URL / JK_BRIDGE_TOKEN) is not configured');
  }
  const res = await fetch(`${BRIDGE_URL}/tool`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-jk-bridge-token': BRIDGE_TOKEN,
    },
    body: JSON.stringify({ tool, args }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json()) as { ok?: boolean; result?: unknown; error?: string };
  if (!res.ok || !body.ok) {
    throw new Error(body.error || `Bridge error HTTP ${res.status}`);
  }
  return body.result;
}

async function handleRequest(msg: Record<string, unknown>): Promise<void> {
  const id = msg.id;
  const method = String(msg.method ?? '');
  const params = (msg.params ?? {}) as Record<string, unknown>;

  // Notifications carry no id.
  if (id === undefined) {
    return;
  }

  try {
    if (method === 'initialize') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'jadekaninchen-mondchat-mcp',
            version: '0.1.0',
          },
          instructions: `Single-conversation MondChat MCP bridge scoped strictly to ${CONV_KEY}.`,
        },
      });
      return;
    }

    if (method === 'ping') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const name = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (name !== 'mondchat_unread' && name !== 'mondchat_send') {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Tool denied: ${name}` }],
          },
        });
        return;
      }

      const result = await callBridge(name, args);
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result) }],
        },
      });
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
      },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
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
