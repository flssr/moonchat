import type {
  ChatMessage,
  ConversationPeople,
  ConversationType,
  TransportPort,
} from "../types.js";

export interface ManagedAiAccount {
  accountId: string;
  displayName: string;
}

const MEMBERS_TTL_MS = 10 * 60_000;
const MEMBERS_RETRY_MS = 60_000;
const MEMBERS_PAGE_SIZE = 50;
const MAX_MEMBER_PAGES = 4;

interface CachedMembers {
  names: Map<string, string>;
  expiresAt: number;
}

/** Knows which names belong to the ids in a conversation and which of them are sibling AIs. */
export class ConversationPeopleDirectory {
  private readonly rooms = new Map<string, CachedMembers>();

  constructor(
    private readonly transport: Pick<
      TransportPort,
      "accountId" | "getRoomMembers"
    >,
    private readonly siblings: () => ManagedAiAccount[],
    private readonly now: () => number = () => Date.now(),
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
        : new Map<string, string>([[ref, ""]]);
    const peers = this.siblings().filter(
      (s) => s.accountId !== this.transport.accountId && s.displayName,
    );
    const names: Record<string, string> = {};
    for (const id of new Set(
      messages.flatMap((m) => [m.senderId, m.replyTo?.senderId ?? ""]),
    )) {
      const name =
        members.get(id) || peers.find((p) => p.accountId === id)?.displayName;
      if (name) names[id] = name;
    }
    const present = peers.filter(
      (p) =>
        members.has(p.accountId) ||
        messages.some((m) => m.senderId === p.accountId),
    );
    for (const peer of present) names[peer.accountId] = peer.displayName;
    return {
      names,
      aiPeerIds: present.map((p) => p.accountId),
      aiTurnsLeft,
    };
  }

  /** How many sibling AIs a message names before this account. */
  peersNamedBefore(text: string, selfDisplayName: string): number {
    const own = text.indexOf(`@${selfDisplayName}`);
    if (!selfDisplayName || own < 0) return 0;
    return this.siblings().filter((s) => {
      if (s.accountId === this.transport.accountId || !s.displayName) {
        return false;
      }
      const at = text.indexOf(`@${s.displayName}`);
      return at >= 0 && at < own;
    }).length;
  }

  private async roomMembers(roomId: string): Promise<Map<string, string>> {
    const cached = this.rooms.get(roomId);
    if (cached && cached.expiresAt > this.now()) return cached.names;
    const names = new Map<string, string>();
    let ttl = MEMBERS_TTL_MS;
    try {
      for (let page = 1; page <= MAX_MEMBER_PAGES; page += 1) {
        const items = await this.transport.getRoomMembers(
          roomId,
          page,
          MEMBERS_PAGE_SIZE,
        );
        for (const item of items) names.set(item.accountId, item.displayName);
        if (items.length < MEMBERS_PAGE_SIZE) break;
      }
    } catch {
      // Names are a convenience: the turn goes on with ids, and the list is tried again soon.
      ttl = MEMBERS_RETRY_MS;
      for (const [id, name] of cached?.names ?? []) names.set(id, name);
    }
    this.rooms.set(roomId, { names, expiresAt: this.now() + ttl });
    return names;
  }
}
