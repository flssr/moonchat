import type {
  ChatMessage,
  ConversationPeople,
  ConversationType,
  RoomMemberType,
  TransportPort,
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

  constructor(
    private readonly transport: Pick<
      TransportPort,
      "accountId" | "getRoomMembers"
    >,
    private readonly siblings: () => ManagedAiAccount[],
    private readonly now: () => number = () => Date.now(),
    private readonly prewarmTimeoutMs: number = PREWARM_TIMEOUT_MS,
  ) {}

  async describe(
    type: ConversationType,
    ref: string,
    messages: readonly ChatMessage[],
    aiTurnsLeft: number,
  ): Promise<ConversationPeople> {
    const members =
      type === "room"
        ? await this.roomMembers(ref)
        : new Map<string, RoomMemberInfo>([[ref, { displayName: "" }]]);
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

  /** How many sibling AIs a message names before this account. */
  peersNamedBefore(text: string, selfDisplayName: string): number {
    const selfId = this.transport.accountId ?? "";
    const own = firstMentionIndex(text, [
      selfDisplayName,
      cleanDisplayName(selfDisplayName),
      selfId,
    ]);
    if (own < 0) return 0;
    const siblingIds = new Set<string>();
    let before = 0;
    for (const s of this.siblings()) {
      if (
        !s.accountId ||
        s.accountId === selfId ||
        siblingIds.has(s.accountId)
      ) {
        continue;
      }
      siblingIds.add(s.accountId);
      const idx = firstMentionIndex(text, [
        s.displayName,
        cleanDisplayName(s.displayName),
        s.accountId,
      ]);
      if (idx >= 0 && idx < own) before += 1;
    }
    return before;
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
  async ensureRoomMembers(roomId: string): Promise<void> {
    await this.roomMembers(roomId, this.prewarmTimeoutMs);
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

  private async roomMembers(
    roomId: string,
    timeoutMs?: number,
  ): Promise<Map<string, RoomMemberInfo>> {
    const cached = this.rooms.get(roomId);
    if (cached && cached.expiresAt > this.now()) return cached.members;
    const members = new Map<string, RoomMemberInfo>();
    let ttl = MEMBERS_TTL_MS;
    let loaded = false;
    const load = async () => {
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
    };
    try {
      await (timeoutMs !== undefined ? withTimeout(load(), timeoutMs) : load());
      loaded = true;
    } catch {
      // Names are a convenience: the turn goes on with ids, and the list is tried again soon.
      ttl = MEMBERS_RETRY_MS;
      for (const [id, info] of cached?.members ?? []) members.set(id, info);
    }
    for (const [id, info] of members) {
      if (info.type === "agent") this.knownAgentIds.add(id);
      else if (info.type === "human") this.knownAgentIds.delete(id);
    }
    const saved = new Map(members);
    this.rooms.set(roomId, {
      members: saved,
      expiresAt: this.now() + ttl,
      loaded,
    });
    return saved;
  }
}
