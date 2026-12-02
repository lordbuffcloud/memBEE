/* ⬡ CK42X · ck42x.com
 * db: SQLite hive, single file, WAL.
 * gold on black. sting once.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { dirname, resolve } from "path";

/* WHY: MEMBEE_DB_PATH relative to this file keeps one hive per checkout.
 * Vercel's bundle dir is read-only, so serverless runs put the hive in /tmp.
 * SAFETY: the parent directory is created so a fresh clone never fails to open.
 */
const DB_PATH = process.env.MEMBEE_DB_PATH || (process.env.VERCEL ? "/tmp/membee.db" : "./data/membee.db");
const fullPath = resolve(import.meta.dir, DB_PATH);

mkdirSync(dirname(fullPath), { recursive: true });

const db = new Database(fullPath);

db.exec("PRAGMA journal_mode = WAL");

db.exec("PRAGMA foreign_keys = ON");

export function ensureTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cells (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      summary TEXT,
      tags TEXT,
      category TEXT,
      source_ai TEXT DEFAULT 'user',
      confidence REAL DEFAULT 0.8,
      valid_from TEXT,
      valid_until TEXT,
      access_count INTEGER DEFAULT 0,
      last_accessed TEXT,
      last_query TEXT,
      content_hash TEXT,
      embedding BLOB,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cells_content_hash ON cells(content_hash);
    CREATE INDEX IF NOT EXISTS idx_cells_category ON cells(category);
    CREATE INDEX IF NOT EXISTS idx_cells_source_ai ON cells(source_ai);
    CREATE INDEX IF NOT EXISTS idx_cells_access_count ON cells(access_count);
    CREATE INDEX IF NOT EXISTS idx_cells_valid_until ON cells(valid_until);

    CREATE TABLE IF NOT EXISTS contradictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cell_a TEXT NOT NULL,
      cell_b TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      resolution TEXT NOT NULL DEFAULT 'pending',
      resolved_at TEXT,
      note TEXT,
      FOREIGN KEY(cell_a) REFERENCES cells(id) ON DELETE CASCADE,
      FOREIGN KEY(cell_b) REFERENCES cells(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_contradictions_resolution ON contradictions(resolution);

    CREATE TABLE IF NOT EXISTS retrieval_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      query TEXT NOT NULL,
      retrieved_ids TEXT,
      useful INTEGER,
      source_ai TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_retrieval_log_created ON retrieval_log(created_at);

    CREATE TABLE IF NOT EXISTS preferences (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS improvement_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      cells_before INTEGER,
      cells_after INTEGER,
      cells_culled INTEGER,
      contradictions_resolved INTEGER,
      report TEXT
    );
  `);

  // FTS5 virtual table for full-text search
  /* SAFETY: the SQL result matches the declared row type. */
  const hasFts = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='cells_fts'`
  ).get() as { name?: string } | undefined;

  if (!hasFts?.name) {
    db.exec(`
      CREATE VIRTUAL TABLE cells_fts USING fts5(
        id UNINDEXED,
        content,
        summary,
        tags,
        category
      );

      CREATE TRIGGER trg_cells_fts_insert AFTER INSERT ON cells BEGIN
        INSERT INTO cells_fts(id, content, summary, tags, category)
        VALUES (new.id, COALESCE(new.content,''), COALESCE(new.summary,''),
                COALESCE(new.tags,''), COALESCE(new.category,''));
      END;

      CREATE TRIGGER trg_cells_fts_update AFTER UPDATE ON cells BEGIN
        DELETE FROM cells_fts WHERE id = old.id;
        INSERT INTO cells_fts(id, content, summary, tags, category)
        VALUES (new.id, COALESCE(new.content,''), COALESCE(new.summary,''),
                COALESCE(new.tags,''), COALESCE(new.category,''));
      END;

      CREATE TRIGGER trg_cells_fts_delete AFTER DELETE ON cells BEGIN
        DELETE FROM cells_fts WHERE id = old.id;
      END;
    `);
  }
}

export interface Cell {
  id: string;
  content: string;
  summary: string | null;
  tags: string | null;
  category: string | null;
  source_ai: string;
  confidence: number;
  valid_from: string | null;
  valid_until: string | null;
  access_count: number;
  last_accessed: string | null;
  last_query: string | null;
  content_hash: string | null;
  embedding: Uint8Array | null;
  created_at: string;
  updated_at: string;
}

export function getCell(id: string): Cell | null {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(`SELECT * FROM cells WHERE id = ?`).get(id) as Cell | null;
}

export function insertCell(fields: Omit<Cell, "access_count" | "last_accessed" | "last_query">) {
  const cols = Object.keys(fields).join(", ");
  const placeholders = Object.keys(fields).map(() => "?").join(", ");
  db.prepare(`INSERT INTO cells (${cols}) VALUES (${placeholders})`).run(...Object.values(fields));
}

export function updateCell(id: string, fields: Partial<Cell>) {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);

  if (!entries.length) return;
  const set = entries.map(([k]) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE cells SET ${set}, updated_at = datetime('now') WHERE id = ?`).run(
    ...entries.map(([, v]) => v), id
  );
}

export function softDeleteCell(id: string) {
  db.prepare(`UPDATE cells SET valid_until = date('now'), updated_at = datetime('now') WHERE id = ?`).run(id);
}

export interface CellCounts {
  total: number;
  active: number;
}

export function countCells(): CellCounts {
  /* SAFETY: COUNT(*) always returns one integer row aliased n. */
  const total = (db.prepare(`SELECT COUNT(*) as n FROM cells`).get() as { n: number }).n;

  /* SAFETY: COUNT(*) always returns one integer row aliased n. */
  const active = (db.prepare(
    `SELECT COUNT(*) as n FROM cells WHERE (valid_until IS NULL OR valid_until > date('now'))`
  ).get() as { n: number }).n;

  return { total, active };
}

export function getCells(limit = 20, offset = 0, activeOnly = true): Cell[] {
  const where = activeOnly ? `WHERE (valid_until IS NULL OR valid_until > date('now'))` : "";

  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(
    `SELECT * FROM cells ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
  ).all(limit, offset) as Cell[];
}

export function getCellByHash(hash: string): Cell | null {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(`SELECT * FROM cells WHERE content_hash = ? LIMIT 1`).get(hash) as Cell | null;
}

export function getAvgConfidence(): number {
  /* SAFETY: the SQL result matches the declared row type. */
  const row = db.prepare(
    `SELECT AVG(confidence) as avg FROM cells WHERE (valid_until IS NULL OR valid_until > date('now'))`
  ).get() as { avg: number | null };

  return row.avg ?? 0;
}

export function getPendingContradictions(): number {
  /* SAFETY: the SQL result matches the declared row type. */
  return (db.prepare(
    `SELECT COUNT(*) as n FROM contradictions WHERE resolution = 'pending'`
  ).get() as { n: number }).n;
}

export function getContradictions(resolved = false) {
  const where = resolved ? "" : `WHERE resolution = 'pending'`;

  return db.prepare(
    `SELECT c.*, ca.content as content_a, cb.content as content_b
     FROM contradictions c
     JOIN cells ca ON ca.id = c.cell_a
     JOIN cells cb ON cb.id = c.cell_b
     ${where} ORDER BY c.detected_at DESC LIMIT 50`
  ).all();
}

export function insertContradiction(cellA: string, cellB: string, note?: string) {
  db.prepare(
    `INSERT INTO contradictions (cell_a, cell_b, detected_at, note)
     VALUES (?, ?, datetime('now'), ?)`
  ).run(cellA, cellB, note || null);
}

export function resolveContradiction(id: number, resolution: string) {
  db.prepare(
    `UPDATE contradictions SET resolution = ?, resolved_at = datetime('now') WHERE id = ?`
  ).run(resolution, id);
}

export function logRetrieval(query: string, retrievedIds: string[], sourceAi?: string): number {
  const r = db.prepare(
    `INSERT INTO retrieval_log (query, retrieved_ids, source_ai, created_at)
     VALUES (?, ?, ?, datetime('now'))`
  ).run(query, JSON.stringify(retrievedIds), sourceAi || null);

  return Number(r.lastInsertRowid);
}

export function getStaleCandiates(daysOld: number, maxConfidence: number): Cell[] {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(
    `SELECT * FROM cells
     WHERE access_count = 0
       AND confidence < ?
       AND created_at < datetime('now', ? || ' days')
       AND (valid_until IS NULL OR valid_until > date('now'))
     LIMIT 500`
  ).all(maxConfidence, `-${daysOld}`) as Cell[];
}

export function getUnaccessed(days: number): Cell[] {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(
    `SELECT * FROM cells
     WHERE (last_accessed IS NULL OR last_accessed < datetime('now', ? || ' days'))
       AND (valid_until IS NULL OR valid_until > date('now'))
     LIMIT 1000`
  ).all(`-${days}`) as Cell[];
}

export function getFrequentlyAccessed(minCount: number): Cell[] {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(
    `SELECT * FROM cells WHERE access_count >= ? AND (valid_until IS NULL OR valid_until > date('now')) LIMIT 500`
  ).all(minCount) as Cell[];
}

export function getOldPendingContradictions(days: number) {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(
    `SELECT c.*, ca.access_count as count_a, cb.access_count as count_b
     FROM contradictions c
     JOIN cells ca ON ca.id = c.cell_a
     JOIN cells cb ON cb.id = c.cell_b
     WHERE c.resolution = 'pending'
       AND c.detected_at < datetime('now', ? || ' days')
     LIMIT 100`
  ).all(`-${days}`) as Array<{ id: number; cell_a: string; cell_b: string; count_a: number; count_b: number }>;
}

export function getPreference(key: string): string | null {
  /* SAFETY: the SQL result matches the declared row type. */
  const row = db.prepare(`SELECT value FROM preferences WHERE key = ?`).get(key) as { value: string } | undefined;

  return row?.value ?? null;
}

export function setPreference(key: string, value: string) {
  db.prepare(
    `INSERT INTO preferences (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value);
}

export function insertImprovementRun(fields: {
  started_at: string; finished_at: string; cells_before: number;
  cells_after: number; cells_culled: number; contradictions_resolved: number; report: string;
}) {
  db.prepare(
    `INSERT INTO improvement_runs (started_at, finished_at, cells_before, cells_after, cells_culled, contradictions_resolved, report)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(fields.started_at, fields.finished_at, fields.cells_before, fields.cells_after,
    fields.cells_culled, fields.contradictions_resolved, fields.report);
}

export function getLastImprovementRun() {
  return db.prepare(`SELECT * FROM improvement_runs ORDER BY started_at DESC LIMIT 1`).get();
}

export function exportAllCells(): Cell[] {
  /* SAFETY: the SQL result matches the declared row type. */
  return db.prepare(`SELECT * FROM cells ORDER BY created_at DESC`).all() as Cell[];
}

/* WHY: schema exists before any consumer touches a query, server, MCP, or test. */
ensureTables();

export default db;
