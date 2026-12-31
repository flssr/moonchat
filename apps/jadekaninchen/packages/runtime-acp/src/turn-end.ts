import { sleep } from "@jadekaninchen/core";

/** What an agent writes to end its turn without saying anything. */
export const SILENCE_MARKER = "<silence/>";

/** Some agents prompt themselves again after every tool call, so a turn needs a fixed end. */
export const MAX_SENDS_PER_TURN = 3;
export const MAX_TOOL_CALLS_PER_TURN = 20;
export const MAX_SUMMARIZES_PER_TURN = 1;

export function stripSilenceMarker(text: string): string {
  return text.replaceAll(SILENCE_MARKER, "").trim();
}

/** Counts the tool calls of one turn. */
export class TurnLimits {
  /** Resolves with the limit once a call went over it. */
  readonly reached: Promise<string>;
  private markReached: (limit: string) => void = () => {};
  private sendCalls = 0;
  private summarizeCalls = 0;
  private toolCalls = 0;

  constructor() {
    this.reached = new Promise((resolve) => {
      this.markReached = resolve;
    });
  }

  /** Returns why the call is refused, or null when it may run. */
  refuse(tool: string): string | null {
    this.toolCalls += 1;
    if (tool === "mondchat_send") this.sendCalls += 1;
    if (tool === "mondchat_summarize") this.summarizeCalls += 1;
    let limit: string;
    if (this.sendCalls > MAX_SENDS_PER_TURN) {
      limit = `${MAX_SENDS_PER_TURN} mondchat_send calls`;
    } else if (this.summarizeCalls > MAX_SUMMARIZES_PER_TURN) {
      limit = `${MAX_SUMMARIZES_PER_TURN} mondchat_summarize calls`;
    } else if (this.toolCalls > MAX_TOOL_CALLS_PER_TURN) {
      limit = `${MAX_TOOL_CALLS_PER_TURN} tool calls`;
    } else {
      return null;
    }
    this.markReached(limit);
    return `Not done: the limit of ${limit} per turn is reached. This turn is over; do not call any more tools.`;
  }
}

/** Whether a cancelled prompt ends in time, no matter how. */
export function endsWithin(prompt: Promise<void>, ms: number) {
  return Promise.race([
    prompt.then(
      () => true,
      () => true,
    ),
    sleep(ms).then(() => false),
  ]);
}
