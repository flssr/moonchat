import type {
  ConversationKey,
  ConversationType,
  SyncCursorMap,
} from "../types.js";

export interface AccountConversationSummary {
  conversationKey: ConversationKey;
  conversationType: ConversationType;
  conversationRef: string;
  displayName?: string | null;
  unreadCount: number;
  pendingCount: number;
  latestSeq: string;
  lastReadSeq: string;
  lastActivityAt: string | null;
  isBacklog: boolean;
  inFlight: boolean;
  runtimeSessionId: string | null;
  acpSessionId: string | null;
}

export interface ConversationStateSnapshot {
  conversationKey: ConversationKey;
  pendingCount: number;
  lastActivityAt: string | null;
  hasBacklog: boolean;
  inFlight: boolean;
  runtimeSessionId: string | null;
}

export function buildAccountConversations(params: {
  cursors: SyncCursorMap;
  states?: ConversationStateSnapshot[];
  sessionIdFor?: (convKey: ConversationKey) => string | null;
  displayNameFor: (convKey: ConversationKey) => string | null;
}): AccountConversationSummary[] {
  const byKey = new Map<string, AccountConversationSummary>();

  for (const [key, cursor] of Object.entries(params.cursors)) {
    const convKey = key as ConversationKey;
    const liveSid = params.sessionIdFor?.(convKey) ?? null;
    byKey.set(convKey, {
      conversationKey: convKey,
      conversationType: cursor.conversationType,
      conversationRef: cursor.conversationRef,
      displayName: params.displayNameFor(convKey),
      unreadCount: cursor.unreadCount ?? 0,
      pendingCount: 0,
      latestSeq: cursor.latestSeq ?? "0",
      lastReadSeq: cursor.lastReadSeq ?? "0",
      lastActivityAt: cursor.lastSnapshotAt ?? null,
      isBacklog: Boolean(cursor.historyExhaustedTargetSeq),
      inFlight: false,
      runtimeSessionId: liveSid,
      acpSessionId: liveSid,
    });
  }

  for (const info of params.states ?? []) {
    const existing = byKey.get(info.conversationKey);
    const [type, ...rest] = info.conversationKey.split(":");
    const convType: ConversationType = type === "room" ? "room" : "dm";
    const convRef = rest.join(":");
    const sessionId =
      info.runtimeSessionId ?? existing?.runtimeSessionId ?? null;
    byKey.set(info.conversationKey, {
      conversationKey: info.conversationKey,
      conversationType: existing?.conversationType ?? convType,
      conversationRef: existing?.conversationRef ?? convRef,
      displayName:
        existing?.displayName ?? params.displayNameFor(info.conversationKey),
      unreadCount: existing?.unreadCount ?? info.pendingCount,
      pendingCount: info.pendingCount,
      latestSeq: existing?.latestSeq ?? "0",
      lastReadSeq: existing?.lastReadSeq ?? "0",
      lastActivityAt: info.lastActivityAt ?? existing?.lastActivityAt ?? null,
      isBacklog: info.hasBacklog || Boolean(existing?.isBacklog),
      inFlight: info.inFlight,
      runtimeSessionId: sessionId,
      acpSessionId: sessionId,
    });
  }

  return [...byKey.values()].sort((a, b) =>
    (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? ""),
  );
}
