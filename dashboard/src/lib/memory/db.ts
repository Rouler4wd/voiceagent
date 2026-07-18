import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import type { MemoryCategory, MemoryRecord } from "@/lib/types";

/**
 * Persistent memory store. Single SQLite file (WAL mode) holding:
 *  - memories:          long-term facts extracted from conversation
 *  - memories_fts:      FTS5 index over entity+fact for keyword recall
 *  - conversation_log:  every finalized transcript line, for history/context
 *
 * The embedding column stores the Float32Array of the fact's Gemini embedding
 * so retrieval can do semantic similarity without an external vector DB.
 */

const DB_PATH =
  process.env.AURAL_DB_PATH ??
  path.join(process.cwd(), "data", "aural-memory.db");

// Cache the handle on globalThis so Next.js dev hot-reloads and multiple route
// modules share one connection (same trick relay.ts uses for its listener map).
const g = globalThis as typeof globalThis & { __auralDb?: Database.Database };

function open(): Database.Database {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      entity TEXT NOT NULL,
      fact TEXT NOT NULL,
      source_quote TEXT,
      importance REAL NOT NULL DEFAULT 0.5,
      mention_count INTEGER NOT NULL DEFAULT 1,
      embedding BLOB,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_mentioned_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category);
    CREATE INDEX IF NOT EXISTS idx_memories_entity ON memories(entity COLLATE NOCASE);

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      entity, fact, content='memories', content_rowid='id'
    );
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, entity, fact) VALUES (new.id, new.entity, new.fact);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, entity, fact)
        VALUES ('delete', old.id, old.entity, old.fact);
    END;
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, entity, fact)
        VALUES ('delete', old.id, old.entity, old.fact);
      INSERT INTO memories_fts(rowid, entity, fact) VALUES (new.id, new.entity, new.fact);
    END;

    CREATE TABLE IF NOT EXISTS conversation_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      speaker TEXT NOT NULL,
      text TEXT NOT NULL,
      ts INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conversation_ts ON conversation_log(ts);
  `);
  return db;
}

export function getDb(): Database.Database {
  return (g.__auralDb ??= open());
}

// --- Row mapping ----------------------------------------------------------

type MemoryRow = {
  id: number;
  category: string;
  entity: string;
  fact: string;
  source_quote: string | null;
  importance: number;
  mention_count: number;
  created_at: number;
  updated_at: number;
  last_mentioned_at: number;
};

function toRecord(r: MemoryRow): MemoryRecord {
  return {
    id: r.id,
    category: r.category as MemoryCategory,
    entity: r.entity,
    fact: r.fact,
    sourceQuote: r.source_quote,
    importance: r.importance,
    mentionCount: r.mention_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastMentionedAt: r.last_mentioned_at,
  };
}

export function embeddingToBlob(v: Float32Array | null): Buffer | null {
  return v ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : null;
}

export function blobToEmbedding(b: Buffer | null): Float32Array | null {
  if (!b || b.length === 0) return null;
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
}

// --- Memory CRUD ----------------------------------------------------------

export function insertMemory(m: {
  category: MemoryCategory;
  entity: string;
  fact: string;
  sourceQuote?: string | null;
  importance: number;
  embedding: Float32Array | null;
}): MemoryRecord {
  const now = Date.now();
  const info = getDb()
    .prepare(
      `INSERT INTO memories
        (category, entity, fact, source_quote, importance, embedding,
         created_at, updated_at, last_mentioned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      m.category,
      m.entity,
      m.fact,
      m.sourceQuote ?? null,
      m.importance,
      embeddingToBlob(m.embedding),
      now,
      now,
      now
    );
  return getMemory(Number(info.lastInsertRowid))!;
}

/**
 * Update an existing memory with a fresh sighting: newest fact text wins,
 * importance ratchets up, and the mention counter feeds retrieval scoring.
 */
export function reinforceMemory(
  id: number,
  update: { fact?: string; importance?: number; embedding?: Float32Array | null }
): MemoryRecord {
  const existing = getMemory(id);
  if (!existing) throw new Error(`memory ${id} not found`);
  const now = Date.now();
  const fact = update.fact ?? existing.fact;
  const importance = Math.max(existing.importance, update.importance ?? 0);
  const stmt =
    update.embedding !== undefined
      ? getDb().prepare(
          `UPDATE memories SET fact=?, importance=?, mention_count=mention_count+1,
             embedding=?, updated_at=?, last_mentioned_at=? WHERE id=?`
        )
      : getDb().prepare(
          `UPDATE memories SET fact=?, importance=?, mention_count=mention_count+1,
             updated_at=?, last_mentioned_at=? WHERE id=?`
        );
  if (update.embedding !== undefined) {
    stmt.run(fact, importance, embeddingToBlob(update.embedding), now, now, id);
  } else {
    stmt.run(fact, importance, now, now, id);
  }
  return getMemory(id)!;
}

export function getMemory(id: number): MemoryRecord | null {
  const row = getDb()
    .prepare(`SELECT * FROM memories WHERE id=?`)
    .get(id) as MemoryRow | undefined;
  return row ? toRecord(row) : null;
}

export function listMemories(opts?: {
  category?: string;
  limit?: number;
}): MemoryRecord[] {
  const limit = Math.min(opts?.limit ?? 200, 500);
  const rows = (
    opts?.category
      ? getDb()
          .prepare(
            `SELECT * FROM memories WHERE category=?
             ORDER BY last_mentioned_at DESC LIMIT ?`
          )
          .all(opts.category, limit)
      : getDb()
          .prepare(`SELECT * FROM memories ORDER BY last_mentioned_at DESC LIMIT ?`)
          .all(limit)
  ) as MemoryRow[];
  return rows.map(toRecord);
}

export function findByEntity(
  entity: string,
  category?: string
): Array<MemoryRecord & { embedding: Float32Array | null }> {
  const rows = (
    category
      ? getDb()
          .prepare(
            `SELECT * FROM memories WHERE entity=? COLLATE NOCASE AND category=?`
          )
          .all(entity, category)
      : getDb()
          .prepare(`SELECT * FROM memories WHERE entity=? COLLATE NOCASE`)
          .all(entity)
  ) as Array<MemoryRow & { embedding: Buffer | null }>;
  return rows.map((r) => ({
    ...toRecord(r),
    embedding: blobToEmbedding(r.embedding),
  }));
}

export function deleteMemory(id: number): boolean {
  return getDb().prepare(`DELETE FROM memories WHERE id=?`).run(id).changes > 0;
}

export function clearMemories(): number {
  return getDb().prepare(`DELETE FROM memories`).run().changes;
}

export function memoryCount(): number {
  const row = getDb().prepare(`SELECT COUNT(*) c FROM memories`).get() as {
    c: number;
  };
  return row.c;
}

// --- Search helpers used by retrieval -------------------------------------

/** FTS5 keyword match. Returns memory ids mapped to a 0..1 keyword score. */
export function keywordSearch(query: string, limit = 50): Map<number, number> {
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2)
    .slice(0, 12);
  const out = new Map<number, number>();
  if (tokens.length === 0) return out;
  const match = tokens.map((t) => `"${t}"`).join(" OR ");
  try {
    const rows = getDb()
      .prepare(
        `SELECT rowid, bm25(memories_fts) AS rank FROM memories_fts
         WHERE memories_fts MATCH ? ORDER BY rank LIMIT ?`
      )
      .all(match, limit) as Array<{ rowid: number; rank: number }>;
    // bm25 rank is negative-better; squash to 0..1 with best hit ~1.
    for (const r of rows) out.set(r.rowid, 1 / (1 + Math.exp(r.rank + 2)));
  } catch {
    // malformed MATCH — treat as no keyword hits
  }
  return out;
}

/** All memories with their embeddings, newest-mentioned first (capped). */
export function allForScoring(
  limit = 2000
): Array<MemoryRecord & { embedding: Float32Array | null }> {
  const rows = getDb()
    .prepare(
      `SELECT * FROM memories ORDER BY last_mentioned_at DESC LIMIT ?`
    )
    .all(limit) as Array<MemoryRow & { embedding: Buffer | null }>;
  return rows.map((r) => ({
    ...toRecord(r),
    embedding: blobToEmbedding(r.embedding),
  }));
}

// --- Conversation log -----------------------------------------------------

export function logConversation(
  lines: Array<{ speaker: string; text: string; ts?: number }>
): void {
  const stmt = getDb().prepare(
    `INSERT INTO conversation_log (speaker, text, ts) VALUES (?, ?, ?)`
  );
  const insertAll = getDb().transaction(
    (rows: Array<{ speaker: string; text: string; ts?: number }>) => {
      for (const l of rows) stmt.run(l.speaker, l.text, l.ts ?? Date.now());
    }
  );
  insertAll(lines);
}

export function recentConversation(
  limit = 40
): Array<{ speaker: string; text: string; ts: number }> {
  const rows = getDb()
    .prepare(
      `SELECT speaker, text, ts FROM conversation_log ORDER BY ts DESC LIMIT ?`
    )
    .all(limit) as Array<{ speaker: string; text: string; ts: number }>;
  return rows.reverse();
}
