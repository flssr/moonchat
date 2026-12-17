import type {
  AccountProfile,
  ChatMessage,
  ConversationState,
  ConversationType,
  FriendItem,
  HistoryQuery,
  RoomItem,
  RoomMemberItem,
  SendMessageInput,
  SendMessageResult,
  SessionInfo,
  SyncCursorMap,
  SyncState,
  TransportEvents,
  TransportPort,
} from "../types.js";
import { BizHttpError, BizRestClient } from "./biz-client.js";
import { DispatchWsClient } from "./dispatch-client.js";
import type { WsCodec } from "./proto.js";
import { SyncEngine } from "./sync-engine.js";

export interface MondChatTransportOptions {
  apiBase: string;
  accountKey: string;
  cursorsFile?: string;
  backlogThresholdMs?: number;
  periodicSnapshotMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  codec?: WsCodec;
  fetchImpl?: typeof fetch;
}

export class MondChatTransport implements TransportPort {
  private readonly options: MondChatTransportOptions;
  private readonly biz: BizRestClient;
  private syncEngine: SyncEngine | null = null;
  private wsClient: DispatchWsClient | null = null;
  private events: TransportEvents = {};
  private session: SessionInfo | null = null;

  private stopping = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;

  constructor(options: MondChatTransportOptions) {
    this.options = options;
    this.biz = new BizRestClient({
      apiBase: options.apiBase,
      accountKey: options.accountKey,
      fetchImpl: options.fetchImpl,
      onRateLimited: (retryAfterMs) => {
        this.events.onRateLimited?.(retryAfterMs);
      },
    });
  }

  get state(): SyncState {
    return this.syncEngine?.state ?? "DISCONNECTED";
  }

  get accountId(): string | null {
    return this.session?.accountId ?? null;
  }

  get displayName(): string | null {
    return this.session?.displayName ?? null;
  }

  async start(events: TransportEvents): Promise<void> {
    this.events = events;
    this.stopping = false;
    this.reconnectAttempt = 0;

    this.syncEngine = new SyncEngine({
      cursorsFile: this.options.cursorsFile,
      dataSource: this.biz,
      backlogThresholdMs: this.options.backlogThresholdMs,
      periodicSnapshotMs: this.options.periodicSnapshotMs,
      onStateChange: (state, detail) =>
        this.events.onStateChange?.(state, detail),
      onMessage: (msg) => this.events.onMessage?.(msg),
      onConversationRead: (st) => this.events.onConversationRead?.(st),
      onTyping: (evt) => this.events.onTyping?.(evt),
      onBufferOverflow: () => {
        this.wsClient?.stop();
        this.scheduleReconnect(new Error("SYNC buffer overflow"));
      },
      onError: (err) => this.events.onError?.(err),
    });

    try {
      await this.connectOnce();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      // S3: Hard auth/frozen failures (401/403) fail fast; transient startup failures
      // keep the transport active and enter exponential backoff reconnect!
      if (
        error instanceof BizHttpError &&
        (error.status === 401 || error.status === 403)
      ) {
        this.syncEngine.handleDisconnected(error.message);
        throw error;
      }
      this.syncEngine.handleDisconnected(error.message);
      this.events.onError?.(error);
      this.scheduleReconnect(error);
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const ws = this.wsClient;
    this.wsClient = null;
    ws?.stop();
    this.syncEngine?.handleDisconnected("stopped");
  }

  private async connectOnce(): Promise<void> {
    if (this.stopping || !this.syncEngine) return;
    this.syncEngine.setConnecting();

    const session = await this.biz.openSession();
    this.session = session;
    this.scheduleSessionRefresh(session);

    const ws = new DispatchWsClient({
      gatewayUrl: session.dispatch.gatewayUrl,
      credential: session.dispatch.credential,
      selfAccountId: session.accountId,
      codec: this.options.codec,
      onReady: () => {
        this.reconnectAttempt = 0;
        if (this.syncEngine) {
          this.syncEngine.handleReady().catch((err) => {
            this.events.onError?.(
              err instanceof Error ? err : new Error(String(err)),
            );
          });
        }
      },
      onMessageCreated: (msg) => this.syncEngine?.handleMessageCreated(msg),
      onConversationRead: (st) => this.syncEngine?.handleConversationRead(st),
      onTyping: (evt) => this.syncEngine?.handleTyping(evt),
      onClose: (err) => {
        if (this.stopping) return;
        this.syncEngine?.handleDisconnected(err.message);
        this.events.onError?.(err);
        this.scheduleReconnect(err);
      },
    });
    this.wsClient = ws;
    await ws.start();
  }

  private scheduleSessionRefresh(session: SessionInfo): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    const expMs = Date.parse(session.expiresAt);
    if (!Number.isFinite(expMs)) return;
    const ttlMs = expMs - Date.now();
    // Refresh at 75% of TTL (minimum 30s, maximum 24h to fit Node setTimeout).
    const delayMs = Math.min(
      24 * 60 * 60 * 1000,
      Math.max(30_000, Math.floor(ttlMs * 0.75)),
    );
    this.refreshTimer = setTimeout(async () => {
      if (this.stopping) return;
      try {
        const refreshed = await this.biz.openSession();
        this.session = refreshed;
        this.scheduleSessionRefresh(refreshed);
      } catch (err) {
        this.events.onError?.(
          err instanceof Error ? err : new Error(String(err)),
        );
      }
    }, delayMs);
    this.refreshTimer.unref?.();
  }

  private scheduleReconnect(err: Error): void {
    if (this.stopping) return;
    // Do not spin reconnect on hard auth/frozen failures.
    if (
      err instanceof BizHttpError &&
      (err.status === 401 || err.status === 403)
    ) {
      return;
    }
    if (this.reconnectTimer) return;

    const base = this.options.reconnectBaseMs ?? 1500;
    const max = this.options.reconnectMaxMs ?? 30_000;
    const delay = Math.min(max, base * Math.pow(2, this.reconnectAttempt));
    const jitter = Math.floor(Math.random() * Math.min(1000, delay * 0.2));
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.stopping) return;
      try {
        await this.connectOnce();
      } catch (connectErr) {
        const error =
          connectErr instanceof Error
            ? connectErr
            : new Error(String(connectErr));
        this.syncEngine?.handleDisconnected(error.message);
        this.events.onError?.(error);
        this.scheduleReconnect(error);
      }
    }, delay + jitter);
    this.reconnectTimer.unref?.();
  }

  async sendMessage(
    type: ConversationType,
    ref: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    await this.biz.ensureFreshSession();
    const res = await this.biz.sendMessage(type, ref, input);
    this.syncEngine?.recordLocalSentMessage({
      conversationId: res.conversationId,
      conversationType: res.conversationType,
      conversationRef: res.conversationRef,
      convSeq: res.convSeq,
    });
    return res;
  }

  sendTyping(peerAccountId: string): boolean {
    return this.wsClient?.sendTyping(peerAccountId) ?? false;
  }

  async markRead(
    type: ConversationType,
    ref: string,
    readSeq: string,
    readMessageId: string,
  ): Promise<ConversationState> {
    const state = await this.biz.markRead(type, ref, readSeq, readMessageId);
    this.syncEngine?.recordLocalReadState(state);
    return state;
  }

  getHistory(
    type: ConversationType,
    ref: string,
    query?: HistoryQuery,
  ): Promise<ChatMessage[]> {
    return this.biz.getHistory(type, ref, query);
  }

  getUnreadSnapshot(): Promise<ConversationState[]> {
    return this.biz.getUnreadSnapshot();
  }

  getMyProfile(): Promise<AccountProfile> {
    return this.biz.getMyProfile();
  }

  getProfile(accountId: string): Promise<AccountProfile> {
    return this.biz.getProfile(accountId);
  }

  listFriends(status?: string): Promise<FriendItem[]> {
    return this.biz.listFriends(status);
  }

  listRooms(): Promise<RoomItem[]> {
    return this.biz.listRooms();
  }

  getRoomInfo(roomId: string): Promise<RoomItem> {
    return this.biz.getRoomInfo(roomId);
  }

  getRoomMembers(
    roomId: string,
    page?: number,
    size?: number,
  ): Promise<RoomMemberItem[]> {
    return this.biz.getRoomMembers(roomId, page, size);
  }

  getCursors(): SyncCursorMap {
    return this.syncEngine?.getCursors() ?? {};
  }
}
