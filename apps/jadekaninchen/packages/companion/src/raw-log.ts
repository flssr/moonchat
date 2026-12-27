import fs from "node:fs";

export interface RawMessageLine {
  dir: "in" | "out";
  ts: string;
  messageId: string;
  convSeq: string;
  senderId: string;
  text: string;
  replyTo?: { messageId: string; senderId: string; text: string } | null;
  isBacklog?: boolean;
}

/**
 * Reads a conversation's raw JSONL log, skipping malformed lines. A message can be logged twice
 * (two daemons once shared a home dir), so repeated message ids are returned only once.
 */
export function readRawLog(rawFile: string): RawMessageLine[] {
  if (!fs.existsSync(rawFile)) return [];
  const lines: RawMessageLine[] = [];
  const seenIds = new Set<string>();
  for (const raw of fs.readFileSync(rawFile, "utf8").split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.text !== "string"
      ) {
        continue;
      }
      const messageId =
        typeof parsed.messageId === "string" ? parsed.messageId : "";
      if (messageId) {
        if (seenIds.has(messageId)) continue;
        seenIds.add(messageId);
      }
      lines.push({
        dir: parsed.dir === "out" ? "out" : "in",
        ts: typeof parsed.ts === "string" ? parsed.ts.trim() : "",
        messageId,
        convSeq:
          parsed.convSeq !== undefined && parsed.convSeq !== null
            ? String(parsed.convSeq).trim()
            : "",
        senderId: typeof parsed.senderId === "string" ? parsed.senderId : "",
        text: parsed.text,
        replyTo: (parsed.replyTo as RawMessageLine["replyTo"]) ?? undefined,
        isBacklog:
          typeof parsed.isBacklog === "boolean" ? parsed.isBacklog : undefined,
      });
    } catch {
      // skip malformed line
    }
  }
  return lines;
}

export function formatRawRecallText(line: RawMessageLine): string {
  const meta: string[] = [];
  if (line.ts) meta.push(line.ts);
  if (line.convSeq) meta.push(`seq=${line.convSeq}`);
  meta.push(line.dir === "in" ? "peer" : "me");
  return `[${meta.join(" ")}] ${line.text}`;
}

export function formatRecentRawLine(line: RawMessageLine): string {
  return `[${line.dir === "in" ? line.senderId || "peer" : "me"}] ${line.text}`;
}
