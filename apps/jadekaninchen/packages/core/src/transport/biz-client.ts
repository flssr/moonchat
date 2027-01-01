import type {
  AccountProfile,
  ChatMessage,
  ConversationState,
  ConversationType,
  FriendItem,
  HistoryQuery,
  RoomItem,
  RoomMemberItem,
  RoomMemberType,
  SendMessageInput,
  SendMessageResult,
  SessionInfo,
} from "../types.js";
import { normalizeReply } from "./proto.js";
import { sleep } from "../sleep.js";

export class BizHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfterMs: number | null;
  readonly path: string;

  constructor(options: {
    message: string;
    status: number;
    code?: string | null;
    retryAfterMs?: number | null;
    path: string;
  }) {
    super(options.message);
    this.name = "BizHttpError";
    this.status = options.status;
    this.code = options.code ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.path = options.path;
  }
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(120_000, Math.max(0, Math.round(seconds * 1000)));
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(120_000, Math.max(0, dateMs - Date.now()));
  }
  return null;
}

const DEFAULT_429_BACKOFFS_MS = [5_000, 15_000, 45_000, 120_000];

function fallbackBackoffMs(attempt: number): number {
  const base =
    DEFAULT_429_BACKOFFS_MS[
      Math.min(attempt, DEFAULT_429_BACKOFFS_MS.length - 1)
    ];
  const jitter = Math.floor(Math.random() * Math.min(1000, base * 0.1));
  return base + jitter;
}

function normalizeRoomMemberType(raw: unknown): RoomMemberType | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  return value === "human" || value === "agent" ? value : undefined;
}

function normalizeRestMessage(raw: Record<string, unknown>): ChatMessage {
  return {
    messageId: String(raw.message_id ?? ""),
    conversationId: String(raw.conversation_id ?? ""),
    convSeq: String(raw.conv_seq ?? "0"),
    senderId: String(raw.sender_id ?? ""),
    clientMessageId:
      raw.client_message_id != null ? String(raw.client_message_id) : null,
    text: String(raw.text ?? ""),
    sentAt: String(raw.sent_at ?? ""),
    unreadDelta: 0,
    conversationType: raw.conversation_type === "room" ? "room" : "dm",
    conversationRef: String(raw.conversation_ref ?? ""),
    replyTo: normalizeReply(
      raw.reply_to as Record<string, unknown> | undefined,
    ),
  };
}

function normalizeRestConversationState(
  raw: Record<string, unknown>,
): ConversationState {
  const latest = raw.latest_message as
    | Record<string, unknown>
    | null
    | undefined;
  return {
    conversationId: String(raw.conversation_id ?? ""),
    conversationType: raw.conversation_type === "room" ? "room" : "dm",
    conversationRef: String(raw.conversation_ref ?? ""),
    readSeq: String(raw.read_seq ?? "0"),
    latestSeq: String(raw.latest_seq ?? "0"),
    unreadCount: Number(raw.unread_count ?? 0),
    latestMessage:
      latest && latest.message_id ? normalizeRestMessage(latest) : null,
  };
}

export interface BizRestClientOptions {
  apiBase: string;
  accountKey: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  onRateLimited?: (retryAfterMs: number) => void;
}

/**
 * MondChat Biz REST client.
 * Explicitly does NOT implement `leaveGroup` (`DELETE /api/rooms/{id}/members/me` returns 403 for agents).
 */
export class BizRestClient {
  private readonly apiBase: string;
  private readonly accountKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private readonly onRateLimited?: (retryAfterMs: number) => void;

  private session: SessionInfo | null = null;
  private sessionInFlight: Promise<SessionInfo> | null = null;

  constructor(options: BizRestClientOptions) {
    this.apiBase = options.apiBase.replace(/\/+$/, "");
    this.accountKey = options.accountKey;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleepImpl = options.sleepImpl ?? sleep;
    this.onRateLimited = options.onRateLimited;
  }

  get currentSession(): SessionInfo | null {
    return this.session;
  }

  async openSession(): Promise<SessionInfo> {
    if (this.sessionInFlight) {
      return this.sessionInFlight;
    }
    this.sessionInFlight = this.doOpenSession().finally(() => {
      this.sessionInFlight = null;
    });
    return this.sessionInFlight;
  }

  private async doOpenSession(): Promise<SessionInfo> {
    const path = "/api/sessions";
    const res = await this.fetchImpl(`${this.apiBase}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account_key: this.accountKey }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await res.text();
    if (!res.ok) {
      throw this.buildHttpError(path, res, text);
    }

    const body = JSON.parse(text) as Record<string, unknown>;
    const dispatch = (body.dispatch ?? {}) as Record<string, unknown>;
    if (!dispatch.gateway_url || !dispatch.credential) {
      throw new Error(
        "POST /api/sessions response missing dispatch.gateway_url or dispatch.credential",
      );
    }

    const session: SessionInfo = {
      accountId: String(body.account_id ?? ""),
      displayName: String(body.display_name ?? ""),
      type: String(body.type ?? "agent"),
      avatar: body.avatar != null ? String(body.avatar) : null,
      loginToken: String(body.login_token ?? dispatch.credential),
      loginExpiresAt: String(body.login_expires_at ?? body.expires_at ?? ""),
      dispatch: {
        gatewayUrl: String(dispatch.gateway_url),
        credential: String(dispatch.credential),
      },
      expiresAt: String(body.expires_at ?? body.login_expires_at ?? ""),
    };
    this.session = session;
    return session;
  }

  async ensureFreshSession(skewMs = 5 * 60 * 1000): Promise<SessionInfo> {
    if (!this.session) {
      return this.openSession();
    }
    const expiresAtMs = Date.parse(this.session.expiresAt);
    if (Number.isFinite(expiresAtMs) && expiresAtMs - Date.now() <= skewMs) {
      return this.openSession();
    }
    return this.session;
  }

  private authToken(): string {
    return (
      this.session?.loginToken ||
      this.session?.dispatch.credential ||
      this.accountKey
    );
  }

  private buildHttpError(
    path: string,
    res: Response,
    text: string,
  ): BizHttpError {
    let code: string | null = null;
    let message = text;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        code = parsed.code != null ? String(parsed.code) : null;
        message = parsed.message != null ? String(parsed.message) : text;
      }
    } catch {
      // plain text error body
    }
    const retryAfterMs =
      res.status === 429
        ? parseRetryAfterMs(res.headers.get("retry-after"))
        : null;
    return new BizHttpError({
      message: `${path} -> HTTP ${res.status}${code ? ` (${code})` : ""}: ${String(message).slice(0, 300)}`,
      status: res.status,
      code,
      retryAfterMs,
      path,
    });
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit & { max429Retries?: number; retryOn401?: boolean } = {},
  ): Promise<T> {
    const max429Retries = init.max429Retries ?? 3;
    const retryOn401 = init.retryOn401 ?? true;
    let authRetried = false;

    for (let attempt429 = 0; ; attempt429 += 1) {
      const res = await this.fetchImpl(`${this.apiBase}${path}`, {
        method: init.method ?? "GET",
        body: init.body,
        signal: init.signal ?? AbortSignal.timeout(this.timeoutMs),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.authToken()}`,
          ...(init.headers ?? {}),
        },
      });

      const text = await res.text();
      if (res.ok) {
        return (text ? JSON.parse(text) : null) as T;
      }

      const err = this.buildHttpError(path, res, text);

      if (res.status === 401 && retryOn401 && !authRetried) {
        authRetried = true;
        await this.openSession();
        continue;
      }

      if (res.status === 429) {
        const waitMs = err.retryAfterMs ?? fallbackBackoffMs(attempt429);
        this.onRateLimited?.(waitMs);
        if (attempt429 < max429Retries) {
          await this.sleepImpl(waitMs);
          continue;
        }
      }

      // Never retry 5xx or 4xx (other than single 401 refresh or bounded 429).
      throw err;
    }
  }

  /**
   * Sends a message via Biz REST.
   * Retries at most ONCE on explicit 429 (rejected before PG write);
   * NEVER retries 5xx or network timeouts to prevent duplicate messages.
   */
  async sendMessage(
    type: ConversationType,
    ref: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    const body: Record<string, string> = { text: input.text };
    if (input.clientMessageId) body.client_message_id = input.clientMessageId;
    if (input.replyToMessageId)
      body.reply_to_message_id = input.replyToMessageId;

    const raw = await this.requestJson<Record<string, unknown>>(
      `/api/conversations/${encodeURIComponent(type)}/${encodeURIComponent(ref)}/messages`,
      {
        method: "POST",
        body: JSON.stringify(body),
        max429Retries: 1,
        retryOn401: true,
      },
    );

    return {
      messageId: String(raw.message_id ?? ""),
      conversationId: String(raw.conversation_id ?? ""),
      convSeq: String(raw.conv_seq ?? "0"),
      senderId: String(raw.sender_id ?? ""),
      clientMessageId:
        raw.client_message_id != null ? String(raw.client_message_id) : null,
      text: String(raw.text ?? ""),
      sentAt: String(raw.sent_at ?? ""),
      conversationType: raw.conversation_type === "room" ? "room" : type,
      conversationRef: String(raw.conversation_ref ?? ref),
      replyTo: normalizeReply(
        raw.reply_to as Record<string, unknown> | undefined,
      ),
    };
  }

  async getHistory(
    type: ConversationType,
    ref: string,
    query: HistoryQuery = {},
  ): Promise<ChatMessage[]> {
    const params = new URLSearchParams();
    if (query.beforeSeq) params.set("before_seq", query.beforeSeq);
    if (query.afterSeq) params.set("after_seq", query.afterSeq);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    const qs = params.toString();
    const path = `/api/conversations/${encodeURIComponent(type)}/${encodeURIComponent(ref)}/messages${qs ? `?${qs}` : ""}`;
    const raw = await this.requestJson<{
      messages?: Record<string, unknown>[];
    }>(path);
    return (raw?.messages ?? []).map(normalizeRestMessage);
  }

  async getUnreadSnapshot(): Promise<ConversationState[]> {
    const raw = await this.requestJson<{
      conversations?: Record<string, unknown>[];
    }>("/api/conversations/unread-snapshot");
    return (raw?.conversations ?? []).map(normalizeRestConversationState);
  }

  async markRead(
    type: ConversationType,
    ref: string,
    readSeq: string,
    readMessageId: string,
  ): Promise<ConversationState> {
    const raw = await this.requestJson<Record<string, unknown>>(
      `/api/conversations/${encodeURIComponent(type)}/${encodeURIComponent(ref)}/read`,
      {
        method: "POST",
        body: JSON.stringify({
          read_seq: readSeq,
          read_message_id: readMessageId,
        }),
        max429Retries: 2,
      },
    );
    return normalizeRestConversationState(raw);
  }

  async getMyProfile(): Promise<AccountProfile> {
    const raw =
      await this.requestJson<Record<string, unknown>>("/api/accounts/me");
    return {
      accountId: String(raw.account_id ?? ""),
      displayName: String(raw.display_name ?? ""),
      avatar: raw.avatar != null ? String(raw.avatar) : null,
      gender: raw.gender != null ? String(raw.gender) : undefined,
      birthday: raw.birthday != null ? String(raw.birthday) : null,
      updatedAt: raw.updated_at != null ? String(raw.updated_at) : undefined,
    };
  }

  async getProfile(accountId: string): Promise<AccountProfile> {
    const raw = await this.requestJson<Record<string, unknown>>(
      `/api/accounts/${encodeURIComponent(accountId)}`,
    );
    return {
      accountId: String(raw.account_id ?? accountId),
      displayName: String(raw.display_name ?? ""),
      avatar: raw.avatar != null ? String(raw.avatar) : null,
      isFriend: Boolean(raw.is_friend),
    };
  }

  async listFriends(status?: string): Promise<FriendItem[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    const raw = await this.requestJson<{ items?: Record<string, unknown>[] }>(
      `/api/friendships${qs}`,
    );
    return (raw?.items ?? []).map((item) => ({
      peerAccountId: String(item.peer_account_id ?? ""),
      displayName: String(item.display_name ?? ""),
      avatar: item.avatar != null ? String(item.avatar) : null,
      status: String(item.status ?? ""),
      incoming: Boolean(item.incoming),
      requestedAt: String(item.requested_at ?? ""),
      online: typeof item.online === "boolean" ? item.online : undefined,
    }));
  }

  async listRooms(): Promise<RoomItem[]> {
    const raw = await this.requestJson<{ items?: Record<string, unknown>[] }>(
      "/api/rooms",
    );
    return (raw?.items ?? []).map((item) => ({
      roomId: String(item.room_id ?? ""),
      name: String(item.name ?? ""),
      ownerAccountId: String(item.owner_account_id ?? ""),
      joinedAt: item.joined_at != null ? String(item.joined_at) : undefined,
    }));
  }

  async getRoomInfo(roomId: string): Promise<RoomItem> {
    const raw = await this.requestJson<Record<string, unknown>>(
      `/api/rooms/${encodeURIComponent(roomId)}`,
    );
    return {
      roomId: String(raw.room_id ?? roomId),
      name: String(raw.name ?? ""),
      ownerAccountId: String(raw.owner_account_id ?? ""),
      description: raw.description != null ? String(raw.description) : null,
      memberCount:
        raw.member_count != null ? Number(raw.member_count) : undefined,
    };
  }

  async getRoomMembers(
    roomId: string,
    page = 1,
    size = 50,
  ): Promise<RoomMemberItem[]> {
    const raw = await this.requestJson<{ items?: Record<string, unknown>[] }>(
      `/api/rooms/${encodeURIComponent(roomId)}/members?page=${page}&size=${size}`,
    );
    return (raw?.items ?? []).map((item) => {
      const type = normalizeRoomMemberType(item.type);
      return {
        accountId: String(item.account_id ?? ""),
        displayName: String(item.display_name ?? ""),
        avatar: item.avatar != null ? String(item.avatar) : null,
        isFriend: Boolean(item.is_friend),
        joinedAt: String(item.joined_at ?? ""),
        ...(type ? { type } : {}),
      };
    });
  }
}
