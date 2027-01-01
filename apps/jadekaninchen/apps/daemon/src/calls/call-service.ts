import { randomUUID } from "node:crypto";
import {
  type CompanionService,
  isInQuietHours,
  localOffsetHours,
} from "@jadekaninchen/companion";
import {
  type AccountManager,
  type CallAwareness,
  type CallPort,
  type CallRequestResult,
  type ChatMessage,
  type ConfigStore,
  type ConversationKey,
  getAccountPaths,
  type LogEntry,
  readJsonSafe,
  sleep,
  writeJsonAtomic,
} from "@jadekaninchen/core";
import {
  asksForCall,
  type CallConfig,
  type CallState,
  DEFAULT_CALL_CONFIG,
  localDate,
  type Refusal,
  whyNotRing,
  withRing,
} from "./call-policy.js";
import type { CallProgram, CallSetup, RingResult } from "./call-program.js";

const MAX_REASON_CHARS = 80;
const OWNER_RETRY_MS = 60_000;
const FOLLOW_UP_TRIES = 20;

const REFUSALS: Record<Refusal, string> = {
  off: "Calling them is turned off. Do not try again.",
  "none-today":
    "They want no more calls today. Respect that; do not try again.",
  "quiet-hours": "It is their quiet time. Write instead, or leave it.",
  "refused-today": "They did not take your last calls today. No more today.",
  "too-soon": "You called not long ago. Leave it for a few hours.",
  "enough-today": "You have called often enough today.",
};

const NOT_RUNG: Partial<Record<RingResult, string>> = {
  locked: "They are away from the computer, so it did not ring.",
  "full-screen": "They are doing something in full screen, so it did not ring.",
  "do-not-disturb": "Their computer is set to do not disturb.",
  "in-call": "They are in a call already.",
};

export interface CallServiceOptions {
  store: ConfigStore;
  companion: CompanionService;
  program: CallProgram;
  accounts: () => AccountManager;
  onLog: (entry: Omit<LogEntry, "ts">) => void;
  now?: () => number;
}

/** Calls between the agents and their owner: what agents know about them, and ringing the owner. */
export class CallService implements CallPort {
  /** Between tries to tell the agent about a refusal while it is busy. */
  followUpEveryMs = 3_000;
  private readonly now: () => number;
  private readonly setups = new Map<
    string,
    { stamp: string; setup: CallSetup | null; loading: boolean }
  >();
  private readonly ownerAskedAt = new Map<string, number>();
  /** One ring at a time, whichever agent it is. */
  private ringing = false;

  constructor(private readonly options: CallServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  // ---- State ----

  private file(accountId: string): string {
    return getAccountPaths(this.options.store.homeDir, accountId).callStateFile;
  }

  private load(accountId: string): CallState {
    const saved = readJsonSafe<Partial<CallState> | null>(
      this.file(accountId),
      null,
    );
    return {
      config: { ...DEFAULT_CALL_CONFIG, ...saved?.config },
      owner: saved?.owner ?? null,
      rings: Array.isArray(saved?.rings) ? saved.rings : [],
      noneOn: saved?.noneOn ?? null,
    };
  }

  private change(
    accountId: string,
    change: (state: CallState) => CallState,
  ): CallState {
    const state = change(this.load(accountId));
    writeJsonAtomic(this.file(accountId), state);
    return state;
  }

  private quietHours(accountId: string, config: CallConfig): string {
    return (
      config.quietHours ??
      this.options.companion.proactive.getAccountConfig(accountId).quietHours
    );
  }

  private isQuiet(accountId: string, config: CallConfig): boolean {
    const now = this.now();
    return isInQuietHours(
      this.quietHours(accountId, config),
      now,
      localOffsetHours(now),
    );
  }

  describe(accountId: string) {
    const { config, owner } = this.load(accountId);
    this.lookUpOwner(accountId, owner);
    return {
      available: this.options.program.exists,
      config: { ...config, quietHours: this.quietHours(accountId, config) },
      owner,
    };
  }

  configure(accountId: string, patch: Partial<CallConfig>) {
    this.change(accountId, (state) => ({
      ...state,
      config: { ...state.config, ...patch },
    }));
    return this.describe(accountId);
  }

  // ---- What the agent knows ----

  private platformId(accountId: string): string | null {
    return (
      this.options.accounts().getAccountStatus(accountId)?.platformAccountId ??
      null
    );
  }

  /**
   * MondChat makes an agent and its owner friends in the moment the agent is created, so the
   * owner is the oldest friend. The first answer is kept, whatever happens to the friendship later.
   */
  private lookUpOwner(accountId: string, known: string | null): void {
    const asked = this.ownerAskedAt.get(accountId) ?? 0;
    if (known || this.now() - asked < OWNER_RETRY_MS) return;
    this.ownerAskedAt.set(accountId, this.now());
    void this.options
      .accounts()
      .listFriends(accountId)
      .then((friends) => {
        const oldest = friends
          .filter(
            (f) =>
              f.status === "accepted" &&
              Number.isFinite(Date.parse(f.requestedAt)),
          )
          .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))
          .at(0);
        if (!oldest || !/^[1-9]\d{0,18}$/.test(oldest.peerAccountId)) return;
        this.change(accountId, (state) => ({
          ...state,
          owner: state.owner ?? oldest.peerAccountId,
        }));
      })
      .catch(() => {}); // asked again later
  }

  private setup(accountId: string): CallSetup | null {
    const agent = this.platformId(accountId);
    if (!agent) return null;
    const { program } = this.options;
    const stamp = program.stamp();
    const known = this.setups.get(accountId);
    if (known && (known.stamp === stamp || known.loading)) return known.setup;
    const entry = { stamp, setup: known?.setup ?? null, loading: true };
    this.setups.set(accountId, entry);
    void program
      .query(agent)
      .then((setup) => {
        entry.setup = setup;
      })
      .catch((error: Error) => {
        this.log(accountId, "warn", `Call settings not read: ${error.message}`);
      })
      .finally(() => {
        entry.loading = false;
      });
    return entry.setup;
  }

  /** Learns early what the first message of the day needs. */
  prepare(accountId: string): void {
    if (!this.options.program.exists) return;
    this.lookUpOwner(accountId, this.load(accountId).owner);
    this.setup(accountId);
  }

  private isOwnersChat(state: CallState, convKey: ConversationKey): boolean {
    return state.owner !== null && convKey === `dm:${state.owner}`;
  }

  awareness(accountId: string, convKey: ConversationKey): CallAwareness | null {
    if (!this.options.program.exists) return null;
    const state = this.load(accountId);
    this.lookUpOwner(accountId, state.owner);
    if (!this.isOwnersChat(state, convKey)) return null;
    const ready = this.setup(accountId)?.ready ?? null;
    return {
      ready,
      mayRing: ready === true && state.config.enabled,
      last: this.lastCall(accountId, convKey),
    };
  }

  private lastCall(accountId: string, convKey: ConversationKey): string | null {
    const last = this.options.companion.memory
      .readRawLines(accountId, convKey)
      .filter((line) => /^\[(?:视频|语音)通话 /.test(line.text))
      .at(-1);
    if (!last) return null;
    const length = /(\d+分)?\d+秒(?=\])/.exec(last.text)?.[0];
    const at = new Date(last.ts);
    const time = at.toTimeString().slice(0, 5);
    return `${localDate(at.getTime())} ${time}${length ? `, ${length}` : ""}`;
  }

  // ---- Ringing ----

  tool(
    accountId: string,
    convKey: ConversationKey,
    messages: readonly ChatMessage[],
  ): ((reason: string) => Promise<CallRequestResult>) | undefined {
    if (!this.awareness(accountId, convKey)?.mayRing) return undefined;
    const { owner } = this.load(accountId);
    // Only the owner's own words count, not what they quote.
    const asked = messages.some(
      (m) => m.senderId === owner && asksForCall(m.text),
    );
    let used = false;
    return async (reason) => {
      if (used) return { ringing: false, message: "Only one call per turn." };
      used = true;
      return this.ring(accountId, convKey, reason, asked);
    };
  }

  /** Whether the agent may think about calling without being asked. */
  mayRingNow(accountId: string, convKey: ConversationKey): boolean {
    const state = this.load(accountId);
    return (
      !this.ringing &&
      Boolean(this.awareness(accountId, convKey)?.mayRing) &&
      !whyNotRing(state, {
        ms: this.now(),
        quiet: this.isQuiet(accountId, state.config),
        asked: false,
      })
    );
  }

  private async ring(
    accountId: string,
    convKey: ConversationKey,
    reason: string,
    asked: boolean,
  ): Promise<CallRequestResult> {
    const state = this.load(accountId);
    const at = this.now();
    const refusal = whyNotRing(state, {
      ms: at,
      quiet: this.isQuiet(accountId, state.config),
      asked,
    });
    if (refusal) return { ringing: false, message: REFUSALS[refusal] };
    const shown = shorten(reason);
    const ring = this.startRing(accountId, state, shown, false);
    if (!ring) {
      return { ringing: false, message: "Not possible at the moment." };
    }
    if (!(await ring.ringing)) {
      const result = await ring.result;
      return {
        ringing: false,
        message: `${NOT_RUNG[result] ?? "The call program did not start."} You may write instead.`,
      };
    }
    void ring.result
      .then((result) =>
        this.finishRing(
          accountId,
          convKey,
          { at, asked, reason: shown },
          result,
        ),
      )
      .catch((error: Error) => {
        this.log(accountId, "warn", `After the call: ${error.message}`);
      });
    return {
      ringing: true,
      message:
        "It is ringing now, for up to 30 seconds. Finish this turn without writing about it; you will be told if they do not answer.",
    };
  }

  private startRing(
    accountId: string,
    { owner }: CallState,
    reason: string,
    test: boolean,
  ) {
    const agent = this.platformId(accountId);
    if (this.ringing || !agent || !owner) return null;
    this.ringing = true;
    const status = this.options.accounts().getAccountStatus(accountId);
    const ring = this.options.program.ring(agent, owner, {
      name: status?.displayName || status?.label || "AI",
      portrait: this.setup(accountId)?.portrait ?? "",
      reason,
      test,
    });
    void ring.result.finally(() => {
      this.ringing = false;
    });
    return ring;
  }

  /** The ring from the settings page: counts for nothing and connects to nothing. */
  async test(
    accountId: string,
  ): Promise<RingResult | "ringing" | "not-possible"> {
    const state = this.load(accountId);
    const ring = this.startRing(accountId, state, "这是一次试拨", true);
    if (!ring) return "not-possible";
    return (await ring.ringing) ? "ringing" : ring.result;
  }

  private async finishRing(
    accountId: string,
    convKey: ConversationKey,
    { at, asked, reason }: { at: number; asked: boolean; reason: string },
    result: RingResult,
  ): Promise<void> {
    // A window that ended without an answer was not answered.
    const outcome =
      result === "answered" || result === "missed"
        ? result
        : result === "failed"
          ? "missed"
          : "declined";
    this.change(accountId, (state) => ({
      ...withRing(state, { at, outcome, asked }),
      noneOn: result === "none-today" ? localDate(at) : state.noneOn,
    }));
    const time = `${localDate(at)} ${new Date(at).toTimeString().slice(0, 5)}`;
    const what =
      outcome === "answered"
        ? "对方接了"
        : outcome === "missed"
          ? "对方没有接"
          : result === "none-today"
            ? "对方不想接，也希望今天别再打"
            : "对方不想接";
    const messageId = `ring_${randomUUID()}`;
    await this.options.companion.recordOutbound(accountId, convKey, {
      messageId,
      conversationId: convKey,
      convSeq: "",
      senderId: this.platformId(accountId) ?? "",
      clientMessageId: null,
      text: `[来电 ${time}] 我给对方打了视频电话（${reason}），${what}`,
      sentAt: new Date(at).toISOString(),
      conversationType: "dm",
      conversationRef: convKey.slice(3),
      replyTo: null,
    });
    this.log(accountId, "info", `Call to the owner: ${result}`);
    if (outcome !== "answered") {
      await this.tellAgent(accountId, convKey, messageId, result);
    }
  }

  /** One turn to take it in. Skipped when the chat has moved on, which shows the agent the same line. */
  private async tellAgent(
    accountId: string,
    convKey: ConversationKey,
    messageId: string,
    result: RingResult,
  ): Promise<void> {
    const what =
      result === "missed" || result === "failed"
        ? "对方没有接 (no answer)"
        : result === "none-today"
          ? "对方不想接，今天也别再打了 (declined, no more calls today)"
          : "对方不想接 (declined)";
    const promptHint = `Your call: ${what}. That is completely normal, and they owe you no explanation. You may send one short, light message if it fits, or stay silent. No guilt, no complaints, no asking why, and do not call again.`;
    for (let i = 0; i < FOLLOW_UP_TRIES; i += 1) {
      const newest = this.options.companion.memory
        .readRawLines(accountId, convKey)
        .at(-1);
      if (newest?.messageId !== messageId) return;
      const turn = await this.options
        .accounts()
        .triggerProactiveTurn(accountId, {
          convKey,
          priority: "P1",
          promptHint,
          maxSends: 1,
        });
      if (!turn.skippedBusy) return;
      await sleep(this.followUpEveryMs, true);
    }
  }

  private log(
    accountId: string,
    level: LogEntry["level"],
    message: string,
  ): void {
    this.options.onLog({ level, accountId, scope: "calls", message });
  }
}

function shorten(reason: string): string {
  const clean = reason.replace(/[\s\p{C}]+/gu, " ").trim();
  const letters = [...clean];
  return letters.length > MAX_REASON_CHARS
    ? `${letters.slice(0, MAX_REASON_CHARS - 1).join("")}…`
    : clean;
}
