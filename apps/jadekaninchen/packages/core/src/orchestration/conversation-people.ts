import {
  parseConversationKey,
  type ChatMessage,
  type ConversationKey,
  type ConversationPeople,
  type ConversationType,
  type RoomMemberType,
  type TransportPort,
} from "../types.js";
import { scheduleUnrefTimeout } from "../sleep.js";
import { cleanDisplayName, findBoundedMentionIndex } from "./group-gate.js";

export interface ManagedAiAccount {
  accountId: string;
  displayName: string;
}

const MEMBERS_TTL_MS = 10 * 60_000;
const MEMBERS_RETRY_MS = 60_000;
const MEMBERS_PAGE_SIZE = 50;
const MAX_MEMBER_PAGES = 4;
const PREWARM_TIMEOUT_MS = 1_000;

interface RoomMemberInfo {
  displayName: string;
  type?: RoomMemberType;
}

interface CachedMembers {
  members: Map<string, RoomMemberInfo>;
  expiresAt: number;
  loaded: boolean;
}

function firstMentionIndex(text: string, targets: string[]): number {
  let earliest = -1;
  for (const target of targets) {
    const idx = findBoundedMentionIndex(text, target);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) earliest = idx;
  }
  return earliest;
}

function normalizeMemberType(raw: unknown): RoomMemberType | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  return value === "human" || value === "agent" ? value : undefined;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cancel = scheduleUnrefTimeout(ms, () => {
      if (settled) return;
      settled = true;
      reject(new Error("timeout"));
    });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cancel();
        reject(error);
      },
    );
  });
}

/** Knows which names belong to the ids in a conversation and which of them are sibling AIs. */
export class ConversationPeopleDirectory {
  private readonly rooms = new Map<string, CachedMembers>();
  private readonly knownAgentIds = new Set<string>();
  private readonly inFlight = new Map<
    string,
    Promise<Map<string, RoomMemberInfo>>
  >();
  private readonly lastUnknownRefreshAt = new Map<string, number>();

  constructor(
    private readonly transport: Pick<
      TransportPort,
      "accountId" | "getRoomMembers"
    >,
    private readonly siblings: () => ManagedAiAccount[],
    private readonly now: () => number = () => Date.now(),
    private readonly prewarmTimeoutMs: number = PREWARM_TIMEOUT_MS,
  ) {}

  async describeConversation(
    conversationKey: ConversationKey,
    messages: readonly ChatMessage[],
    aiTurnsLeft: number,
  ): Promise<ConversationPeople> {
    const { type, ref } = parseConversationKey(conversationKey);
    return this.describe(type, ref, messages, aiTurnsLeft);
  }

  async describe(
    type: ConversationType,
    ref: string,
    messages: readonly ChatMessage[],
    aiTurnsLeft: number,
  ): Promise<ConversationPeople> {
    const dmName = type === "dm" ? this.displayNameFor(ref) : "";
    const members =
      type === "room"
        ? await this.roomMembers(ref, this.prewarmTimeoutMs)
        : new Map<string, RoomMemberInfo>([[ref, { displayName: dmName }]]);
    const selfId = this.transport.accountId ?? "";
    const peers = this.siblings().filter(
      (s) => s.accountId !== selfId && s.displayName,
    );
    const names: Record<string, string> = {};
    const memberNames = new Map<string, string>();
    for (const [id, info] of members) {
      if (info.displayName) memberNames.set(id, info.displayName);
    }
    for (const id of new Set(
      messages.flatMap((m) => [m.senderId, m.replyTo?.senderId ?? ""]),
    )) {
      const name =
        memberNames.get(id) ||
        peers.find((p) => p.accountId === id)?.displayName;
      if (name) names[id] = name;
    }
    const aiIds: string[] = [];
    const seen = new Set<string>();
    const addAi = (id: string, fallbackName: string) => {
      if (!id || id === selfId || seen.has(id)) return;
      seen.add(id);
      aiIds.push(id);
      const name = memberNames.get(id) || fallbackName;
      if (name) names[id] = name;
    };
    if (type === "dm" && ref !== selfId && this.isKnownAgentAccount(ref)) {
      addAi(ref, dmName);
    }
    for (const [id, info] of members) {
      if (id !== selfId && info.type === "agent") addAi(id, info.displayName);
    }
    for (const peer of peers) {
      const present =
        members.has(peer.accountId) ||
        messages.some((m) => m.senderId === peer.accountId);
      if (present) addAi(peer.accountId, peer.displayName);
    }
    return { names, aiPeerIds: aiIds, aiTurnsLeft };
  }

  /** How many known AIs a message names before this account. */
  peersNamedBefore(
    text: string,
    selfDisplayName: string,
    roomId?: string,
  ): number {
    const selfId = this.transport.accountId ?? "";
    const own = firstMentionIndex(text, [
      selfDisplayName,
      cleanDisplayName(selfDisplayName),
      selfId,
    ]);
    if (own < 0) return 0;
    const candidates = new Map<string, string>();
    for (const sibling of this.siblings()) {
      if (!sibling.accountId || sibling.accountId === selfId) continue;
      candidates.set(sibling.accountId, sibling.displayName);
    }
    if (roomId) {
      for (const [id, info] of this.rooms.get(roomId)?.members ?? []) {
        if (id === selfId || info.type !== "agent" || candidates.has(id)) {
          continue;
        }
        candidates.set(id, info.displayName);
      }
    }
    let before = 0;
    for (const [accountId, displayName] of candidates) {
      const idx = firstMentionIndex(text, [
        displayName,
        cleanDisplayName(displayName),
        accountId,
      ]);
      if (idx >= 0 && idx < own) before += 1;
    }
    return before;
  }

  private displayNameFor(accountId: string): string {
    const sibling = this.siblings().find(
      (s) => s.accountId === accountId && s.displayName,
    );
    if (sibling) return sibling.displayName;
    for (const cached of this.rooms.values()) {
      const name = cached.members.get(accountId)?.displayName;
      if (name) return name;
    }
    return "";
  }

  isKnownAgentAccount(accountId: string): boolean {
    if (!accountId) return false;
    if (this.knownAgentIds.has(accountId)) return true;
    return this.siblings().some((s) => s.accountId === accountId);
  }

  isKnownAgent(roomId: string, accountId: string): boolean {
    if (this.isKnownAgentAccount(accountId)) return true;
    return this.rooms.get(roomId)?.members.get(accountId)?.type === "agent";
  }

  isRoomMembersLoaded(roomId: string): boolean {
    return this.rooms.get(roomId)?.loaded === true;
  }

  /**
   * Only a listed, non-agent member of a loaded room counts as confirmed human.
   * Missing members stay in the unknown state and never reset guard state.
   */
  isConfirmedHuman(roomId: string, accountId: string): boolean {
    const entry = this.rooms.get(roomId);
    if (!entry?.loaded || this.isKnownAgentAccount(accountId)) return false;
    const member = entry.members.get(accountId);
    return member !== undefined && member.type !== "agent";
  }

  /** Returns undefined until room members are known; false means no human besides self. */
  roomHasHumanPeer(roomId: string, selfAccountId: string): boolean | undefined {
    const cached = this.rooms.get(roomId);
    if (!cached?.loaded) return undefined;
    for (const id of cached.members.keys()) {
      if (id === selfAccountId) continue;
      if (!this.isKnownAgent(roomId, id)) return true;
    }
    return false;
  }

  /** Bounded best-effort warm-up so cold inbound checks can see cross-machine AI types. */
  async ensureRoomMembers(roomId: string, senderId?: string): Promise<void> {
    const before = this.rooms.get(roomId);
    const missingFromFreshCache = Boolean(
      senderId &&
        before?.loaded &&
        before.expiresAt > this.now() &&
        !before.members.has(senderId),
    );
    await this.roomMembers(roomId, this.prewarmTimeoutMs);
    if (!senderId || !missingFromFreshCache) return;
    const entry = this.rooms.get(roomId);
    if (!entry?.loaded || entry.members.has(senderId)) return;
    const lastRefresh = this.lastUnknownRefreshAt.get(roomId) ?? 0;
    if (this.now() - lastRefresh < MEMBERS_RETRY_MS) return;
    this.lastUnknownRefreshAt.set(roomId, this.now());
    await this.roomMembers(roomId, this.prewarmTimeoutMs, true);
  }

  /** True when a proactive turn would only reach peers that are known AIs. */
  async isAiOnlyProactiveTarget(params: {
    type: ConversationType;
    ref: string;
    selfAccountId: string;
    ownAccountIds: ReadonlySet<string>;
  }): Promise<boolean> {
    if (params.type === "dm") {
      return (
        params.ownAccountIds.has(params.ref) ||
        this.isKnownAgentAccount(params.ref)
      );
    }
    if (params.type !== "room") return false;
    await this.ensureRoomMembers(params.ref);
    return this.roomHasHumanPeer(params.ref, params.selfAccountId) === false;
  }

  private loadRoomMembers(
    roomId: string,
  ): Promise<Map<string, RoomMemberInfo>> {
    const active = this.inFlight.get(roomId);
    if (active) return active;
    const previous = this.rooms.get(roomId);
    const request = this.fetchRoomMembers(roomId, previous).finally(() => {
      if (this.inFlight.get(roomId) === request) {
        this.inFlight.delete(roomId);
      }
    });
    this.inFlight.set(roomId, request);
    return request;
  }

  private async fetchRoomMembers(
    roomId: string,
    previous?: CachedMembers,
  ): Promise<Map<string, RoomMemberInfo>> {
    const members = new Map<string, RoomMemberInfo>();
    try {
      for (let page = 1; page <= MAX_MEMBER_PAGES; page += 1) {
        const items = await this.transport.getRoomMembers(
          roomId,
          page,
          MEMBERS_PAGE_SIZE,
        );
        for (const item of items) {
          const type = normalizeMemberType(item.type);
          members.set(item.accountId, {
            displayName: item.displayName,
            ...(type ? { type } : {}),
          });
        }
        if (items.length < MEMBERS_PAGE_SIZE) break;
      }
      const saved = new Map(members);
      for (const [id, info] of saved) {
        if (info.type === "agent") this.knownAgentIds.add(id);
        else if (info.type === "human") this.knownAgentIds.delete(id);
      }
      this.rooms.set(roomId, {
        members: saved,
        expiresAt: this.now() + MEMBERS_TTL_MS,
        loaded: true,
      });
      return saved;
    } catch {
      // Real failures back off briefly while preserving any confirmed previous list.
      if (previous?.loaded) {
        this.lastUnknownRefreshAt.set(roomId, this.now());
      }
      const saved = new Map(previous?.members ?? []);
      this.rooms.set(roomId, {
        members: saved,
        expiresAt: this.now() + MEMBERS_RETRY_MS,
        loaded: previous?.loaded ?? false,
      });
      return saved;
    }
  }

  private async roomMembers(
    roomId: string,
    timeoutMs?: number,
    forceRefresh = false,
  ): Promise<Map<string, RoomMemberInfo>> {
    const cached = this.rooms.get(roomId);
    if (!forceRefresh && cached && cached.expiresAt > this.now()) {
      return cached.members;
    }
    const request = this.loadRoomMembers(roomId);
    if (timeoutMs === undefined) return request;
    try {
      return await withTimeout(request, timeoutMs);
    } catch {
      // Timeout only ends this waiter; the shared background load still fills the cache.
      if (cached?.loaded) {
        this.lastUnknownRefreshAt.set(roomId, this.now());
      }
      return cached?.members ?? new Map<string, RoomMemberInfo>();
    }
  }
}
