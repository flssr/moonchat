import WebSocket from "ws";
import type { ChatMessage, ConversationState, TypingEvent } from "../types.js";
import {
  loadWsCodec,
  normalizeWsConversationState,
  normalizeWsMessage,
  normalizeWsTyping,
  type WsCodec,
} from "./proto.js";

export function toWsUrl(gatewayUrl: string): string {
  const url = String(gatewayUrl ?? "").trim();
  if (url.startsWith("ws://") || url.startsWith("wss://")) return url;
  if (url.startsWith("https://"))
    return `wss://${url.slice("https://".length)}`;
  if (url.startsWith("http://")) return `ws://${url.slice("http://".length)}`;
  return `ws://${url}`;
}

export interface DispatchWsClientOptions {
  gatewayUrl: string;
  credential: string;
  selfAccountId?: string;
  authTimeoutMs?: number;
  typingThrottleMs?: number;
  codec?: WsCodec;
  onReady?: (info: {
    connectionId: string;
    heartbeatIntervalMs: number;
  }) => void;
  onMessageCreated?: (message: ChatMessage) => void;
  onConversationRead?: (state: ConversationState) => void;
  onTyping?: (event: TypingEvent) => void;
  onClose?: (error: Error) => void;
}

export class DispatchWsClient {
  private readonly gatewayUrl: string;
  private readonly credential: string;
  private readonly selfAccountId?: string;
  private readonly authTimeoutMs: number;
  private readonly typingThrottleMs: number;
  private readonly codec: WsCodec;
  private readonly callbacks: Pick<
    DispatchWsClientOptions,
    | "onReady"
    | "onMessageCreated"
    | "onConversationRead"
    | "onTyping"
    | "onClose"
  >;

  private socket: WebSocket | null = null;
  private stopped = false;
  private ready = false;
  private closeNotified = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private heartbeatIntervalMs = 10_000;
  private lastInboundAt = 0;

  // Private chat TypingSignal throttling (<= 1 frame/sec per connection)
  private lastTypingSentAt = 0;
  private pendingTypingPeer: string | null = null;
  private typingFlushTimer: NodeJS.Timeout | null = null;

  private readyResolve:
    | ((info: { connectionId: string; heartbeatIntervalMs: number }) => void)
    | null = null;
  private readyReject: ((err: Error) => void) | null = null;

  constructor(options: DispatchWsClientOptions) {
    this.gatewayUrl = options.gatewayUrl;
    this.credential = options.credential;
    this.selfAccountId = options.selfAccountId;
    this.authTimeoutMs = options.authTimeoutMs ?? 10_000;
    this.typingThrottleMs = Math.max(1000, options.typingThrottleMs ?? 1000);
    this.codec = options.codec ?? loadWsCodec();
    this.callbacks = {
      onReady: options.onReady,
      onMessageCreated: options.onMessageCreated,
      onConversationRead: options.onConversationRead,
      onTyping: options.onTyping,
      onClose: options.onClose,
    };
  }

  get isReady(): boolean {
    return this.ready && !this.stopped;
  }

  async start(): Promise<{
    connectionId: string;
    heartbeatIntervalMs: number;
  }> {
    this.stopped = false;
    this.ready = false;
    this.closeNotified = false;
    this.lastInboundAt = Date.now();

    const ws = new WebSocket(toWsUrl(this.gatewayUrl));
    this.socket = ws;

    ws.on("message", (data) => {
      const buf = Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer);
      this.handleFrame(buf);
    });
    ws.on("close", (code, reason) => {
      const suffix = reason?.length ? ` (${reason.toString("utf8")})` : "";
      this.fail(new Error(`Dispatch WS closed (code=${code})${suffix}`));
    });
    ws.on("error", (err) => {
      this.fail(err instanceof Error ? err : new Error(String(err)));
    });

    const opened = new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (err) => reject(err));
    });

    const readyPromise = new Promise<{
      connectionId: string;
      heartbeatIntervalMs: number;
    }>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });

    let authTimer: NodeJS.Timeout | undefined;
    try {
      await opened;
      this.lastInboundAt = Date.now();
      ws.send(
        this.codec.encodeClientFrame({
          authenticate: { jwt: this.credential },
        }),
      );

      authTimer = setTimeout(() => {
        this.fail(
          new Error(
            `Dispatch did not respond with READY within ${this.authTimeoutMs}ms`,
          ),
        );
      }, this.authTimeoutMs);
      authTimer.unref?.();

      const info = await readyPromise;
      clearTimeout(authTimer);
      return info;
    } catch (err) {
      if (authTimer) clearTimeout(authTimer);
      const error = err instanceof Error ? err : new Error(String(err));
      this.fail(error);
      throw error;
    }
  }

  stop(): void {
    this.stopped = true;
    this.cleanupTimers();
    this.closeSocket();
    this.settleReadyError(new Error("Dispatch WS stopped"));
  }

  /**
   * Sends a private-chat TypingSignal, throttled to <= 1 frame/second per connection
   * with trailing coalescing so rapid bursts never exceed Dispatch's rate limit.
   */
  sendTyping(peerAccountId: string): boolean {
    if (
      !this.isReady ||
      !this.socket ||
      this.socket.readyState !== WebSocket.OPEN
    ) {
      return false;
    }
    const peer = String(peerAccountId ?? "").trim();
    if (!peer || peer === this.selfAccountId) {
      return false;
    }

    const now = Date.now();
    const elapsed = now - this.lastTypingSentAt;
    if (elapsed >= this.typingThrottleMs) {
      this.pendingTypingPeer = null;
      if (this.typingFlushTimer) {
        clearTimeout(this.typingFlushTimer);
        this.typingFlushTimer = null;
      }
      return this.writeTypingNow(peer, now);
    }

    // Coalesce within the throttle window.
    this.pendingTypingPeer = peer;
    if (!this.typingFlushTimer) {
      const waitMs = Math.max(10, this.typingThrottleMs - elapsed);
      this.typingFlushTimer = setTimeout(() => {
        this.typingFlushTimer = null;
        const target = this.pendingTypingPeer;
        this.pendingTypingPeer = null;
        if (target && this.isReady) {
          this.writeTypingNow(target, Date.now());
        }
      }, waitMs);
      this.typingFlushTimer.unref?.();
    }
    return true;
  }

  private writeTypingNow(peerAccountId: string, now: number): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    try {
      this.socket.send(
        this.codec.encodeClientFrame({
          typing: { peerAccountId },
        }),
      );
      this.lastTypingSentAt = now;
      return true;
    } catch {
      // Typing failure must never tear down the chat connection.
      return false;
    }
  }

  private handleFrame(raw: Buffer): void {
    if (this.stopped) return;
    this.lastInboundAt = Date.now();

    let frame: Record<string, unknown>;
    try {
      frame = this.codec.decodeServerFrame(raw);
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    if (frame.ready) {
      if (this.ready) {
        this.fail(new Error("Dispatch protocol error: duplicate READY frame"));
        return;
      }
      const readyPayload = frame.ready as Record<string, unknown>;
      const connectionId = String(readyPayload.connectionId ?? "");
      this.heartbeatIntervalMs = Math.max(
        1000,
        Number(readyPayload.heartbeatIntervalMs ?? 10_000) || 10_000,
      );
      const info = {
        connectionId,
        heartbeatIntervalMs: this.heartbeatIntervalMs,
      };
      this.ready = true;
      // Invoke onReady synchronously BEFORE resolving promise so SyncEngine enters SYNCING immediately.
      this.callbacks.onReady?.(info);
      this.readyResolve?.(info);
      this.readyResolve = null;
      this.readyReject = null;
      this.startHeartbeat();
      return;
    }

    if (!this.ready) {
      this.fail(
        new Error("Dispatch protocol error: received frame before READY"),
      );
      return;
    }

    if (frame.heartbeatAck) {
      return;
    }

    if (frame.messageCreated) {
      try {
        const msg = normalizeWsMessage(
          frame.messageCreated as Record<string, unknown>,
        );
        this.callbacks.onMessageCreated?.(msg);
      } catch {
        // Isolate single message handler error from closing transport.
      }
      return;
    }

    if (frame.conversationRead) {
      try {
        const convRead = frame.conversationRead as Record<string, unknown>;
        if (convRead.state) {
          const state = normalizeWsConversationState(
            convRead.state as Record<string, unknown>,
          );
          this.callbacks.onConversationRead?.(state);
        }
      } catch {
        // Isolate handler error.
      }
      return;
    }

    if (frame.typing) {
      try {
        const evt = normalizeWsTyping(frame.typing as Record<string, unknown>);
        this.callbacks.onTyping?.(evt);
      } catch {
        // Typing never breaks connection.
      }
      return;
    }

    if (frame.protocolError) {
      const code = String(
        (frame.protocolError as Record<string, unknown>).code ?? "unknown",
      );
      this.fail(new Error(`Dispatch protocol_error: ${code}`));
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (this.stopped || !this.ready) return;
      // Dispatch enforces 3x heartbeat_interval inbound idle deadline.
      if (Date.now() - this.lastInboundAt > this.heartbeatIntervalMs * 3) {
        this.fail(new Error("Dispatch inbound idle timeout (3x heartbeat)"));
        return;
      }
      try {
        this.socket?.send(this.codec.encodeClientFrame({ heartbeat: {} }));
      } catch (err) {
        this.fail(err instanceof Error ? err : new Error(String(err)));
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private cleanupTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.typingFlushTimer) {
      clearTimeout(this.typingFlushTimer);
      this.typingFlushTimer = null;
    }
    this.pendingTypingPeer = null;
  }

  private closeSocket(): void {
    const ws = this.socket;
    this.socket = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
  }

  private settleReadyError(err: Error): void {
    if (this.readyReject) {
      const reject = this.readyReject;
      this.readyResolve = null;
      this.readyReject = null;
      reject(err);
    }
  }

  private fail(error: Error): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cleanupTimers();
    this.closeSocket();
    if (!this.ready) {
      this.settleReadyError(error);
      return;
    }
    if (this.closeNotified) return;
    this.closeNotified = true;
    this.callbacks.onClose?.(error);
  }
}
