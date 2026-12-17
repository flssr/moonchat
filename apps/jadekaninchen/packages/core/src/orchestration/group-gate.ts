import type { ChatMessage, GroupPolicyConfig } from "../types.js";

export interface GroupGateDecision {
  allow: boolean;
  reason:
    | "allowed_mention"
    | "allowed_reply_to_self"
    | "allowed_open_policy"
    | "blocked_not_in_whitelist"
    | "blocked_ignored_sender"
    | "blocked_not_mentioned_or_reply"
    | "blocked_circuit_breaker_cooldown";
}

interface RoomCircuitState {
  consecutiveAutoReplies: number;
  cooldownUntil: number;
}

export interface GroupGateOptions {
  policy: GroupPolicyConfig;
  selfAccountId: string;
  selfDisplayName?: string;
  ownAccountIds?: Set<string>;
  now?: () => number;
}

/**
 * Group chat gate & anti-bot-loop circuit breaker:
 * - Enforces optional room whitelist and `ignoreSenderIds` (+ own managed account IDs)
 * - By default (`requireMentionOrReply: true`), responds ONLY when @mentioned or replying to self
 * - Circuit breaker: after `maxConsecutiveAutoReplies` (default 3) consecutive bot replies in a
 *   room with no non-triggered human chat intervening, enters silent cooldown (`cooldownMs`).
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasBoundedMention(text: string, target: string): boolean {
  const clean = target.trim();
  if (!clean) return false;
  const re = new RegExp(
    `(?:^|[\\s,，。！？!?(\\[【])@${escapeRegExp(clean)}(?=$|[\\s,，。！？!?:：;；)\\]】])`,
    "i",
  );
  return re.test(text);
}

export class GroupGate {
  private readonly policy: GroupPolicyConfig;
  private selfAccountId: string;
  private selfDisplayName: string;
  private readonly ownAccountIds: Set<string>;
  private readonly now: () => number;
  private readonly circuits = new Map<string, RoomCircuitState>();

  constructor(options: GroupGateOptions) {
    this.policy = options.policy;
    this.selfAccountId = options.selfAccountId;
    this.selfDisplayName = options.selfDisplayName ?? "";
    this.ownAccountIds = options.ownAccountIds ?? new Set();
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * N1: Updates identity in place WITHOUT clearing per-room circuit breaker state!
   */
  updateIdentity(selfAccountId: string, selfDisplayName: string): void {
    this.selfAccountId = selfAccountId;
    this.selfDisplayName = selfDisplayName;
  }

  updateSelfDisplayName(name: string): void {
    this.selfDisplayName = name;
  }

  private getCircuit(roomId: string): RoomCircuitState {
    let state = this.circuits.get(roomId);
    if (!state) {
      state = { consecutiveAutoReplies: 0, cooldownUntil: 0 };
      this.circuits.set(roomId, state);
    }
    return state;
  }

  private isMentioned(text: string): boolean {
    const raw = String(text ?? "");
    if (!raw) return false;
    if (this.selfAccountId && hasBoundedMention(raw, this.selfAccountId)) {
      return true;
    }
    const name = this.selfDisplayName.trim();
    if (name && hasBoundedMention(raw, name)) {
      return true;
    }
    return false;
  }

  private isReplyToSelf(message: ChatMessage): boolean {
    return Boolean(
      message.replyTo && message.replyTo.senderId === this.selfAccountId,
    );
  }

  evaluate(message: ChatMessage): GroupGateDecision {
    const roomId = message.conversationRef;

    // 1. Optional room whitelist.
    const allowedRooms = this.policy.allowedRoomIds;
    if (
      allowedRooms &&
      allowedRooms.length > 0 &&
      !allowedRooms.includes(roomId)
    ) {
      return { allow: false, reason: "blocked_not_in_whitelist" };
    }

    // 2. Ignore own managed accounts and explicitly ignored sender IDs.
    const ignored = new Set(this.policy.ignoreSenderIds ?? []);
    if (
      message.senderId === this.selfAccountId ||
      this.ownAccountIds.has(message.senderId) ||
      ignored.has(message.senderId)
    ) {
      return { allow: false, reason: "blocked_ignored_sender" };
    }

    const circuit = this.getCircuit(roomId);
    const currentMs = this.now();

    // Expire cooldown if window elapsed.
    if (circuit.cooldownUntil > 0 && currentMs >= circuit.cooldownUntil) {
      circuit.cooldownUntil = 0;
      circuit.consecutiveAutoReplies = 0;
    }

    const mentioned = this.isMentioned(message.text);
    const repliedToSelf = this.isReplyToSelf(message);
    const triggered = mentioned || repliedToSelf;

    // Non-trigger normal human message in the group resets consecutive auto-reply streak.
    if (!triggered) {
      if (this.policy.requireMentionOrReply) {
        if (circuit.cooldownUntil === 0) {
          circuit.consecutiveAutoReplies = 0;
        }
        return { allow: false, reason: "blocked_not_mentioned_or_reply" };
      }
    }

    // 3. Circuit breaker check.
    if (circuit.cooldownUntil > currentMs) {
      return { allow: false, reason: "blocked_circuit_breaker_cooldown" };
    }

    if (mentioned) return { allow: true, reason: "allowed_mention" };
    if (repliedToSelf) return { allow: true, reason: "allowed_reply_to_self" };
    return { allow: true, reason: "allowed_open_policy" };
  }

  /**
   * Call whenever the bot actually sends a reply in a group room.
   * Trips silent cooldown once `consecutiveAutoReplies >= maxConsecutiveAutoReplies` (default 3).
   */
  recordBotReply(roomId: string): {
    tripped: boolean;
    consecutiveAutoReplies: number;
  } {
    const maxReplies = this.policy.maxConsecutiveAutoReplies ?? 3;
    const cooldownMs = this.policy.cooldownMs ?? 5 * 60 * 1000;
    const circuit = this.getCircuit(roomId);
    circuit.consecutiveAutoReplies += 1;
    if (circuit.consecutiveAutoReplies >= maxReplies) {
      circuit.cooldownUntil = this.now() + cooldownMs;
      return {
        tripped: true,
        consecutiveAutoReplies: circuit.consecutiveAutoReplies,
      };
    }
    return {
      tripped: false,
      consecutiveAutoReplies: circuit.consecutiveAutoReplies,
    };
  }

  /**
   * Manually reset a room's circuit breaker (e.g. when a confirmed human intervenes).
   */
  recordHumanIntervention(roomId: string): void {
    const circuit = this.getCircuit(roomId);
    circuit.consecutiveAutoReplies = 0;
    circuit.cooldownUntil = 0;
  }

  getRoomState(roomId: string): {
    consecutiveAutoReplies: number;
    cooldownUntil: number;
  } {
    const s = this.getCircuit(roomId);
    return { ...s };
  }
}
