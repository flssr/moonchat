import type { RawMessageLine } from "./raw-log.js";

/**
 * Lines about calls. They are no platform messages and have no sequence number.
 * `[视频通话 2026-12-29 19:09，49秒] …`, or 语音通话, is a call that took place; its note is also an entry of
 * MEMORY.md, where the user can change or delete it. `[来电 …] …` is one the agent made.
 */
const CALL_TEXT_RE = /^\[(?:视频通话|语音通话|来电) [^\]]+\]/;
const NOTED_CALL_RE =
  /^\[(?:视频|语音)通话 \d{4}-\d{2}-\d{2} \d{2}:\d{2}[^\]]*\]/;

export function isCallText(text: string): boolean {
  return CALL_TEXT_RE.test(text);
}

function noteId(text: string): string | null {
  return NOTED_CALL_RE.exec(text)?.[0] ?? null;
}

/** Follows what the user did to the entries: a changed note is changed here too, a deleted one is gone. */
export function withRememberedCalls(
  lines: RawMessageLine[],
  readEntries: () => string[],
): RawMessageLine[] {
  if (!lines.some((line) => noteId(line.text))) return lines;
  const entries = readEntries();
  const unchanged = new Set(entries);
  // Two calls in one minute may look alike: only an entry that belongs to no line as it is was changed.
  const original = new Set(lines.map((line) => line.text));
  const changed = new Map<string, string>();
  for (const entry of entries) {
    const id = noteId(entry);
    if (id && !original.has(entry)) changed.set(id, entry);
  }
  return lines.map((line) => {
    const id = noteId(line.text);
    if (!id || unchanged.has(line.text)) return line;
    return { ...line, text: changed.get(id) ?? id };
  });
}

/** The lines after `throughSeq`. A call counts as part of the numbered message that follows it. */
export function attachCallsToMessages(
  lines: RawMessageLine[],
  throughSeq: number,
): RawMessageLine[] {
  let next = 0;
  const kept: RawMessageLine[] = [];
  for (const line of [...lines].reverse()) {
    const seq = Number(line.convSeq) || 0;
    if (!isCallText(line.text)) next = seq;
    if (next > throughSeq) kept.push(line);
  }
  return kept.reverse();
}
