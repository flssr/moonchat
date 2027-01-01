import { createHash, randomUUID } from "node:crypto";
import {
  parseConversationKey,
  type CompanionPort,
  type ConversationKey,
  type LogEntry,
  type OutboundPriority,
  type TransportPort,
} from "../types.js";
import type { OwnSentRing } from "./own-sent-ring.js";
import type { OutboundRateLimiter } from "./rate-limiter.js";
import { describeStickerText, splitOutboundMessages } from "./stickers.js";

export interface OutboundSenderDeps {
  accountId: string;
  transport: TransportPort;
  companion: CompanionPort;
  rateLimiter: OutboundRateLimiter;
  ownSentRing: OwnSentRing;
  chunkPauseMs: number;
  rateLimitMaxWaitMs: number;
  sendTotalBudgetMs: number;
  sleep: (ms: number) => Promise<void>;
  onOutboundSent: () => void;
  log: (level: LogEntry["level"], scope: string, message: string) => void;
}

export interface SendOutboundOptions {
  replyToMessageId?: string;
  priority?: OutboundPriority;
  turnId?: string;
  sentInTurnKeys?: Map<string, string>;
  proactive?: boolean;
  viaTool?: boolean;
}

/**
 * Splits outbound text (soft 120, hard 500 UTF-16), enforces token bucket (45/min account,
 * 14/min conversation), sends via L1 with inter-chunk pause, and persists raw JSONL.
 */
export async function sendOutboundMessage(
  deps: OutboundSenderDeps,
  convKey: ConversationKey,
  text: string,
  options: SendOutboundOptions = {},
): Promise<{
  sentCount: number;
  messageIds: string[];
  unknownStickers?: string[];
}> {
  const { chunks, unknownStickers } = splitOutboundMessages(text);
  const unknown = unknownStickers.length > 0 ? { unknownStickers } : {};
  if (unknownStickers.length > 0) {
    deps.log(
      "warn",
      "orchestrator",
      `Dropped unknown sticker name(s) (${convKey}): ${unknownStickers.join(", ")}`,
    );
  }
  if (chunks.length === 0) {
    return { sentCount: 0, messageIds: [], ...unknown };
  }

  const { type, ref } = parseConversationKey(convKey);
  const priority = options.priority ?? "P0";
  const messageIds: string[] = [];
  // (c) Enforce a single-call wall-clock total budget across all chunks (< 150s MCP bridge timeout < 180s turn limit).
  // When using standard budgets (> 30s), reserve 25s headroom (20s REST timeout + 5s margin) before starting a chunk's REST call.
  const callDeadline = Date.now() + deps.sendTotalBudgetMs;
  const restHeadroomMs = deps.sendTotalBudgetMs > 30_000 ? 25_000 : 0;

  for (let i = 0; i < chunks.length; i += 1) {
    // S4: Deterministic idempotency key per (turnId, text, chunkIndex) so same-turn retries
    // reuse `client_message_id` and skip already-succeeded identical chunks locally (intentional same-turn dedup).
    const clientMessageId = options.turnId
      ? `jk_${createHash("sha256").update(`${options.turnId}:${text}:${i}`).digest("hex").slice(0, 24)}`
      : `jk_${randomUUID()}`;

    const prevSentId = options.sentInTurnKeys?.get(clientMessageId);
    if (prevSentId) {
      messageIds.push(prevSentId);
      continue;
    }

    const remainingMs = callDeadline - Date.now();
    const budgetWaitCap = Math.max(0, remainingMs - restHeadroomMs);
    if (
      remainingMs <= 0 ||
      (restHeadroomMs > 0 && remainingMs <= restHeadroomMs)
    ) {
      deps.log(
        "warn",
        "rate-limiter",
        `Outbound total budget exhausted; aborting early before MCP bridge timeout (${convKey}, chunk=${i + 1}/${chunks.length}, budgetMs=${deps.sendTotalBudgetMs})`,
      );
      if (priority === "P2" && i === 0) {
        return { sentCount: 0, messageIds: [] };
      }
      throw new Error(
        `Outbound send total budget (${deps.sendTotalBudgetMs}ms) exceeded before chunk ${i + 1}/${chunks.length} (${convKey}); retryable with same turn idempotency key`,
      );
    }

    const maxWaitForChunk = Math.min(deps.rateLimitMaxWaitMs, budgetWaitCap);
    const allowed = await deps.rateLimiter.acquire(
      deps.accountId,
      convKey,
      priority,
      maxWaitForChunk,
    );
    if (!allowed) {
      const hitTotalBudget = maxWaitForChunk < deps.rateLimitMaxWaitMs;
      deps.log(
        "warn",
        "rate-limiter",
        hitTotalBudget
          ? `Failed to acquire rate-limit token within outbound total budget (${convKey}, priority=${priority}, chunk=${i + 1}/${chunks.length}, budgetMs=${deps.sendTotalBudgetMs})`
          : `Outbound rate limiter rejected send (${convKey}, priority=${priority}, chunk=${i + 1}/${chunks.length})`,
      );
      // S6: Never silently truncate a P0/P1 or mid-message multi-chunk reply!
      if (priority === "P2" && i === 0) {
        return { sentCount: 0, messageIds: [] };
      }
      if (hitTotalBudget) {
        throw new Error(
          `Outbound send total budget (${deps.sendTotalBudgetMs}ms) exceeded while waiting for rate limit (${convKey}, sent ${i}/${chunks.length} chunks); retryable with same turn idempotency key`,
        );
      }
      throw new Error(
        `Outbound rate limit exhausted (${convKey}, priority=${priority}, sent ${i}/${chunks.length} chunks)`,
      );
    }

    deps.ownSentRing.remember(null, clientMessageId);
    let sent: Awaited<ReturnType<typeof deps.transport.sendMessage>>;
    try {
      sent = await deps.transport.sendMessage(type, ref, {
        text: chunks[i],
        clientMessageId,
        replyToMessageId: i === 0 ? options.replyToMessageId : undefined,
      });
    } catch (err) {
      deps.ownSentRing.forgetClientId(clientMessageId);
      throw err;
    }

    options.sentInTurnKeys?.set(clientMessageId, sent.messageId);
    deps.ownSentRing.remember(
      sent.messageId,
      sent.clientMessageId ?? clientMessageId,
    );
    messageIds.push(sent.messageId);
    deps.onOutboundSent();

    try {
      await deps.companion.recordOutbound(deps.accountId, convKey, {
        ...sent,
        text: describeStickerText(sent.text),
      });
    } catch {
      // non-fatal
    }

    if (i < chunks.length - 1 && deps.chunkPauseMs > 0) {
      const pauseBudget = Math.max(
        0,
        callDeadline - Date.now() - restHeadroomMs,
      );
      if (pauseBudget > 0) {
        await deps.sleep(Math.min(deps.chunkPauseMs, pauseBudget));
      }
    }
  }

  return { sentCount: messageIds.length, messageIds, ...unknown };
}
