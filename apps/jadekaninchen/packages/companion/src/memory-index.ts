import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ConversationKey } from "@jadekaninchen/core";
import { tokenize } from "./text-utils.js";

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);
let DatabaseSyncCtor: (new (filePath: string) => SqliteDb) | null = null;
try {
  const mod = require("node:sqlite") as {
    DatabaseSync?: new (filePath: string) => SqliteDb;
  };
  DatabaseSyncCtor = mod.DatabaseSync ?? null;
} catch {
  DatabaseSyncCtor = null;
}

export interface IndexedFactEntry {
  id: string;
  conversationKey: ConversationKey;
  sourceFile: string;
  sourceKind: "memory" | "topic" | "self";
  text: string;
  importance: number;
  createdAtMs: number;
}

export interface SearchHit {
  text: string;
  sourceKind: "memory" | "topic" | "self";
  sourceFile: string;
  importance: number;
  score: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  conversation_key TEXT NOT NULL,
  source_file TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  text TEXT NOT NULL,
  search_text TEXT NOT NULL,
  importance REAL NOT NULL DEFAULT 0.6,
  created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mem_conv ON memory_entries(conversation_key);
CREATE TABLE IF NOT EXISTS indexed_files (
  file_path TEXT PRIMARY KEY,
  conversation_key TEXT NOT NULL,
  mtime_ms REAL NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  search_text,
  content='memory_entries',
  content_rowid='rowid'
);
CREATE TRIGGER IF NOT EXISTS memory_entries_ai AFTER INSERT ON memory_entries BEGIN
  INSERT INTO memory_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS memory_entries_ad AFTER DELETE ON memory_entries BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
END;
CREATE TRIGGER IF NOT EXISTS memory_entries_au AFTER UPDATE ON memory_entries BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, search_text) VALUES ('delete', old.rowid, old.search_text);
  INSERT INTO memory_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
`;

function buildFtsQuery(tokens: string[]): string {
  return [...new Set(tokens)]
    .slice(0, 24)
    .map((t) => `"${t.replace(/"/g, '""')}"`)
    .join(" OR ");
}

/**
 * Derived rebuildable SQLite FTS5 index (Chinese bigram + BM25 x importance x 90-day decay).
 * Markdown files (`MEMORY.md`, `topics/*.md`, `self/MEMORY.md`) remain the single source of truth;
 * `index.sqlite` automatically reindexes any file whose mtime changed (including manual edits)
 * and cleanly rebuilds if deleted or corrupted.
 */
export class MemoryIndexError extends Error {
  readonly code: "sqlite_corrupt_or_io" | "fts_query_error";
  readonly causeError: unknown;

  constructor(
    code: "sqlite_corrupt_or_io" | "fts_query_error",
    message: string,
    causeError: unknown,
  ) {
    super(message);
    this.name = "MemoryIndexError";
    this.code = code;
    this.causeError = causeError;
  }
}

export class SqliteMemoryIndex {
  readonly dbPath: string;
  private db: SqliteDb | null = null;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  resetCorruptDatabase(): void {
    this.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        if (fs.existsSync(`${this.dbPath}${suffix}`)) {
          fs.unlinkSync(`${this.dbPath}${suffix}`);
        }
      } catch {
        // ignore
      }
    }
  }

  private ensureOpen(): SqliteDb {
    if (this.db) return this.db;
    if (!DatabaseSyncCtor) {
      throw new Error(
        "Node 22 built-in node:sqlite is unavailable in this runtime",
      );
    }
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    try {
      const db = new DatabaseSyncCtor(this.dbPath);
      db.exec(
        "PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;",
      );
      db.exec(SCHEMA);
      this.db = db;
      return db;
    } catch {
      // Corrupt derived index -> delete and recreate cleanly from Markdown truth.
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          if (fs.existsSync(`${this.dbPath}${suffix}`)) {
            fs.unlinkSync(`${this.dbPath}${suffix}`);
          }
        } catch {
          // ignore
        }
      }
      const db = new DatabaseSyncCtor(this.dbPath);
      db.exec(
        "PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;",
      );
      db.exec(SCHEMA);
      this.db = db;
      return db;
    }
  }

  needsReindex(filePath: string, currentMtimeMs: number): boolean {
    const db = this.ensureOpen();
    const row = db
      .prepare("SELECT mtime_ms FROM indexed_files WHERE file_path = ?")
      .get(filePath);
    if (!row) return true;
    return Math.abs(Number(row.mtime_ms) - currentMtimeMs) > 0.5;
  }

  replaceFileEntries(
    filePath: string,
    conversationKey: ConversationKey | "__self__",
    mtimeMs: number,
    entries: IndexedFactEntry[],
  ): void {
    const db = this.ensureOpen();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM memory_entries WHERE source_file = ?").run(
        filePath,
      );
      const insert = db.prepare(
        `INSERT INTO memory_entries (id, conversation_key, source_file, source_kind, text, search_text, importance, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const entry of entries) {
        insert.run(
          entry.id,
          entry.conversationKey,
          entry.sourceFile,
          entry.sourceKind,
          entry.text,
          tokenize(entry.text).join(" "),
          entry.importance,
          entry.createdAtMs,
        );
      }
      db.prepare(
        `INSERT INTO indexed_files (file_path, conversation_key, mtime_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(file_path) DO UPDATE SET mtime_ms = excluded.mtime_ms`,
      ).run(filePath, conversationKey, mtimeMs);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  removeFile(filePath: string): void {
    const db = this.ensureOpen();
    db.prepare("DELETE FROM memory_entries WHERE source_file = ?").run(
      filePath,
    );
    db.prepare("DELETE FROM indexed_files WHERE file_path = ?").run(filePath);
  }

  listIndexedFiles(conversationKey: ConversationKey | "__self__"): string[] {
    const db = this.ensureOpen();
    const rows = db
      .prepare("SELECT file_path FROM indexed_files WHERE conversation_key = ?")
      .all(conversationKey);
    return rows.map((r) => String(r.file_path ?? "")).filter(Boolean);
  }

  /**
   * Searches strictly within `conversationKey` (plus optional read-only `__self__` facts).
   * Guarantees ZERO cross-conversation leakage!
   */
  search(
    conversationKey: ConversationKey,
    query: string,
    options: { limit?: number; includeSelf?: boolean; nowMs?: number } = {},
  ): SearchHit[] {
    const db = this.ensureOpen();
    const limit = Math.max(1, Math.min(30, options.limit ?? 8));
    const nowMs = options.nowMs ?? Date.now();
    const tokens = tokenize(query);
    if (tokens.length === 0) return [];

    const fts = buildFtsQuery(tokens);
    const sql = options.includeSelf
      ? `SELECT e.text, e.source_kind, e.source_file, e.importance, e.created_at_ms, bm25(memory_fts) AS rank
         FROM memory_fts JOIN memory_entries e ON e.rowid = memory_fts.rowid
         WHERE memory_fts MATCH ? AND (e.conversation_key = ? OR e.conversation_key = '__self__')
         ORDER BY rank LIMIT 50`
      : `SELECT e.text, e.source_kind, e.source_file, e.importance, e.created_at_ms, bm25(memory_fts) AS rank
         FROM memory_fts JOIN memory_entries e ON e.rowid = memory_fts.rowid
         WHERE memory_fts MATCH ? AND e.conversation_key = ?
         ORDER BY rank LIMIT 50`;

    let rows: Array<Record<string, unknown>>;
    try {
      rows = db.prepare(sql).all(fts, conversationKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isSyntax = /fts5:\s*syntax error|unterminated string/i.test(msg);
      throw new MemoryIndexError(
        isSyntax ? "fts_query_error" : "sqlite_corrupt_or_io",
        `SQLite FTS5 search failed: ${msg}`,
        err,
      );
    }

    return rows
      .map((row) => {
        const importance = Number(row.importance ?? 0.6);
        const createdAtMs = Number(row.created_at_ms ?? nowMs);
        const ageDays = Math.max(0, nowMs - createdAtMs) / 86_400_000;
        const recency = 0.7 + 0.3 * Math.exp(-ageDays / 90);
        const rawBm25 = Math.max(0.0001, Math.abs(Number(row.rank ?? -1)));
        const score = rawBm25 * (0.7 + 0.6 * importance) * recency;
        return {
          text: String(row.text ?? ""),
          sourceKind: (row.source_kind as SearchHit["sourceKind"]) ?? "memory",
          sourceFile: String(row.source_file ?? ""),
          importance,
          score,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}
