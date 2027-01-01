import { randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ConversationKey, RuntimeToolHandlers } from "@jadekaninchen/core";
import { SILENCE_MARKER, stripSilenceMarker, TurnLimits } from "./turn-end.js";

export interface ActiveTurnTools {
  handlers: RuntimeToolHandlers;
  limits: TurnLimits;
  /** Also true when a send failed, because part of it may already be delivered. */
  sendAttempted: boolean;
  sentViaTool: boolean;
  sentCount: number;
}

/**
 * Ephemeral loopback-only HTTP bridge (`127.0.0.1:0`) authenticated with a per-session
 * random bearer token. The spawned narrow MCP stdio server calls this bridge so it NEVER
 * touches MondChat account_key or any other conversation's state.
 */
export class McpTurnBridge {
  readonly conversationKey: ConversationKey;
  readonly token: string;
  private server: http.Server | null = null;
  private baseUrl = "";
  private activeTurn: ActiveTurnTools | null = null;
  private inFlightToolCalls = 0;
  private activityObserver: ((inFlight: number) => void) | null = null;

  constructor(conversationKey: ConversationKey) {
    this.conversationKey = conversationKey;
    this.token = randomBytes(24).toString("hex");
  }

  get url(): string {
    return this.baseUrl;
  }

  get inFlightTools(): number {
    return this.inFlightToolCalls;
  }

  setActivityObserver(observer: ((inFlight: number) => void) | null): void {
    this.activityObserver = observer;
  }

  setActiveTurn(
    handlers: RuntimeToolHandlers | null,
    limits = new TurnLimits(),
  ): ActiveTurnTools | null {
    if (!handlers) {
      const prev = this.activeTurn;
      this.activeTurn = null;
      return prev;
    }
    this.activeTurn = {
      handlers,
      limits,
      sendAttempted: false,
      sentViaTool: false,
      sentCount: 0,
    };
    return this.activeTurn;
  }

  getActiveTurnStats(): Omit<ActiveTurnTools, "handlers" | "limits"> {
    return {
      sendAttempted: this.activeTurn?.sendAttempted ?? false,
      sentViaTool: this.activeTurn?.sentViaTool ?? false,
      sentCount: this.activeTurn?.sentCount ?? 0,
    };
  }

  async start(): Promise<string> {
    if (this.server) return this.baseUrl;
    const server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
          });
          res.end(
            JSON.stringify({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    this.server = server;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    this.activeTurn = null;
    const srv = this.server;
    this.server = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(body));
    };

    if (req.method !== "POST" || req.url !== "/tool") {
      sendJson(404, { error: "not_found" });
      return;
    }

    const tokenHeader = req.headers["x-jk-bridge-token"];
    if (tokenHeader !== this.token) {
      sendJson(401, { error: "unauthorized" });
      return;
    }

    if (!this.activeTurn) {
      sendJson(409, { error: "no_active_turn" });
      return;
    }

    let parsed: unknown;
    try {
      const raw = await readBody(req, 256 * 1024);
      parsed = JSON.parse(raw);
    } catch {
      sendJson(400, { ok: false, error: "invalid_json" });
      return;
    }

    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      sendJson(400, {
        ok: false,
        error: "invalid_payload: expected JSON object",
      });
      return;
    }

    const payload = parsed as { tool?: unknown; args?: unknown };
    if (
      payload.args !== undefined &&
      (payload.args === null ||
        typeof payload.args !== "object" ||
        Array.isArray(payload.args))
    ) {
      sendJson(400, { ok: false, error: "invalid_args: expected JSON object" });
      return;
    }

    const tool = typeof payload.tool === "string" ? payload.tool : "";
    const args = (payload.args ?? {}) as Record<string, unknown>;

    const refusal = this.activeTurn.limits.refuse(tool);
    if (refusal) {
      sendJson(429, { ok: false, error: refusal });
      return;
    }

    this.inFlightToolCalls += 1;
    try {
      this.activityObserver?.(this.inFlightToolCalls);
      if (tool === "mondchat_unread") {
        const result = await this.activeTurn.handlers.getUnread();
        sendJson(200, { ok: true, result });
        return;
      }

      if (tool === "mondchat_send") {
        const raw = typeof args.text === "string" ? args.text : "";
        const text = raw.includes(SILENCE_MARKER)
          ? stripSilenceMarker(raw)
          : raw;
        if (!text && raw) {
          sendJson(200, { ok: true, result: { sentCount: 0, messageIds: [] } });
          return;
        }
        if (!text.trim()) {
          sendJson(400, {
            ok: false,
            error: "text must be a non-empty string",
          });
          return;
        }
        const replyToMessageId =
          typeof args.reply_to_message_id === "string" &&
          args.reply_to_message_id.trim()
            ? args.reply_to_message_id.trim()
            : undefined;

        this.activeTurn.sendAttempted = true;
        const result = await this.activeTurn.handlers.sendMessage({
          text,
          replyToMessageId,
        });
        this.activeTurn.sentViaTool = true;
        this.activeTurn.sentCount += result.sentCount;
        sendJson(200, { ok: true, result });
        return;
      }

      if (tool === "mondchat_recall" && this.activeTurn.handlers.recall) {
        const query = typeof args.query === "string" ? args.query : "";
        const limit = typeof args.limit === "number" ? args.limit : 6;
        const result = await this.activeTurn.handlers.recall(query, limit);
        sendJson(200, { ok: true, result });
        return;
      }

      if (tool === "mondchat_remember" && this.activeTurn.handlers.remember) {
        const fact = typeof args.fact === "string" ? args.fact : "";
        if (!fact.trim()) {
          sendJson(400, {
            ok: false,
            error: "fact must be a non-empty string",
          });
          return;
        }
        const topic =
          typeof args.topic === "string" && args.topic.trim()
            ? args.topic.trim()
            : undefined;
        await this.activeTurn.handlers.remember(fact, topic);
        sendJson(200, { ok: true, result: { saved: true } });
        return;
      }

      if (tool === "mondchat_call" && this.activeTurn.handlers.call) {
        const reason =
          typeof args.reason === "string"
            ? args.reason.replace(/\s+/g, " ").trim()
            : "";
        if (!reason) {
          sendJson(400, {
            ok: false,
            error: "reason must be a non-empty string",
          });
          return;
        }
        const result = await this.activeTurn.handlers.call(reason);
        sendJson(200, { ok: true, result });
        return;
      }

      if (tool === "mondchat_summarize" && this.activeTurn.handlers.summarize) {
        const result = await this.activeTurn.handlers.summarize();
        sendJson(200, { ok: true, result });
        return;
      }

      sendJson(403, {
        ok: false,
        error: `Tool not permitted in narrow MCP: ${tool}`,
      });
    } catch (err) {
      sendJson(500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.inFlightToolCalls = Math.max(0, this.inFlightToolCalls - 1);
      this.activityObserver?.(this.inFlightToolCalls);
    }
  }
}

function readBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
