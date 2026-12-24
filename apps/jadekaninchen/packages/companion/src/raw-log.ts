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
      const line = JSON.parse(trimmed) as RawMessageLine;
      if (line.messageId) {
        if (seenIds.has(line.messageId)) continue;
        seenIds.add(line.messageId);
      }
      lines.push(line);
    } catch {
      // skip malformed line
    }
  }
  return lines;
}
