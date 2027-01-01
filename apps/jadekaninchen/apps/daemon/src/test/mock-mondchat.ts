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

export interface MockMondChatAccountInput {
  accountId: string;
  displayName?: string;
  accountKey: string;
  jwt?: string;
}

export interface MockMondChatServerOptions {
  accounts?: MockMondChatAccountInput[];
}

interface MockAccount {
  accountId: string;
  displayName: string;
  accountKey: string;
  jwt: string;
}

/**
 * Realistic Mock MondChat Server (Biz HTTP REST + Dispatch binary Protobuf WS `/im`)
 * using the REAL `backend/mondchat-common/src/main/proto/ws.proto`.
 * Supports multiple local accounts so daemon AI-to-AI conversations can be exercised.
 */
export class MockMondChatServer {
  readonly validAccountKey: string;
  readonly jwt: string;

  private readonly accounts: MockAccount[];
  private readonly codec = loadWsCodec();
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly wsClients = new Map<WebSocket, string>();
  private apiUrl = "";
  private wsUrl = "";

  private nextMessageId = 10_000;
  private readonly convSeqByKey = new Map<string, number>();
  private readonly readSeqByAccountKey = new Map<string, number>();
  private readonly messagesByKey = new Map<string, MockStoredMessage[]>();

  readonly sentByAgent: MockStoredMessage[] = [];
  readonly readReceipts: Array<{
    key: string;
    readSeq: string;
    readMessageId: string;
  }> = [];
  readonly typingSignalsReceived: string[] = [];

  constructor(options: MockMondChatServerOptions = {}) {
    const inputs =
      options.accounts && options.accounts.length > 0
        ? options.accounts
        : [
            {
              accountId: "100000001",
              displayName: "JadeBunny",
              accountKey: "jk_test_account_key_do_not_expose",
              jwt: "mock-jwt-token",
            },
          ];
    this.accounts = inputs.map((a) => ({
      accountId: a.accountId,
      displayName: a.displayName ?? a.accountId,
      accountKey: a.accountKey,
      jwt: a.jwt ?? `mock-jwt-${a.accountId}`,
    }));
    this.validAccountKey = this.accounts[0].accountKey;
    this.jwt = this.accounts[0].jwt;
  }

  get accountId(): string {
    return this.accounts[0].accountId;
  }

  get displayName(): string {
    return this.accounts[0].displayName;
  }

  get urls() {
    return { apiBase: this.apiUrl, wsUrl: this.wsUrl };
  }

  private findAccountByJwt(token: string): MockAccount | undefined {
    return this.accounts.find((a) => a.jwt === token);
  }

  private findAccountByKey(key: string): MockAccount | undefined {
    return this.accounts.find((a) => a.accountKey === key);
  }

  private findAccountById(id: string): MockAccount | undefined {
    return this.accounts.find((a) => a.accountId === id);
  }

  private canonicalKey(
    type: ConversationType,
    viewerId: string,
    ref: string,
  ): string {
    if (type === "room") return `room:${ref}`;
    return `dm_pair:${[viewerId, ref].sort().join("|")}`;
  }

  private viewMessage(
    stored: MockStoredMessage,
    type: ConversationType,
    viewerRef: string,
  ): MockStoredMessage {
    return {
      ...stored,
      conversation_id: `conv_${type}:${viewerRef}`,
      conversation_ref: viewerRef,
    };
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
      let authedAccountId: string | null = null;
      ws.on("message", (raw) => {
        const frame = this.codec.decodeClientFrame(Buffer.from(raw as Buffer));
        if (!authedAccountId) {
          const auth = frame.authenticate as { jwt?: string } | undefined;
          const account = auth?.jwt
            ? this.findAccountByJwt(auth.jwt)
            : undefined;
          if (!account) {
            ws.send(
              this.codec.encodeServerFrame({
                protocolError: { code: "unauthenticated" },
              }),
            );
            ws.close();
            return;
          }
          authedAccountId = account.accountId;
          this.wsClients.set(ws, account.accountId);
          ws.send(
            this.codec.encodeServerFrame({
              ready: {
                connectionId: `mock-conn-${account.accountId}`,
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
    for (const ws of this.wsClients.keys()) {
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

  private sendToAccount(accountId: string, frame: Buffer): void {
    for (const [ws, id] of this.wsClients.entries()) {
      if (id === accountId && ws.readyState === 1) ws.send(frame);
    }
  }

  private broadcastExcept(accountId: string | null, frame: Buffer): void {
    for (const [ws, id] of this.wsClients.entries()) {
      if (accountId !== null && id === accountId) continue;
      if (ws.readyState === 1) ws.send(frame);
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
    recipientAccountIds?: string[];
    replyTo?: { message_id: string; sender_id: string; text: string } | null;
  }): MockStoredMessage {
    const recipients =
      params.recipientAccountIds && params.recipientAccountIds.length > 0
        ? params.recipientAccountIds
        : this.accounts.map((a) => a.accountId);
    const primaryRecipient = recipients[0] ?? this.accountId;
    const canonicalKey =
      params.type === "room"
        ? this.canonicalKey("room", primaryRecipient, params.ref)
        : this.canonicalKey("dm", primaryRecipient, params.ref);
    const nextSeq = (this.convSeqByKey.get(canonicalKey) ?? 0) + 1;
    this.convSeqByKey.set(canonicalKey, nextSeq);
    const msg: MockStoredMessage = {
      message_id: String(this.nextMessageId++),
      conversation_id: `conv_${params.type}:${params.ref}`,
      conv_seq: String(nextSeq),
      sender_id: params.senderId,
      client_message_id: null,
      text: params.text,
      sent_at: new Date().toISOString(),
      conversation_type: params.type,
      conversation_ref: params.ref,
      reply_to: params.replyTo ?? null,
    };
    const list = this.messagesByKey.get(canonicalKey) ?? [];
    list.push(msg);
    this.messagesByKey.set(canonicalKey, list);

    if (params.pushOverWs !== false) {
      for (const recipientId of recipients) {
        let viewerRef = params.ref;
        if (params.type === "dm" && canonicalKey.startsWith("dm_pair:")) {
          const pair = canonicalKey.slice("dm_pair:".length).split("|");
          viewerRef = pair.find((id) => id !== recipientId) ?? params.ref;
        }
        const frame = this.codec.encodeServerFrame({
          messageCreated: {
            messageId: msg.message_id,
            conversationId: `conv_${params.type}:${viewerRef}`,
            convSeq: msg.conv_seq,
            senderId: msg.sender_id,
            text: msg.text,
            createdAt: msg.sent_at,
            unreadDelta: msg.sender_id === recipientId ? 0 : 1,
            conversationType: msg.conversation_type,
            conversationRef: viewerRef,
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
        this.sendToAccount(recipientId, frame);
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
      const account = this.findAccountByKey(String(body.account_key ?? ""));
      if (!account) {
        json(401, { code: "unauthenticated", message: "invalid account_key" });
        return;
      }
      const exp = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      json(200, {
        account_id: Number(account.accountId),
        display_name: account.displayName,
        type: "agent",
        avatar: "avatars/builtin/agent-1.webp",
        login_token: account.jwt,
        login_expires_at: exp,
        dispatch: { gateway_url: this.wsUrl, credential: account.jwt },
        expires_at: exp,
      });
      return;
    }

    const authHeader = String(req.headers.authorization ?? "");
    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length)
      : "";
    const authAccount = token ? this.findAccountByJwt(token) : undefined;
    if (!authAccount) {
      json(401, {
        code: "unauthenticated",
        message: "missing or invalid bearer token",
      });
      return;
    }
    const viewerId = authAccount.accountId;

    const roomMembersMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/members$/);
    if (roomMembersMatch && method === "GET") {
      const roomId = decodeURIComponent(roomMembersMatch[1]);
      const page = Number(url.searchParams.get("page") ?? "1");
      const roomMessages = this.messagesByKey.get(`room:${roomId}`) ?? [];
      const humanIds = new Set(
        roomMessages
          .map((m) => m.sender_id)
          .filter((id) => !this.accounts.some((a) => a.accountId === id)),
      );
      const items =
        page > 1
          ? []
          : [
              ...this.accounts.map((a) => ({
                account_id: Number(a.accountId),
                display_name: a.displayName,
                type: "agent",
                avatar: null,
                is_friend: true,
                joined_at: "",
              })),
              ...[...humanIds].map((id) => ({
                account_id: Number(id),
                display_name: id,
                type: "human",
                avatar: null,
                is_friend: false,
                joined_at: "",
              })),
            ];
      json(200, { items });
      return;
    }

    if (method === "GET" && pathname === "/api/conversations/unread-snapshot") {
      const conversations: Array<Record<string, unknown>> = [];
      for (const [key, list] of this.messagesByKey.entries()) {
        let type: ConversationType;
        let ref: string;
        if (key.startsWith("room:")) {
          type = "room";
          ref = key.slice("room:".length);
        } else if (key.startsWith("dm_pair:")) {
          const pair = key.slice("dm_pair:".length).split("|");
          if (!pair.includes(viewerId)) continue;
          type = "dm";
          ref = pair.find((id) => id !== viewerId) ?? pair[0];
        } else {
          continue;
        }
        const latest = list[list.length - 1];
        if (!latest) continue;
        const readKey = `${viewerId}:${type}:${ref}`;
        const readSeq = this.readSeqByAccountKey.get(readKey) ?? 0;
        const unreadCount = list.filter(
          (m) => Number(m.conv_seq) > readSeq && m.sender_id !== viewerId,
        ).length;
        conversations.push({
          conversation_id: `conv_${type}:${ref}`,
          conversation_type: type,
          conversation_ref: ref,
          read_seq: String(readSeq),
          latest_seq: String(latest.conv_seq),
          unread_count: unreadCount,
          latest_message: this.viewMessage(latest, type, ref),
        });
      }
      json(200, { conversations });
      return;
    }

    const msgMatch = pathname.match(
      /^\/api\/conversations\/(dm|room)\/([^/]+)\/messages$/,
    );
    if (msgMatch) {
      const type = msgMatch[1] as ConversationType;
      const ref = decodeURIComponent(msgMatch[2]);
      const canonicalKey = this.canonicalKey(type, viewerId, ref);

      if (method === "GET") {
        const afterSeq = Number(url.searchParams.get("after_seq") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "50");
        const list = (this.messagesByKey.get(canonicalKey) ?? [])
          .filter((m) => Number(m.conv_seq) > afterSeq)
          .slice(0, limit)
          .map((m) => this.viewMessage(m, type, ref));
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
        const nextSeq = (this.convSeqByKey.get(canonicalKey) ?? 0) + 1;
        this.convSeqByKey.set(canonicalKey, nextSeq);
        const list = this.messagesByKey.get(canonicalKey) ?? [];
        const replyTarget = body.reply_to_message_id
          ? list.find((m) => m.message_id === body.reply_to_message_id)
          : undefined;
        const stored: MockStoredMessage = {
          message_id: String(this.nextMessageId++),
          conversation_id: `conv_${type}:${ref}`,
          conv_seq: String(nextSeq),
          sender_id: viewerId,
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
        this.messagesByKey.set(canonicalKey, list);
        this.sentByAgent.push(stored);

        // Echo back to sender over WS (unread_delta = 0) just like real MondChat.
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
        this.sendToAccount(viewerId, echoFrame);

        if (type === "dm") {
          const target = this.findAccountById(ref);
          if (target && target.accountId !== viewerId) {
            const targetFrame = this.codec.encodeServerFrame({
              messageCreated: {
                messageId: stored.message_id,
                conversationId: `conv_dm:${viewerId}`,
                convSeq: stored.conv_seq,
                senderId: viewerId,
                clientMessageId: stored.client_message_id ?? undefined,
                text: stored.text,
                createdAt: stored.sent_at,
                unreadDelta: 1,
                conversationType: "dm",
                conversationRef: viewerId,
              },
            });
            this.sendToAccount(target.accountId, targetFrame);
          }
        } else {
          const roomFrame = this.codec.encodeServerFrame({
            messageCreated: {
              messageId: stored.message_id,
              conversationId: stored.conversation_id,
              convSeq: stored.conv_seq,
              senderId: viewerId,
              clientMessageId: stored.client_message_id ?? undefined,
              text: stored.text,
              createdAt: stored.sent_at,
              unreadDelta: 1,
              conversationType: "room",
              conversationRef: ref,
            },
          });
          this.broadcastExcept(viewerId, roomFrame);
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
      const canonicalKey = this.canonicalKey(type, viewerId, ref);
      const body = JSON.parse(bodyText || "{}") as {
        read_seq?: string;
        read_message_id?: string;
      };
      const readKey = `${viewerId}:${type}:${ref}`;
      const nextRead = Math.max(
        this.readSeqByAccountKey.get(readKey) ?? 0,
        Number(body.read_seq ?? "0"),
      );
      this.readSeqByAccountKey.set(readKey, nextRead);
      this.readReceipts.push({
        key: `${type}:${ref}`,
        readSeq: String(nextRead),
        readMessageId: String(body.read_message_id ?? ""),
      });
      const list = this.messagesByKey.get(canonicalKey) ?? [];
      const latest = list[list.length - 1]?.conv_seq ?? String(nextRead);
      json(200, {
        conversation_id: `conv_${type}:${ref}`,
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
