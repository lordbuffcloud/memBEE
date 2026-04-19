import db, { Cell, logRetrieval } from "../db";

export interface RecallFilter {
  source_ai?: string;
  category?: string;
  min_confidence?: number;
  active_only?: boolean;
}

export interface RecallResult {
  id: string;
  content: string;
  summary: string | null;
  tags: string | null;
  category: string | null;
  source_ai: string;
  confidence: number;
  access_count: number;
  created_at: string;
}

export function recall(
  query: string,
  limit = 10,
  filters: RecallFilter = {},
  sourceAi?: string
): RecallResult[] {
  const activeOnly = filters.active_only !== false;
  const conditions: string[] = [];
  const likeOnlyConditions: string[] = [];
  const params: unknown[] = [];

  if (activeOnly) {
    conditions.push(`(c.valid_until IS NULL OR c.valid_until > date('now'))`);
    likeOnlyConditions.push(`(valid_until IS NULL OR valid_until > date('now'))`);
  }
  if (filters.source_ai) {
    conditions.push(`c.source_ai = ?`); likeOnlyConditions.push(`source_ai = ?`);
    params.push(filters.source_ai);
  }
  if (filters.category) {
    conditions.push(`c.category = ?`); likeOnlyConditions.push(`category = ?`);
    params.push(filters.category);
  }
  if (filters.min_confidence !== undefined) {
    conditions.push(`c.confidence >= ?`); likeOnlyConditions.push(`confidence >= ?`);
    params.push(filters.min_confidence);
  }

  const where = conditions.length ? `AND ${conditions.join(" AND ")}` : "";

  let results: RecallResult[] = [];

  try {
    const ftsQuery = query.replace(/['"()]/g, " ").trim();
    if (ftsQuery) {
      const rows = db.prepare(`
        SELECT c.id, c.content, c.summary, c.tags, c.category, c.source_ai,
               c.confidence, c.access_count, c.created_at,
               bm25(cells_fts) as rank
        FROM cells_fts
        JOIN cells c ON c.id = cells_fts.id
        WHERE cells_fts MATCH ?
          ${where}
        ORDER BY rank * c.confidence DESC
        LIMIT ?
      `).all(ftsQuery, ...params, limit) as (RecallResult & { rank: number })[];
      results = rows;
    }
  } catch {
    // FTS parse error — fall back to LIKE search
  }

  // Fallback: plain LIKE search if FTS returned nothing
  if (results.length === 0) {
    const likeWhere = likeOnlyConditions.length ? `WHERE ${likeOnlyConditions.join(" AND ")} AND` : "WHERE";
    const term = `%${query}%`;
    results = db.prepare(`
      SELECT id, content, summary, tags, category, source_ai, confidence, access_count, created_at
      FROM cells
      ${likeWhere} (content LIKE ? OR summary LIKE ? OR tags LIKE ?)
      ORDER BY confidence DESC, access_count DESC
      LIMIT ?
    `).all(...params, term, term, term, limit) as RecallResult[];
  }

  if (results.length === 0) return [];

  const ids = results.map(r => r.id);

  // Update access telemetry in batch
  const now = new Date().toISOString();
  const placeholders = ids.map(() => "?").join(",");
  db.prepare(`
    UPDATE cells SET
      access_count = access_count + 1,
      last_accessed = ?,
      last_query = ?
    WHERE id IN (${placeholders})
  `).run(now, query, ...ids);

  logRetrieval(query, ids, sourceAi);

  return results;
}

export function recallById(ids: string[]): Cell[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  return db.prepare(`SELECT * FROM cells WHERE id IN (${placeholders})`).all(...ids) as Cell[];
}
