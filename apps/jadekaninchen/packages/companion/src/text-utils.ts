/**
 * Pure text tokenization, similarity, and conflict detection utilities
 * for Chinese bigram + Latin FTS5 indexing and MEMORY.md deduplication.
 */

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;

/**
 * Tokenizes Chinese text into overlapping bigrams (plus unigrams for 1-char CJK runs)
 * and Latin/digit text into lowercase word tokens.
 */
export function tokenize(input: string): string[] {
  const text = String(input ?? "").toLowerCase();
  const tokens: string[] = [];

  // Latin / numeric words
  const words = text.match(/[a-z0-9_]+/g);
  if (words) {
    for (const w of words) {
      if (w.length >= 2 || /^\d+$/.test(w)) {
        tokens.push(w);
      }
    }
  }

  // Contiguous CJK runs -> bigrams (and single char if run length == 1)
  let cjkRun = "";
  const flushRun = () => {
    if (!cjkRun) return;
    if (cjkRun.length === 1) {
      tokens.push(cjkRun);
    } else {
      for (let i = 0; i < cjkRun.length - 1; i += 1) {
        tokens.push(cjkRun.slice(i, i + 2));
      }
    }
    cjkRun = "";
  };

  for (const ch of text) {
    if (CJK_RE.test(ch)) {
      cjkRun += ch;
    } else {
      flushRun();
    }
  }
  flushRun();

  return tokens;
}

export function similarity(a: string, b: string): number {
  const setA = new Set(tokenize(a));
  const setB = new Set(tokenize(b));
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

const NEGATION_RE =
  /(不|没|无|别|非|否|讨厌|不再|not\b|never\b|no\b|don't|doesn't|hate)/i;

/**
 * Detects whether two similar facts likely contradict each other (e.g. negation flip or numeric change).
 */
export function isConflictingFact(oldText: string, newText: string): boolean {
  const oldNeg = NEGATION_RE.test(oldText);
  const newNeg = NEGATION_RE.test(newText);
  if (oldNeg !== newNeg) return true;

  const oldNums = (oldText.match(/\d+(?:\.\d+)?/g) ?? []).join(",");
  const newNums = (newText.match(/\d+(?:\.\d+)?/g) ?? []).join(",");
  if (oldNums && newNums && oldNums !== newNums) return true;

  return false;
}

export function slugifyTopic(topic: string): string {
  const cleaned = String(topic ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "general";
}
