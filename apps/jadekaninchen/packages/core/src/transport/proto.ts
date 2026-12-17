import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import protobuf from "protobufjs";
import type {
  ChatMessage,
  ConversationState,
  ConversationType,
  MessageReply,
  TypingEvent,
} from "../types.js";

export const MAX_FRAME_BYTES = 1 << 20; // 1 MiB guardrail

export function resolveWsProtoPath(): string {
  const envPath = process.env.MONDCHAT_WS_PROTO_PATH?.trim();
  if (envPath) {
    const resolved = path.resolve(envPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`MONDCHAT_WS_PROTO_PATH does not exist: ${resolved}`);
    }
    return resolved;
  }

  // Walk upward from this module to find either a packaged `proto/ws.proto`
  // or the repository `backend/mondchat-common/src/main/proto/ws.proto`.
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 10; depth += 1) {
    const packagedCandidate = path.join(dir, "proto", "ws.proto");
    if (fs.existsSync(packagedCandidate)) {
      return packagedCandidate;
    }
    const candidate = path.join(
      dir,
      "backend",
      "mondchat-common",
      "src",
      "main",
      "proto",
      "ws.proto",
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    "Unable to locate real backend/mondchat-common/src/main/proto/ws.proto. " +
      "Set MONDCHAT_WS_PROTO_PATH when running outside the MoonChat monorepo.",
  );
}

export interface WsCodec {
  readonly protoPath: string;
  encodeClientFrame(payload: Record<string, unknown>): Buffer;
  decodeClientFrame(raw: Buffer | Uint8Array): Record<string, unknown>;
  encodeServerFrame(payload: Record<string, unknown>): Buffer;
  decodeServerFrame(raw: Buffer | Uint8Array): Record<string, unknown>;
}

let cachedCodec: WsCodec | null = null;

export function encodeVarint32(value: number): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
    throw new Error(`Invalid varint32 length: ${value}`);
  }
  const bytes: number[] = [];
  let n = value;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

export function decodeVarint32(
  buffer: Buffer,
  offset = 0,
): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let index = offset;
  while (index < buffer.length && shift <= 28) {
    const byte = buffer[index++];
    value |= (byte & 0x7f) << shift;
    if (byte < 0x80) {
      return { value, offset: index };
    }
    shift += 7;
  }
  throw new Error("Invalid Dispatch frame varint32 length prefix");
}

export function loadWsCodec(protoPathOverride?: string): WsCodec {
  if (!protoPathOverride && cachedCodec) {
    return cachedCodec;
  }
  const protoPath = protoPathOverride
    ? path.resolve(protoPathOverride)
    : resolveWsProtoPath();
  const root = protobuf.loadSync(protoPath);

  // Verify the real ws.proto schema (including reply_to and Typing/TypingSignal).
  const ClientFrame = root.lookupType("mondchat.ws.ClientFrame");
  const ServerFrame = root.lookupType("mondchat.ws.ServerFrame");
  const MessageCreated = root.lookupType("mondchat.ws.MessageCreated");
  const TypingSignal = root.lookupType("mondchat.ws.TypingSignal");
  const Typing = root.lookupType("mondchat.ws.Typing");
  const ConversationRead = root.lookupType("mondchat.ws.ConversationRead");

  if (!MessageCreated.fields.replyTo) {
    throw new Error(
      `Loaded ws.proto (${protoPath}) is missing MessageCreated.reply_to; refusing stale schema.`,
    );
  }
  if (
    !TypingSignal.fields.peerAccountId ||
    !Typing.fields.expiresInMs ||
    !ConversationRead.fields.state
  ) {
    throw new Error(
      `Loaded ws.proto (${protoPath}) is missing required fields.`,
    );
  }

  const encode = (
    type: protobuf.Type,
    payload: Record<string, unknown>,
  ): Buffer => {
    const err = type.verify(payload);
    if (err) {
      throw new Error(
        `Protobuf payload verification failed (${type.name}): ${err}`,
      );
    }
    const body = type.encode(type.create(payload)).finish();
    return Buffer.concat([encodeVarint32(body.length), Buffer.from(body)]);
  };

  const decode = (
    type: protobuf.Type,
    raw: Buffer | Uint8Array,
  ): Record<string, unknown> => {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const { value: length, offset } = decodeVarint32(buf, 0);
    if (
      length <= 0 ||
      length > MAX_FRAME_BYTES ||
      offset + length > buf.length
    ) {
      throw new Error(
        `Invalid Dispatch frame length: ${length} (buffer=${buf.length})`,
      );
    }
    const msg = type.decode(buf.subarray(offset, offset + length));
    return type.toObject(msg, {
      longs: Number,
      enums: String,
      defaults: false,
      oneofs: true,
    }) as Record<string, unknown>;
  };

  const codec: WsCodec = {
    protoPath,
    encodeClientFrame: (payload) => encode(ClientFrame, payload),
    decodeClientFrame: (raw) => decode(ClientFrame, raw),
    encodeServerFrame: (payload) => encode(ServerFrame, payload),
    decodeServerFrame: (raw) => decode(ServerFrame, raw),
  };

  if (!protoPathOverride) {
    cachedCodec = codec;
  }
  return codec;
}

function asConversationType(value: unknown): ConversationType {
  return value === "room" ? "room" : "dm";
}

export function normalizeReply(
  raw: Record<string, unknown> | null | undefined,
): MessageReply | null {
  if (!raw || (!raw.messageId && !raw.message_id)) return null;
  return {
    messageId: String(raw.messageId ?? raw.message_id ?? ""),
    senderId: String(raw.senderId ?? raw.sender_id ?? ""),
    text: String(raw.text ?? ""),
  };
}

export function normalizeWsMessage(raw: Record<string, unknown>): ChatMessage {
  return {
    messageId: String(raw.messageId ?? ""),
    conversationId: String(raw.conversationId ?? ""),
    convSeq: String(raw.convSeq ?? "0"),
    senderId: String(raw.senderId ?? ""),
    clientMessageId:
      raw.clientMessageId != null ? String(raw.clientMessageId) : null,
    text: String(raw.text ?? ""),
    sentAt: String(raw.createdAt ?? ""),
    unreadDelta: Number(raw.unreadDelta ?? 0),
    conversationType: asConversationType(raw.conversationType),
    conversationRef: String(raw.conversationRef ?? ""),
    replyTo: normalizeReply(raw.replyTo as Record<string, unknown> | undefined),
  };
}

export function normalizeWsConversationState(
  raw: Record<string, unknown>,
): ConversationState {
  const latest = raw.latestMessage as Record<string, unknown> | undefined;
  return {
    conversationId: String(raw.conversationId ?? ""),
    conversationType: asConversationType(raw.conversationType),
    conversationRef: String(raw.conversationRef ?? ""),
    readSeq: String(raw.readSeq ?? "0"),
    latestSeq: String(raw.latestSeq ?? "0"),
    unreadCount: Number(raw.unreadCount ?? 0),
    latestMessage:
      latest && latest.messageId ? normalizeWsMessage(latest) : null,
  };
}

export function normalizeWsTyping(raw: Record<string, unknown>): TypingEvent {
  return {
    senderId: String(raw.senderId ?? ""),
    sentAt: String(raw.sentAt ?? ""),
    expiresInMs: Number(raw.expiresInMs ?? 5000),
  };
}
