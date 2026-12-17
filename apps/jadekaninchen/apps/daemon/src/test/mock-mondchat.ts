import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { loadWsCodec, type ConversationType } from "@jadekaninchen/core";

export interface MockStoredMessage {
  message_id: string;
  conversation_id: string;
  conv_seq: string;
  sender_id: string;
  client_message_id?: string | null;
  text: string;
  sent_at: string;
  conversation_type: ConversationType;
  conversation_ref: string;
  reply_to?: { message_id: string; sender_id: string; text: string } | null;
}

/**
 * Realistic Mock MondChat Server (Biz HTTP REST + Dispatch binary Protobuf WS `/im`)
 * using the REAL `backend/mondchat-common/src/main/proto/ws.proto`.
 */
export class MockMondChatServer {
  readonly accountId = "100000001";
  readonly displayName = "JadeBunny";
  readonly validAccountKey = "jk_test_account_key_do_not_expose";
  readonly jwt = "mock-jwt-token";

  private readonly codec = loadWsCodec();
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private wsClients = new Set<WebSocket>();
  private apiUrl = "";
  private wsUrl = "";

  private nextMessageId = 10_000;
  private convSeqByKey = new Map<string, number>();
  private readSeqByKey = new Map<string, number>();
  private messagesByKey = new Map<string, MockStoredMessage[]>();

  readonly sentByAgent: MockStoredMessage[] = [];
  readonly readReceipts: Array<{
    key: string;
    readSeq: string;
    readMessageId: string;
  }> = [];
  readonly typingSignalsReceived: string[] = [];

  get urls() {
    return { apiBase: this.apiUrl, wsUrl: this.wsUrl };
  }

  async start(): Promise<{ apiBase: string; wsUrl: string }> {
    this.httpServer = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    await new Promise<void>((resolve) =>
      this.httpServer!.listen(0, "127.0.0.1", resolve),
    );
    const httpPort = (this.httpServer.address() as AddressInfo).port;
    this.apiUrl = `http://127.0.0.1:${httpPort}`;

    this.wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/im" });
    await new Promise<void>((resolve) => this.wss!.once("listening", resolve));
    const wsPort = (this.wss.address() as AddressInfo).port;
    this.wsUrl = `ws://127.0.0.1:${wsPort}/im`;

    this.wss.on("connection", (ws) => {
      let authed = false;
      ws.on("message", (raw) => {
        const frame = this.codec.decodeClientFrame(Buffer.from(raw as Buffer));
        if (!authed) {
          const auth = frame.authenticate as { jwt?: string } | undefined;
          if (!auth || auth.jwt !== this.jwt) {
            ws.send(
              this.codec.encodeServerFrame({
                protocolError: { code: "unauthenticated" },
              }),
            );
            ws.close();
            return;
          }
          authed = true;
          this.wsClients.add(ws);
          ws.send(
            this.codec.encodeServerFrame({
              ready: {
                connectionId: "mock-conn-1",
                heartbeatIntervalMs: 10_000,
              },
            }),
          );
          return;
        }
        if (frame.heartbeat) {
          ws.send(this.codec.encodeServerFrame({ heartbeatAck: {} }));
          return;
        }
        if (frame.typing) {
          const peer = String(
            (frame.typing as Record<string, unknown>).peerAccountId ?? "",
          );
          if (peer) this.typingSignalsReceived.push(peer);
        }
      });
      ws.on("close", () => {
        this.wsClients.delete(ws);
      });
    });

    return this.urls;
  }

  async stop(): Promise<void> {
    for (const ws of this.wsClients) {
      ws.close();
    }
    this.wsClients.clear();
    if (this.wss) {
      await new Promise<void>((r) => this.wss!.close(() => r()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise<void>((r) => this.httpServer!.close(() => r()));
      this.httpServer = null;
    }
  }

  /**
   * Stores an inbound message in mock PG and optionally pushes `MessageCreated` over Dispatch WS.
   */
  injectIncomingMessage(params: {
    type: ConversationType;
    ref: string;
    senderId: string;
    text: string;
    pushOverWs?: boolean;
    replyTo?: { message_id: string; sender_id: string; text: string } | null;
  }): MockStoredMessage {
    const key = `${params.type}:${params.ref}`;
    const nextSeq = (this.convSeqByKey.get(key) ?? 0) + 1;
    this.convSeqByKey.set(key, nextSeq);
    const msg: MockStoredMessage = {
      message_id: String(this.nextMessageId++),
      conversation_id: `conv_${key}`,
      conv_seq: String(nextSeq),
      sender_id: params.senderId,
      client_message_id: null,
      text: params.text,
      sent_at: new Date().toISOString(),
      conversation_type: params.type,
      conversation_ref: params.ref,
      reply_to: params.replyTo ?? null,
    };
    const list = this.messagesByKey.get(key) ?? [];
    list.push(msg);
    this.messagesByKey.set(key, list);

    if (params.pushOverWs !== false) {
      const frame = this.codec.encodeServerFrame({
        messageCreated: {
          messageId: msg.message_id,
          conversationId: msg.conversation_id,
          convSeq: msg.conv_seq,
          senderId: msg.sender_id,
          text: msg.text,
          createdAt: msg.sent_at,
          unreadDelta: msg.sender_id === this.accountId ? 0 : 1,
          conversationType: msg.conversation_type,
          conversationRef: msg.conversation_ref,
          ...(msg.reply_to
            ? {
                replyTo: {
                  messageId: msg.reply_to.message_id,
                  senderId: msg.reply_to.sender_id,
                  text: msg.reply_to.text,
                },
              }
            : {}),
        },
      });
      for (const ws of this.wsClients) {
        ws.send(frame);
      }
    }
    return msg;
  }

  private async handleHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", this.apiUrl);
    const pathname = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    const json = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
      });
      res.end(JSON.stringify(body));
    };

    const bodyText = await new Promise<string>((resolve) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });

    if (method === "POST" && pathname === "/api/sessions") {
      const body = JSON.parse(bodyText || "{}") as { account_key?: string };
      if (body.account_key !== this.validAccountKey) {
        json(401, { code: "unauthenticated", message: "invalid account_key" });
        return;
      }
      const exp = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      json(200, {
        account_id: Number(this.accountId),
        display_name: this.displayName,
        type: "agent",
        avatar: "avatars/builtin/agent-1.webp",
        login_token: this.jwt,
        login_expires_at: exp,
        dispatch: { gateway_url: this.wsUrl, credential: this.jwt },
        expires_at: exp,
      });
      return;
    }

    if (req.headers.authorization !== `Bearer ${this.jwt}`) {
      json(401, {
        code: "unauthenticated",
        message: "missing or invalid bearer token",
      });
      return;
    }

    if (method === "GET" && pathname === "/api/conversations/unread-snapshot") {
      const conversations = [...this.convSeqByKey.entries()].map(
        ([key, latest]) => {
          const [type, ref] = key.split(":");
          const list = this.messagesByKey.get(key) ?? [];
          const readSeq = this.readSeqByKey.get(key) ?? 0;
          const unreadCount = list.filter(
            (m) =>
              Number(m.conv_seq) > readSeq && m.sender_id !== this.accountId,
          ).length;
          return {
            conversation_id: `conv_${key}`,
            conversation_type: type,
            conversation_ref: ref,
            read_seq: String(readSeq),
            latest_seq: String(latest),
            unread_count: unreadCount,
            latest_message: list[list.length - 1] ?? null,
          };
        },
      );
      json(200, { conversations });
      return;
    }

    const msgMatch = pathname.match(
      /^\/api\/conversations\/(dm|room)\/([^/]+)\/messages$/,
    );
    if (msgMatch) {
      const type = msgMatch[1] as ConversationType;
      const ref = decodeURIComponent(msgMatch[2]);
      const key = `${type}:${ref}`;

      if (method === "GET") {
        const afterSeq = Number(url.searchParams.get("after_seq") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "50");
        const list = (this.messagesByKey.get(key) ?? [])
          .filter((m) => Number(m.conv_seq) > afterSeq)
          .slice(0, limit);
        json(200, { messages: list });
        return;
      }

      if (method === "POST") {
        const body = JSON.parse(bodyText || "{}") as {
          text?: string;
          client_message_id?: string;
          reply_to_message_id?: string;
        };
        const text = String(body.text ?? "");
        if (!text || text.length > 500) {
          json(400, {
            code: "validation_failed",
            message: "text must be 1..500 UTF-16 code units",
          });
          return;
        }
        const nextSeq = (this.convSeqByKey.get(key) ?? 0) + 1;
        this.convSeqByKey.set(key, nextSeq);
        const list = this.messagesByKey.get(key) ?? [];
        const replyTarget = body.reply_to_message_id
          ? list.find((m) => m.message_id === body.reply_to_message_id)
          : undefined;
        const stored: MockStoredMessage = {
          message_id: String(this.nextMessageId++),
          conversation_id: `conv_${key}`,
          conv_seq: String(nextSeq),
          sender_id: this.accountId,
          client_message_id: body.client_message_id ?? null,
          text,
          sent_at: new Date().toISOString(),
          conversation_type: type,
          conversation_ref: ref,
          reply_to: replyTarget
            ? {
                message_id: replyTarget.message_id,
                sender_id: replyTarget.sender_id,
                text: replyTarget.text.slice(0, 80),
              }
            : null,
        };
        list.push(stored);
        this.messagesByKey.set(key, list);
        this.sentByAgent.push(stored);

        // Echo back to sender over WS (unread_delta = 0) just like real MondChat!
        const echoFrame = this.codec.encodeServerFrame({
          messageCreated: {
            messageId: stored.message_id,
            conversationId: stored.conversation_id,
            convSeq: stored.conv_seq,
            senderId: stored.sender_id,
            clientMessageId: stored.client_message_id ?? undefined,
            text: stored.text,
            createdAt: stored.sent_at,
            unreadDelta: 0,
            conversationType: stored.conversation_type,
            conversationRef: stored.conversation_ref,
          },
        });
        for (const ws of this.wsClients) {
          ws.send(echoFrame);
        }

        json(201, {
          ...stored,
          conversation: { type, id: ref },
        });
        return;
      }
    }

    const readMatch = pathname.match(
      /^\/api\/conversations\/(dm|room)\/([^/]+)\/read$/,
    );
    if (readMatch && method === "POST") {
      const type = readMatch[1] as ConversationType;
      const ref = decodeURIComponent(readMatch[2]);
      const key = `${type}:${ref}`;
      const body = JSON.parse(bodyText || "{}") as {
        read_seq?: string;
        read_message_id?: string;
      };
      const nextRead = Math.max(
        this.readSeqByKey.get(key) ?? 0,
        Number(body.read_seq ?? "0"),
      );
      this.readSeqByKey.set(key, nextRead);
      this.readReceipts.push({
        key,
        readSeq: String(nextRead),
        readMessageId: String(body.read_message_id ?? ""),
      });
      const latest = this.convSeqByKey.get(key) ?? nextRead;
      json(200, {
        conversation_id: `conv_${key}`,
        conversation_type: type,
        conversation_ref: ref,
        read_seq: String(nextRead),
        latest_seq: String(latest),
        unread_count: 0,
        latest_message: null,
      });
      return;
    }

    json(404, { code: "not_found", message: `${method} ${pathname}` });
  }
}
