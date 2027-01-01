import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  appendJsonl,
  getAccountPaths,
  parseConversationKey,
  resolveInsideDir,
  sanitizeSegment,
  writeFileAtomic,
  type BackgroundLlmPort,
  type ChatMessage,
  type ConversationKey,
  type MemorySnippet,
  type SendMessageResult,
} from "@jadekaninchen/core";
import type { CostGuard } from "./cost-guard.js";
import {
  appendArchive,
  buildExtractionMessages,
  CompactionBackoff,
  computeMemoryStateHash,
  DEFAULT_COMPACT_THRESHOLD_CHARS,
  DEFAULT_COMPACT_THRESHOLD_MESSAGES,
  formatSummaryMarkdown,
  formatTranscript,
  MAX_PROMPT_MEMORY_CHARS,
  MAX_SUMMARY_CHARS,
  mergeFactsIntoFiles,
  parseExtractionResponse,
  parseMemoryMarkdown,
  parseSummaryMarkdown,
  TAIL_RAW_KEEP,
  writeMemoryFile,
  type CompactionResult,
  type CompactionStatus,
  type ExtractionResult,
  type MemoryFactLine,
} from "./memory-compactor.js";
import {
  MemoryIndexError,
  SqliteMemoryIndex,
  type IndexedFactEntry,
} from "./memory-index.js";
import {
  attachCallsToMessages,
  isCallText,
  withRememberedCalls,
} from "./call-memory.js";
import * as rawLog from "./raw-log.js";
import { slugifyTopic, tokenize } from "./text-utils.js";

export interface MemoryServiceOptions {
  homeDir: string;
  costGuard?: CostGuard;
  compactThresholdMessages?: number;
  compactThresholdChars?: number;
  now?: () => number;
  selfDisplayNameProvider?: (accountId: string) => string | undefined;
  onReminderExtracted?: (
    accountId: string,
    convKey: ConversationKey,
    reminder: { text: string; dueAt: string },
  ) => void;
  onMoodExtracted?: (
    accountId: string,
    moodDelta: {
      delta: number;
      reason?: string;
      confidence?: number;
      toneTag?: string | null;
    },
  ) => void;
}

/**
 * Four-tier text-first MemoryService with strict per-(accountId, convKey) privacy isolation
 * and rebuildable SQLite FTS5 derived index:
 *   L0: memory/raw/<convKey>.jsonl (30-day retention, keeps tail 12 raw uncompressed)
 *   L1: memory/conversations/<convKey>/summary.md (<= 600 chars + throughSeq frontmatter)
 *   L2: memory/conversations/<convKey>/MEMORY.md (<= 80 lines, conflict -> archive.md)
 *   L3: memory/conversations/<convKey>/topics/<slug>.md (deep topic notes)
 *   Derived: memory/index.sqlite (FTS5 Chinese bigram + BM25 x importance x 90d decay)
 */
export class MemoryService {
  private readonly homeDir: string;
  private readonly costGuard?: CostGuard;
  private readonly compactThresholdMessages: number;
  private readonly compactThresholdChars: number;
  private readonly now: () => number;
  private readonly selfDisplayNameProvider?: (
    accountId: string,
  ) => string | undefined;
  private readonly onReminderExtracted?: MemoryServiceOptions["onReminderExtracted"];
  private readonly onMoodExtracted?: MemoryServiceOptions["onMoodExtracted"];
  private readonly indexes = new Map<string, SqliteMemoryIndex>();
  private readonly inFlightCompactions = new Map<
    string,
    Promise<CompactionResult>
  >();
  private readonly compactionBackoff = new CompactionBackoff();

  constructor(options: MemoryServiceOptions) {
    this.homeDir = options.homeDir;
    this.costGuard = options.costGuard;
    this.compactThresholdMessages =
      options.compactThresholdMessages ?? DEFAULT_COMPACT_THRESHOLD_MESSAGES;
    this.compactThresholdChars =
      options.compactThresholdChars ?? DEFAULT_COMPACT_THRESHOLD_CHARS;
    this.now = options.now ?? (() => Date.now());
    this.selfDisplayNameProvider = options.selfDisplayNameProvider;
    this.onReminderExtracted = options.onReminderExtracted;
    this.onMoodExtracted = options.onMoodExtracted;
  }

  private getIndex(accountId: string): SqliteMemoryIndex {
    let idx = this.indexes.get(accountId);
    if (!idx) {
      const dbPath = path.join(
        getAccountPaths(this.homeDir, accountId).memoryDir,
        "index.sqlite",
      );
      idx = new SqliteMemoryIndex(dbPath);
      this.indexes.set(accountId, idx);
    }
    return idx;
  }

  getConvPaths(accountId: string, convKey: ConversationKey) {
    const acc = getAccountPaths(this.homeDir, accountId);
    const dir = resolveInsideDir(
      acc.conversationsDir,
      sanitizeSegment(convKey),
    );
    return {
      dir,
      rawFile: acc.rawFileFor(convKey),
      summaryFile: path.join(dir, "summary.md"),
      memoryFile: path.join(dir, "MEMORY.md"),
      archiveFile: path.join(dir, "archive.md"),
      topicsDir: path.join(dir, "topics"),
      selfMemoryFile: acc.selfMemoryFile,
    };
  }

  appendInbound(
    accountId: string,
    convKey: ConversationKey,
    message: ChatMessage,
  ): void {
    const p = this.getConvPaths(accountId, convKey);
    const entry: rawLog.RawMessageLine = {
      dir: "in",
      ts: message.sentAt || new Date(this.now()).toISOString(),
      messageId: message.messageId,
      convSeq: message.convSeq,
      senderId: message.senderId,
      text: message.text,
      replyTo: message.replyTo,
      isBacklog: Boolean(message.isBacklog),
    };
    appendJsonl(p.rawFile, entry);
  }

  appendOutbound(
    accountId: string,
    convKey: ConversationKey,
    message: SendMessageResult,
  ): void {
    const p = this.getConvPaths(accountId, convKey);
    const entry: rawLog.RawMessageLine = {
      dir: "out",
      ts: message.sentAt || new Date(this.now()).toISOString(),
      messageId: message.messageId,
      convSeq: message.convSeq,
      senderId: message.senderId,
      text: message.text,
      replyTo: message.replyTo,
    };
    appendJsonl(p.rawFile, entry);
  }

  readRawLines(accountId: string, convKey: ConversationKey) {
    const p = this.getConvPaths(accountId, convKey);
    return withRememberedCalls(rawLog.readRawLog(p.rawFile), () =>
      fs.existsSync(p.memoryFile)
        ? parseMemoryMarkdown(fs.readFileSync(p.memoryFile, "utf8")).map(
            (fact) => fact.text,
          )
        : [],
    );
  }

  /**
   * Prunes raw JSONL records older than `retentionDays` (default 30 days) while always keeping the last 12 lines.
   */
  pruneRawHistory(
    accountId: string,
    convKey: ConversationKey,
    retentionDays = 30,
  ): number {
    const p = this.getConvPaths(accountId, convKey);
    const lines = this.readRawLines(accountId, convKey);
    if (lines.length <= TAIL_RAW_KEEP) return 0;
    const cutoff = this.now() - retentionDays * 86_400_000;
    const tail = lines.slice(-TAIL_RAW_KEEP);
    const head = lines.slice(0, -TAIL_RAW_KEEP).filter((l) => {
      const t = Date.parse(l.ts);
      return !Number.isFinite(t) || t >= cutoff;
    });
    const kept = [...head, ...tail];
    const removed = lines.length - kept.length;
    if (removed > 0) {
      writeFileAtomic(
        p.rawFile,
        `${kept.map((l) => JSON.stringify(l)).join("\n")}\n`,
      );
    }
    return removed;
  }

  /**
   * N5: Prunes >30-day raw JSONL records across all conversations of an account.
   */
  pruneAllConversations(accountId: string, retentionDays = 30): number {
    let totalRemoved = 0;
    for (const convKey of this.listConversations(accountId)) {
      totalRemoved += this.pruneRawHistory(
        accountId,
        convKey as ConversationKey,
        retentionDays,
      );
    }
    return totalRemoved;
  }

  /**
   * Synchronizes FTS5 derived index with Markdown truth for `convKey` (+ `self/MEMORY.md`).
   * Automatically picks up manual edits AND deletes (N4) to `MEMORY.md`, `topics/*.md`, and `self/MEMORY.md`!
   */
  syncIndexForConversation(accountId: string, convKey: ConversationKey): void {
    const idx = this.getIndex(accountId);
    const p = this.getConvPaths(accountId, convKey);
    const liveConvFiles = new Set<string>();

    const indexMarkdownFile = (
      filePath: string,
      targetKey: ConversationKey | "__self__",
      sourceKind: "memory" | "topic" | "self",
    ) => {
      if (!fs.existsSync(filePath)) {
        idx.removeFile(filePath);
        return;
      }
      if (targetKey !== "__self__") {
        liveConvFiles.add(filePath);
      }
      const stat = fs.statSync(filePath);
      if (!idx.needsReindex(filePath, stat.mtimeMs)) return;
      const content = fs.readFileSync(filePath, "utf8");
      const facts = parseMemoryMarkdown(content);
      const entries: IndexedFactEntry[] = facts.map((f, i) => ({
        id: createHash("sha1")
          .update(`${filePath}:${i}:${f.text}`)
          .digest("hex"),
        conversationKey: targetKey as ConversationKey,
        sourceFile: filePath,
        sourceKind,
        text: f.text,
        importance: f.importance,
        createdAtMs: Date.parse(f.date) || stat.mtimeMs,
      }));
      idx.replaceFileEntries(filePath, targetKey, stat.mtimeMs, entries);
    };

    indexMarkdownFile(p.memoryFile, convKey, "memory");
    indexMarkdownFile(p.selfMemoryFile, "__self__", "self");

    if (fs.existsSync(p.topicsDir)) {
      for (const file of fs.readdirSync(p.topicsDir)) {
        if (!file.endsWith(".md")) continue;
        indexMarkdownFile(path.join(p.topicsDir, file), convKey, "topic");
      }
    }

    // N4: Evict any previously indexed files for this conversation that were deleted from disk.
    for (const indexedPath of idx.listIndexedFiles(convKey)) {
      if (!liveConvFiles.has(indexedPath)) {
        idx.removeFile(indexedPath);
      }
    }
  }

  /**
   * Explicit in-turn write (`mondchat_remember`). Writes immediately to `MEMORY.md`
   * (or `topics/<slug>.md` when topic specified) and updates FTS5 index.
   */
  remember(
    accountId: string,
    convKey: ConversationKey,
    factText: string,
    options: {
      topic?: string;
      importance?: number;
      source?: "agent" | "extract";
      loopAt?: string;
    } = {},
  ): void {
    const clean = String(factText ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return;
    const p = this.getConvPaths(accountId, convKey);
    const nowMs = this.now();
    const newFact: MemoryFactLine = {
      date: new Date(nowMs).toISOString().slice(0, 10),
      importance: Math.max(0.1, Math.min(1.0, options.importance ?? 0.85)),
      source: options.source ?? "agent",
      loopAt: options.loopAt,
      topic: options.topic ? slugifyTopic(options.topic) : undefined,
      text: clean,
    };
    mergeFactsIntoFiles(p, [newFact], nowMs);
    this.syncIndexForConversation(accountId, convKey);
  }

  /**
   * Explicit forget (`mondchat_forget`): moves matching lines from `MEMORY.md` to `archive.md`.
   */
  forget(accountId: string, convKey: ConversationKey, query: string): number {
    const p = this.getConvPaths(accountId, convKey);
    if (!fs.existsSync(p.memoryFile)) return 0;
    const existing = parseMemoryMarkdown(fs.readFileSync(p.memoryFile, "utf8"));
    const qTokens = new Set(tokenize(query));
    if (qTokens.size === 0) return 0;

    const kept: MemoryFactLine[] = [];
    const archived: MemoryFactLine[] = [];
    for (const f of existing) {
      const fTokens = tokenize(f.text);
      const overlap = fTokens.filter((t) => qTokens.has(t)).length;
      if (
        f.text.toLowerCase().includes(query.toLowerCase()) ||
        overlap >= Math.max(2, qTokens.size * 0.5)
      ) {
        archived.push(f);
      } else {
        kept.push(f);
      }
    }
    if (archived.length === 0) return 0;

    writeMemoryFile(p.memoryFile, path.basename(p.dir), kept);
    appendArchive(p.archiveFile, archived, "forgotten", this.now());
    this.syncIndexForConversation(accountId, convKey);
    return archived.length;
  }

  private searchWithAutoHeal(
    accountId: string,
    convKey: ConversationKey,
    query: string,
    limit: number,
  ) {
    this.syncIndexForConversation(accountId, convKey);
    const idx = this.getIndex(accountId);
    try {
      return idx.search(convKey, query, {
        limit,
        includeSelf: true,
        nowMs: this.now(),
      });
    } catch (err) {
      if (
        err instanceof MemoryIndexError &&
        err.code === "sqlite_corrupt_or_io"
      ) {
        // Derived index corrupted mid-run -> wipe, rebuild from Markdown truth, and retry once.
        idx.resetCorruptDatabase();
        this.syncIndexForConversation(accountId, convKey);
        return idx.search(convKey, query, {
          limit,
          includeSelf: true,
          nowMs: this.now(),
        });
      }
      throw err;
    }
  }

  /**
   * Searches strictly within `(accountId, convKey)` (plus read-only `self/MEMORY.md`).
   * Falls back to raw JSONL keyword scan if FTS5 returns fewer than `limit` hits.
   */
  recall(
    accountId: string,
    convKey: ConversationKey,
    query: string,
    limit = 6,
  ): MemorySnippet[] {
    const hits = this.searchWithAutoHeal(accountId, convKey, query, limit);

    const snippets: MemorySnippet[] = hits.map((h) => ({
      source: h.sourceKind === "topic" ? "topic" : "memory",
      text: h.text,
      score: Number(h.score.toFixed(4)),
    }));

    if (snippets.length < limit) {
      const qTokens = tokenize(query);
      if (qTokens.length > 0) {
        const rawLines = this.readRawLines(accountId, convKey)
          .slice(-120)
          .reverse();
        for (const r of rawLines) {
          if (snippets.length >= limit) break;
          const low = r.text.toLowerCase();
          if (qTokens.some((t) => low.includes(t))) {
            snippets.push({
              source: "raw",
              text: rawLog.formatRawRecallText(r),
              score: 0.2,
            });
          }
        }
      }
    }

    return snippets;
  }

  /**
   * Builds bounded prompt memory context (hard cap ~800 tokens / 1600 chars):
   * `summary.md` + Top-8 facts (4 FTS5 hits on latest message + 4 highest-importance recent, deduped).
   */
  buildPromptMemory(
    accountId: string,
    convKey: ConversationKey,
    latestMessageText: string,
    currentMessageIds: readonly string[] = [],
  ): {
    summary: string | null;
    facts: string[];
    recentRawLines: string[];
    stateHash: string;
    callNews: string[];
  } {
    this.syncIndexForConversation(accountId, convKey);
    const p = this.getConvPaths(accountId, convKey);

    const summaryRaw = fs.existsSync(p.summaryFile)
      ? fs.readFileSync(p.summaryFile, "utf8")
      : "";
    const parsedSummary = parseSummaryMarkdown(summaryRaw);
    const summary = parsedSummary.body
      ? parsedSummary.body.slice(0, MAX_SUMMARY_CHARS)
      : null;

    const memoryRaw = fs.existsSync(p.memoryFile)
      ? fs.readFileSync(p.memoryFile, "utf8")
      : "";
    const allFacts = memoryRaw ? parseMemoryMarkdown(memoryRaw) : [];
    const stateHash = computeMemoryStateHash(
      summaryRaw,
      memoryRaw,
      p.topicsDir,
    );

    const relevantHits = latestMessageText.trim()
      ? this.searchWithAutoHeal(accountId, convKey, latestMessageText, 4)
      : [];

    const recentImportant = [...allFacts]
      .sort(
        (a, b) => b.importance - a.importance || b.date.localeCompare(a.date),
      )
      .slice(0, 4);

    const dedup = new Set<string>();
    const selectedFacts: string[] = [];
    let budget = MAX_PROMPT_MEMORY_CHARS - (summary?.length ?? 0);

    const tryAdd = (text: string) => {
      const clean = text.trim();
      if (!clean || dedup.has(clean)) return;
      if (selectedFacts.length >= 8 || clean.length + 4 > budget) return;
      dedup.add(clean);
      selectedFacts.push(clean);
      budget -= clean.length + 4;
    };

    for (const h of relevantHits) tryAdd(h.text);
    for (const f of recentImportant) tryAdd(f.text);

    // Recent uncompressed tail raw lines (last 12) for rehydration.
    // Inbound messages are persisted before the turn runs, so the batch being answered is
    // already in the raw log; leave it out or the model reads the same message twice.
    const current = new Set(currentMessageIds);
    const earlier = this.readRawLines(accountId, convKey).filter(
      (r) => !(r.dir === "in" && current.has(r.messageId)),
    );
    const recentRawLines = earlier
      .slice(-TAIL_RAW_KEEP)
      .map(rawLog.formatRecentRawLine);
    let news = earlier.length;
    while (news > 0 && isCallText(earlier[news - 1].text)) news -= 1;
    const callNews = earlier.slice(news).map((r) => r.text);

    return {
      summary,
      facts: selectedFacts,
      recentRawLines,
      stateHash,
      callNews,
    };
  }

  private skippedResult(
    accountId: string,
    convKey: ConversationKey,
    status: CompactionStatus,
    prev?: { throughSeq: number; body: string },
  ): CompactionResult {
    const p = this.getConvPaths(accountId, convKey);
    const rawLines = this.readRawLines(accountId, convKey);
    const summary =
      prev ??
      (fs.existsSync(p.summaryFile)
        ? parseSummaryMarkdown(fs.readFileSync(p.summaryFile, "utf8"))
        : { throughSeq: 0, updatedAt: "", body: "" });
    return {
      compacted: false,
      status,
      factsAdded: 0,
      messagesCompacted: 0,
      throughSeq: summary.throughSeq,
      previousThroughSeq: summary.throughSeq,
      remainingUncompacted: rawLines.filter(
        (m) => (Number(m.convSeq) || 0) > summary.throughSeq,
      ).length,
      ...(summary.body ? { summary: summary.body } : {}),
    };
  }

  private failedResult(
    status: CompactionStatus,
    error: string,
    throughSeq: number,
    rawLines: rawLog.RawMessageLine[],
  ): CompactionResult {
    return {
      compacted: false,
      status,
      factsAdded: 0,
      messagesCompacted: 0,
      throughSeq,
      previousThroughSeq: throughSeq,
      remainingUncompacted: rawLines.filter(
        (m) => (Number(m.convSeq) || 0) > throughSeq,
      ).length,
      error,
    };
  }

  /**
   * Background or manual compaction. Failure is atomic: no summary, throughSeq,
   * facts, archive, reminders or mood writes happen unless a full LLM result parses cleanly.
   */
  async maybeCompact(
    accountId: string,
    convKey: ConversationKey,
    llm?: BackgroundLlmPort | null,
    options: {
      force?: boolean;
      includeTail?: boolean;
      selfDisplayName?: string;
      priority?: "manual" | "auto";
    } = {},
  ): Promise<CompactionResult> {
    const lockKey = `${accountId}::${convKey}`;
    const force = Boolean(options.force);
    const existing = this.inFlightCompactions.get(lockKey);
    if (existing) {
      if (!force) return this.skippedResult(accountId, convKey, "skipped_busy");
      await existing.catch(() => {
        // The in-flight result already reports its own failure; retry force once it settles.
      });
      return this.maybeCompact(accountId, convKey, llm, {
        ...options,
        force: true,
      });
    }
    if (!force && this.compactionBackoff.isBlocked(lockKey, this.now())) {
      return this.skippedResult(accountId, convKey, "skipped_backoff");
    }
    const task = this.runCompaction(lockKey, accountId, convKey, llm ?? null, {
      force,
      includeTail: options.includeTail ?? true,
      selfDisplayName: options.selfDisplayName,
      priority: options.priority ?? (force ? "manual" : "auto"),
    });
    this.inFlightCompactions.set(lockKey, task);
    task
      .finally(() => {
        if (this.inFlightCompactions.get(lockKey) === task) {
          this.inFlightCompactions.delete(lockKey);
        }
      })
      .catch(() => {
        // runCompaction converts failures into failed_* results; swallow reaction noise.
      });
    return task;
  }

  private async runCompaction(
    lockKey: string,
    accountId: string,
    convKey: ConversationKey,
    llm: BackgroundLlmPort | null,
    options: {
      force: boolean;
      includeTail: boolean;
      selfDisplayName?: string;
      priority: "manual" | "auto";
    },
  ): Promise<CompactionResult> {
    const p = this.getConvPaths(accountId, convKey);
    const rawLines = this.readRawLines(accountId, convKey);
    const prevSummary = fs.existsSync(p.summaryFile)
      ? parseSummaryMarkdown(fs.readFileSync(p.summaryFile, "utf8"))
      : { throughSeq: 0, updatedAt: "", body: "" };
    const prevThrough = prevSummary.throughSeq;
    const seqOf = (m: rawLog.RawMessageLine) => Number(m.convSeq) || 0;

    let batch: rawLog.RawMessageLine[] = [];
    if (options.force && options.includeTail) {
      const uncompacted = attachCallsToMessages(rawLines, prevThrough);
      batch = uncompacted.slice(0, 60);
    } else {
      const eligiblePool =
        rawLines.length > TAIL_RAW_KEEP
          ? rawLines.slice(0, rawLines.length - TAIL_RAW_KEEP)
          : [];
      const uncompacted = attachCallsToMessages(eligiblePool, prevThrough);
      const totalChars = uncompacted.reduce((acc, m) => acc + m.text.length, 0);
      if (
        !options.force &&
        uncompacted.length < this.compactThresholdMessages &&
        totalChars < this.compactThresholdChars
      ) {
        const skipped = this.skippedResult(
          accountId,
          convKey,
          "skipped_threshold",
          prevSummary,
        );
        return skipped;
      }
      batch = uncompacted.slice(0, 60);
    }
    // A call goes with the message after it, so it is never summarized twice.
    while (batch.length > 0 && isCallText(batch[batch.length - 1].text)) {
      batch.pop();
    }

    if (
      batch.length === 0 &&
      options.force &&
      rawLines.length > 0 &&
      !prevSummary.body
    ) {
      batch = rawLines.slice(-Math.min(rawLines.length, 60));
    }
    if (batch.length === 0) {
      return this.skippedResult(
        accountId,
        convKey,
        "skipped_empty",
        prevSummary,
      );
    }
    if (
      !options.force &&
      this.compactionBackoff.isBlocked(lockKey, this.now())
    ) {
      return this.skippedResult(
        accountId,
        convKey,
        "skipped_backoff",
        prevSummary,
      );
    }

    const nowMs = this.now();
    if (!llm) {
      this.compactionBackoff.recordFailure(lockKey, nowMs);
      return this.failedResult(
        "failed_unavailable",
        "No background LLM channel is configured for this account",
        prevThrough,
        rawLines,
      );
    }

    const reservation = this.costGuard
      ? this.costGuard.tryReserve(accountId)
      : null;
    if (this.costGuard && !reservation) {
      return this.failedResult(
        "failed_budget",
        "Daily background model budget exhausted",
        prevThrough,
        rawLines,
      );
    }

    const existingFacts = fs.existsSync(p.memoryFile)
      ? parseMemoryMarkdown(fs.readFileSync(p.memoryFile, "utf8")).map(
          (f) => f.text,
        )
      : [];
    const selfDisplayName =
      options.selfDisplayName?.trim() ||
      this.selfDisplayNameProvider?.(accountId)?.trim() ||
      accountId;
    const transcript = formatTranscript(batch, selfDisplayName);
    const messages = buildExtractionMessages({
      previousSummary: prevSummary.body,
      existingFacts,
      conversationType: parseConversationKey(convKey).type,
      transcript,
    });

    let response: {
      text: string;
      usage?: { promptTokens?: number; completionTokens?: number };
    };
    try {
      response = await llm.complete({
        jsonMode: true,
        temperature: 0.2,
        maxTokens: 700,
        priority: options.priority,
        messages,
      });
    } catch (err) {
      this.costGuard?.releaseReservation(reservation);
      this.compactionBackoff.recordFailure(lockKey, this.now());
      return this.failedResult(
        "failed_llm",
        err instanceof Error ? err.message : String(err),
        prevThrough,
        rawLines,
      );
    }

    const parsed = parseExtractionResponse(response.text);
    if (!parsed.ok) {
      this.costGuard?.recordUsage(
        accountId,
        "memory-compact",
        {
          promptTokens: response.usage?.promptTokens,
          completionTokens: response.usage?.completionTokens,
          fallbackChars: transcript.length + prevSummary.body.length,
        },
        reservation,
      );
      this.compactionBackoff.recordFailure(lockKey, this.now());
      return this.failedResult(
        "failed_parse",
        parsed.error,
        prevThrough,
        rawLines,
      );
    }

    this.costGuard?.recordUsage(
      accountId,
      "memory-compact",
      {
        promptTokens: response.usage?.promptTokens,
        completionTokens: response.usage?.completionTokens,
        fallbackChars: transcript.length + prevSummary.body.length,
      },
      reservation,
    );
    this.compactionBackoff.clear(lockKey);

    const extracted: ExtractionResult = parsed.extraction;
    const maxSeq = batch.reduce((m, r) => Math.max(m, seqOf(r)), prevThrough);
    const completedAt = this.now();
    const today = new Date(completedAt).toISOString().slice(0, 10);

    writeFileAtomic(
      p.summaryFile,
      formatSummaryMarkdown(
        maxSeq,
        extracted.summary,
        new Date(completedAt).toISOString(),
      ),
    );

    const newFactLines: MemoryFactLine[] = extracted.facts.map((f) => ({
      date: today,
      importance: Math.max(
        0.1,
        Math.min(1.0, Number(f.importance ?? 0.7) || 0.7),
      ),
      source: "extract" as const,
      topic: f.topic ? slugifyTopic(f.topic) : undefined,
      loopAt: f.loopAt,
      text: f.text.trim(),
    }));

    if (newFactLines.length > 0) {
      mergeFactsIntoFiles(p, newFactLines, completedAt);
    }
    const hasBacklog = batch.some((m) => m.isBacklog === true);
    if (!hasBacklog) {
      for (const rem of extracted.reminders) {
        this.onReminderExtracted?.(accountId, convKey, rem);
      }
      if (
        extracted.moodDelta &&
        typeof extracted.moodDelta.delta === "number"
      ) {
        this.onMoodExtracted?.(accountId, extracted.moodDelta);
      }
    }

    this.syncIndexForConversation(accountId, convKey);
    // N5: Prune >30d raw history when compacting so raw JSONL respects 30-day retention.
    this.pruneRawHistory(accountId, convKey, 30);
    return {
      compacted: true,
      status: "compacted",
      factsAdded: newFactLines.length,
      messagesCompacted: batch.length,
      throughSeq: maxSeq,
      previousThroughSeq: prevThrough,
      remainingUncompacted: rawLines.filter((m) => seqOf(m) > maxSeq).length,
      summary: extracted.summary,
    };
  }

  // ---- Control API / Desktop inspection & manual edit helpers ----

  listConversations(accountId: string): string[] {
    const acc = getAccountPaths(this.homeDir, accountId);
    const keys = new Set<string>();
    if (fs.existsSync(acc.conversationsDir)) {
      for (const entry of fs.readdirSync(acc.conversationsDir)) {
        keys.add(entry.replace("_", ":"));
      }
    }
    if (fs.existsSync(acc.rawDir)) {
      for (const file of fs.readdirSync(acc.rawDir)) {
        if (file.endsWith(".jsonl")) {
          keys.add(file.slice(0, -6).replace("_", ":"));
        }
      }
    }
    return [...keys].sort();
  }

  readEditableFiles(accountId: string, convKey: ConversationKey) {
    const p = this.getConvPaths(accountId, convKey);
    const topics: Record<string, string> = {};
    if (fs.existsSync(p.topicsDir)) {
      for (const file of fs.readdirSync(p.topicsDir)) {
        if (file.endsWith(".md")) {
          topics[file] = fs.readFileSync(path.join(p.topicsDir, file), "utf8");
        }
      }
    }
    return {
      conversationKey: convKey,
      summaryMd: fs.existsSync(p.summaryFile)
        ? fs.readFileSync(p.summaryFile, "utf8")
        : "",
      memoryMd: fs.existsSync(p.memoryFile)
        ? fs.readFileSync(p.memoryFile, "utf8")
        : "",
      archiveMd: fs.existsSync(p.archiveFile)
        ? fs.readFileSync(p.archiveFile, "utf8")
        : "",
      topics,
      rawCount: this.readRawLines(accountId, convKey).length,
    };
  }

  writeEditableFiles(
    accountId: string,
    convKey: ConversationKey,
    patch: { memoryMd?: string; summaryMd?: string },
  ): void {
    const p = this.getConvPaths(accountId, convKey);
    if (patch.memoryMd !== undefined) {
      writeFileAtomic(p.memoryFile, patch.memoryMd);
    }
    if (patch.summaryMd !== undefined) {
      writeFileAtomic(p.summaryFile, patch.summaryMd);
    }
    this.syncIndexForConversation(accountId, convKey);
  }

  closeAll(): void {
    for (const idx of this.indexes.values()) {
      idx.close();
    }
    this.indexes.clear();
  }
}
