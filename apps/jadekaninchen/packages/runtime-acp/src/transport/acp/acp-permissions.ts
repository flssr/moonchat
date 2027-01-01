import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LogEntry } from "@jadekaninchen/core";

export interface AcpGuardrailAudit {
  initializeCapabilitiesSent: Record<string, unknown> | null;
  deniedCapabilityCalls: Array<{ method: string; id: unknown }>;
  permissionDecisions: Array<{ allowed: boolean; tool: string }>;
}

/** Tools permitted through `session/request_permission` (only our injected narrow MCP tools). */
export const ALLOWED_MCP_TOOL_NAMES = new Set([
  "mondchat_unread",
  "mondchat_send",
  "mondchat_recall",
  "mondchat_remember",
  "mondchat_summarize",
  "mondchat_call",
]);

export const ALLOWED_MCP_SERVER_NAME = "mondchat";

/**
 * ACP `ToolKind` values (`read|edit|delete|move|search|execute|think|fetch|switch_mode|other`)
 * do NOT include `'mcp'`. We strictly reject dangerous kinds and free-text `title` matching,
 * allowing ONLY exact structured tool names from our injected `mondchat` MCP toolset.
 */
const FORBIDDEN_PERMISSION_KINDS = new Set([
  "execute",
  "edit",
  "delete",
  "move",
  "switch_mode",
]);

/**
 * R2 + B3: Structured permission gate aligned with ACP `ToolKind`:
 * - Rejects dangerous kinds (`execute | edit | delete | move | switch_mode`) unconditionally.
 * - NEVER inspects free-text `title` (`params.title` or `toolCall.title`).
 * - Allows ONLY exact structured `toolName`/`name` matching our injected `mondchat_*` tools
 *   (and rejects foreign `serverName` if provided).
 */
export function isAllowedMcpToolPermission(
  params: Record<string, unknown>,
): boolean {
  const toolCall = (params.toolCall ?? params.tool_call ?? {}) as Record<
    string,
    unknown
  >;
  const rawKind = toolCall.kind ?? params.kind;
  if (typeof rawKind === "string" && rawKind.trim()) {
    if (FORBIDDEN_PERMISSION_KINDS.has(rawKind.trim().toLowerCase())) {
      return false;
    }
  }

  const rawServer =
    toolCall.mcpServer ??
    toolCall.mcp_server ??
    toolCall.serverName ??
    toolCall.server_name ??
    params.mcpServer ??
    params.mcp_server ??
    params.serverName ??
    params.server_name;
  const serverName =
    typeof rawServer === "string" ? rawServer.trim().toLowerCase() : "";
  if (serverName && serverName !== ALLOWED_MCP_SERVER_NAME) {
    return false;
  }

  const rawTool =
    toolCall.toolName ??
    toolCall.tool_name ??
    toolCall.name ??
    params.toolName ??
    params.tool_name;
  if (typeof rawTool !== "string" || !rawTool.trim()) {
    return false;
  }
  const normalizedTool = rawTool.trim().toLowerCase();

  for (const allowed of ALLOWED_MCP_TOOL_NAMES) {
    if (
      normalizedTool === allowed ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      normalizedTool === `mcp__${ALLOWED_MCP_SERVER_NAME}__${allowed}` ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}/${allowed}` ||
      normalizedTool === `${ALLOWED_MCP_SERVER_NAME}:${allowed}`
    ) {
      return true;
    }
  }
  return false;
}

export function buildPermissionResponse(
  params: Record<string, unknown>,
): Record<string, unknown> {
  const allowed = isAllowedMcpToolPermission(params);
  const options = Array.isArray(params.options)
    ? (params.options as Array<Record<string, unknown>>)
    : [];

  if (allowed) {
    const allowOpt = options.find(
      (opt) => opt.kind === "allow_once" || opt.kind === "allow_always",
    );
    if (allowOpt && typeof allowOpt.optionId === "string") {
      return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
    }
    return { outcome: { outcome: "selected", optionId: "allow_once" } };
  }

  // Default deny for ALL non-MCP capabilities.
  const rejectOpt = options.find(
    (opt) => opt.kind === "reject_once" || opt.kind === "reject_always",
  );
  if (rejectOpt && typeof rejectOpt.optionId === "string") {
    return { outcome: { outcome: "selected", optionId: rejectOpt.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/**
 * Resolves the compiled narrow MCP stdio server binary at `<pkg>/dist/mcp-stdio-bin.js`.
 */
export function resolveMcpStdioBinPath(): string {
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../mcp-stdio-bin.js",
  );
}

/**
 * Enforces hard ACP server-to-client security guardrails:
 * blocks all `fs/*` and `terminal/*` capability calls with -32003,
 * default-denies `session/request_permission` except for our narrow `mondchat` MCP tools,
 * and rejects unknown methods with -32601.
 */
export function handleAcpServerRequest(params: {
  id: unknown;
  method: string;
  reqParams: Record<string, unknown>;
  audit: AcpGuardrailAudit;
  sendRaw: (payload: Record<string, unknown>) => void;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}): void {
  const { id, method, reqParams, audit, sendRaw, onLog } = params;
  if (method.startsWith("fs/") || method.startsWith("terminal/")) {
    audit.deniedCapabilityCalls.push({ method, id });
    onLog?.({
      level: "warn",
      scope: "acp-guardrail",
      message: `Blocked unauthorized ACP capability call: ${method}`,
    });
    sendRaw({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32003,
        message: `Capability "${method}" is disabled by Jadekaninchen security guardrail`,
      },
    });
    return;
  }

  if (method === "session/request_permission") {
    const allowed = isAllowedMcpToolPermission(reqParams);
    const toolLabel = String(
      (reqParams.toolCall as Record<string, unknown> | undefined)?.title ??
        reqParams.toolName ??
        reqParams.title ??
        "unknown",
    );
    audit.permissionDecisions.push({ allowed, tool: toolLabel });
    if (!allowed) {
      onLog?.({
        level: "warn",
        scope: "acp-guardrail",
        message: `Denied non-allowlisted ACP permission request: ${toolLabel}`,
      });
    }
    sendRaw({
      jsonrpc: "2.0",
      id,
      result: buildPermissionResponse(reqParams),
    });
    return;
  }

  audit.deniedCapabilityCalls.push({ method, id });
  sendRaw({
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Unsupported client method: ${method}`,
    },
  });
}
