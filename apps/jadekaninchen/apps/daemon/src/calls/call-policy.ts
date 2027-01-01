/** When an agent may ring its owner. All limits live here, so no prompt can get around them. */

export interface CallConfig {
  /** The user allows this agent to ring. */
  enabled: boolean;
  /** "HH:MM-HH:MM" without calls; null follows the account's quiet hours. */
  quietHours: string | null;
  maxPerDay: number;
}

export const DEFAULT_CALL_CONFIG: CallConfig = {
  enabled: false,
  quietHours: null,
  maxPerDay: 2,
};

export type RingOutcome = "answered" | "declined" | "missed";

export interface RingRecord {
  at: number;
  outcome: RingOutcome;
  /** The user had asked for it, so it doesn't count against the limits. */
  asked: boolean;
}

export interface CallState {
  config: CallConfig;
  /** MondChat id of the agent's owner, once known. */
  owner: string | null;
  rings: RingRecord[];
  /** Local date on which the user wants no more calls. */
  noneOn: string | null;
}

export type Refusal =
  | "off"
  | "none-today"
  | "quiet-hours"
  | "refused-today"
  | "too-soon"
  | "enough-today";

const PAUSE_MS = 3 * 3_600_000;
const REFUSALS_A_DAY = 2;
const KEPT_MS = 7 * 24 * 3_600_000;
export const MAX_CALLS_A_DAY = 5;

export function localDate(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function whyNotRing(
  state: CallState,
  now: { ms: number; quiet: boolean; asked: boolean },
): Refusal | null {
  if (!state.config.enabled) return "off";
  const today = localDate(now.ms);
  if (state.noneOn === today) return "none-today";
  if (now.asked) return null;
  if (now.quiet) return "quiet-hours";
  const ringsToday = state.rings.filter((r) => localDate(r.at) === today);
  const newest = ringsToday.slice(-REFUSALS_A_DAY);
  if (
    newest.length === REFUSALS_A_DAY &&
    newest.every((r) => r.outcome !== "answered")
  ) {
    return "refused-today";
  }
  const last = state.rings.at(-1);
  if (last && now.ms - last.at < PAUSE_MS) return "too-soon";
  const counted = ringsToday.filter((r) => !r.asked).length;
  return counted >= state.config.maxPerDay ? "enough-today" : null;
}

export function withRing(state: CallState, ring: RingRecord): CallState {
  const rings = state.rings.filter((r) => ring.at - r.at < KEPT_MS);
  return { ...state, rings: [...rings, ring] };
}

const ASKS = [
  /[给跟和]我.{0,4}[打拨来开].{0,6}(?:电话|视频|语音|通话)/,
  /[打拨]个?.{0,2}(?:电话|视频|语音|通话).{0,3}(?:给我|过来)/,
  /来个?(?:电话|视频通话|视频|语音)(?:吧|呗|呀|嘛|！|!|$)/,
  /\b(?:call|ring|phone|video ?call)\s+me\b/i,
  /電話(?:を)?(?:して|かけて)|通話して/,
  /\bruf(?:st)?\s+(?:du\s+)?mich\b/i,
];
// Refusals, and talk about other calls. Taken too widely it only means the usual limits apply.
const DOES_NOT_ASK =
  /别|不|甭|勿|谁|刚才|昨天|为什么|怎么|什么时候|有没有|[了过]|\b(?:don'?t|do not|never|not|why|who|when|did)\b|しないで|nicht/i;

/** Whether the user's own words ask for a call right now. */
export function asksForCall(text: string): boolean {
  return text
    .split(/[。！？!?\n,，;；]/)
    .some(
      (part) =>
        ASKS.some((pattern) => pattern.test(part)) && !DOES_NOT_ASK.test(part),
    );
}
