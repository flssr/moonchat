/** MondChat Biz `SendRequest.text` hard max length in UTF-16 code units (Java String.length()). */
export const HARD_UTF16_LIMIT = 500;
/** Natural chat soft-split target in UTF-16 code units. */
export const DEFAULT_SOFT_LIMIT = 120;

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Hard-clamps text into chunks of at most `hardLimit` UTF-16 code units,
 * never splitting a UTF-16 surrogate pair (e.g. emoji = 2 code units).
 */
export function hardSplitUtf16(
  text: string,
  hardLimit = HARD_UTF16_LIMIT,
): string[] {
  const source = String(text ?? "");
  if (!source.trim()) return [];
  const limit = Math.max(2, hardLimit);
  const chunks: string[] = [];
  let start = 0;

  while (start < source.length) {
    let end = Math.min(start + limit, source.length);
    if (end < source.length && isLowSurrogate(source.charCodeAt(end))) {
      end -= 1;
    }
    if (end <= start) {
      // Defensive fallback if limit=1 hit a surrogate pair
      end = Math.min(start + 2, source.length);
    }
    const piece = source.slice(start, end).trim();
    if (piece) chunks.push(piece);
    start = end;
  }

  return chunks;
}

function findSemanticBreak(slice: string, minIndex: number): number {
  // Prefer paragraph break, newline, sentence punctuation, clause punctuation, then whitespace.
  const searchGroups: RegExp[] = [
    /\n\n+/g,
    /\n/g,
    /[。！？!?.…]+/g,
    /[；;，,、：:]+/g,
    /\s+/g,
  ];

  for (const regex of searchGroups) {
    let best = -1;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(slice)) !== null) {
      const endPos = match.index + match[0].length;
      if (endPos >= minIndex) {
        best = endPos;
      }
    }
    if (best >= minIndex) {
      return best;
    }
  }
  return -1;
}

export interface SplitOptions {
  hardLimit?: number;
  softLimit?: number;
}

/**
 * Splits outbound chat text using semantic soft-splitting (~120 chars)
 * while strictly guaranteeing every emitted chunk is <= 500 UTF-16 code units
 * and surrogate-pair intact.
 */
export function splitOutboundText(
  text: string,
  options: SplitOptions = {},
): string[] {
  const hardLimit = options.hardLimit ?? HARD_UTF16_LIMIT;
  const softLimit = Math.min(
    hardLimit,
    Math.max(20, options.softLimit ?? DEFAULT_SOFT_LIMIT),
  );
  const normalized = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!normalized) return [];

  if (normalized.length <= softLimit) {
    return hardSplitUtf16(normalized, hardLimit);
  }

  const rawSegments: string[] = [];
  // First split by blank lines (explicit paragraphs).
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const para of paragraphs) {
    let remaining = para;
    while (remaining.length > softLimit) {
      // Look slightly beyond softLimit (up to min(hardLimit, softLimit * 1.4)) for a clean break,
      // or break within softLimit if one exists.
      let windowEnd = Math.min(remaining.length, softLimit);
      if (
        windowEnd < remaining.length &&
        isLowSurrogate(remaining.charCodeAt(windowEnd))
      ) {
        windowEnd -= 1;
      }

      const slice = remaining.slice(0, windowEnd);
      const minBreak = Math.floor(softLimit * 0.45);
      let cut = findSemanticBreak(slice, minBreak);

      if (cut < 0 && remaining.length > softLimit) {
        // Check a short lookahead for sentence end before hard-cutting.
        const lookaheadEnd = Math.min(
          remaining.length,
          hardLimit,
          Math.floor(softLimit * 1.35),
        );
        const lookaheadSlice = remaining.slice(0, lookaheadEnd);
        const sentenceCut = findSemanticBreak(lookaheadSlice, softLimit);
        if (sentenceCut > 0 && sentenceCut <= hardLimit) {
          cut = sentenceCut;
        }
      }

      if (cut <= 0) {
        cut = windowEnd;
      }
      if (cut < remaining.length && isLowSurrogate(remaining.charCodeAt(cut))) {
        cut -= 1;
      }
      if (cut <= 0) {
        cut = Math.min(remaining.length, hardLimit);
      }

      const head = remaining.slice(0, cut).trim();
      if (head) rawSegments.push(head);
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) {
      rawSegments.push(remaining);
    }
  }

  // Final hard-limit safety pass guaranteeing <= 500 UTF-16 code units everywhere.
  const finalChunks: string[] = [];
  for (const seg of rawSegments) {
    if (seg.length <= hardLimit) {
      finalChunks.push(seg);
    } else {
      finalChunks.push(...hardSplitUtf16(seg, hardLimit));
    }
  }
  return finalChunks;
}
