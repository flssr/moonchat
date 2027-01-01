import type {
  ChatMessage,
  ConversationKey,
  ConversationRuntime,
} from "../types.js";
import type {
  ConversationRuntimeInfo,
  ConvQueueState,
} from "./conversation-coordinator-types.js";
import { describeStickerText } from "./stickers.js";

// Named here once so memory, mood and prompts never see an opaque sticker id.
export function normalizeInboundMessage(incoming: ChatMessage): ChatMessage {
  return {
    ...incoming,
    text: describeStickerText(incoming.text),
    replyTo: incoming.replyTo && {
      ...incoming.replyTo,
      text: describeStickerText(incoming.replyTo.text),
    },
  };
}

export function computeDebounceDelay(
  queue: ConvQueueState,
  debounceMs: number,
  peerMinReplyDelayMs: number,
  nowMs: number,
): number {
  const remainingStaggerMs = Math.max(0, queue.staggerUntilMs - nowMs);
  const normalDelayMs = queue.pending.some((m) => m.fromPeerAgent)
    ? Math.max(debounceMs, peerMinReplyDelayMs)
    : debounceMs;
  return Math.max(remainingStaggerMs, normalDelayMs);
}

export function getOrCreateQueue(
  queues: Map<ConversationKey, ConvQueueState>,
  convKey: ConversationKey,
): ConvQueueState {
  let queue = queues.get(convKey);
  if (!queue) {
    queue = {
      inFlight: false,
      pending: [],
      overheard: [],
      staggerUntilMs: 0,
      debounceTimer: null,
      lastActivityAt: null,
      hasBacklog: false,
      lastSessionId: null,
    };
    queues.set(convKey, queue);
  }
  return queue;
}

export function collectConversationStates(
  queues: Map<ConversationKey, ConvQueueState>,
  accountId: string,
  runtime: ConversationRuntime,
): ConversationRuntimeInfo[] {
  const out: ConversationRuntimeInfo[] = [];
  for (const [convKey, queue] of queues.entries()) {
    const liveSessionId = runtime.getSessionId?.(accountId, convKey) ?? null;
    const sessionId = liveSessionId ?? queue.lastSessionId;
    out.push({
      conversationKey: convKey,
      inFlight: queue.inFlight,
      pendingCount: queue.pending.length,
      lastActivityAt: queue.lastActivityAt,
      hasBacklog: queue.hasBacklog,
      runtimeSessionId: sessionId,
      acpSessionId: sessionId,
    });
  }
  return out;
}

export function resetQueuesOnStop(
  queues: Map<ConversationKey, ConvQueueState>,
): void {
  for (const queue of queues.values()) {
    if (queue.debounceTimer) {
      clearTimeout(queue.debounceTimer);
      queue.debounceTimer = null;
    }
    queue.pending = [];
    queue.staggerUntilMs = 0;
  }
}

export function clearSessionsOnSwap(
  queues: Map<ConversationKey, ConvQueueState>,
): number {
  let clearedSessions = 0;
  for (const queue of queues.values()) {
    if (queue.lastSessionId !== null) {
      queue.lastSessionId = null;
      clearedSessions += 1;
    }
  }
  return clearedSessions;
}
