import { inference } from "./inference";
import db, {
  type Cell,
  countCells,
  getAvgConfidence,
  getOldPendingContradictions,
  getStaleCandiates,
  getUnaccessed,
  getFrequentlyAccessed,
  getPendingContradictions,
  insertImprovementRun,
  resolveContradiction,
  softDeleteCell,
  updateCell,
} from "../db";

export interface ImprovementReport {
  started_at: string;
  finished_at: string;
  cells_before: number;
  cells_after: number;
  cells_culled: number;
  contradictions_resolved: number;
  confidence_decayed: number;
  significance_promoted: number;
  summary: string;
}

const DECAY_RATE = 0.01;
const CULL_DAYS = 90;
const CULL_MAX_CONFIDENCE = 0.2;
const SIGNIFICANCE_BUMP = 0.1;
const SIGNIFICANCE_MIN_ACCESS = 10;
const CONTRADICTION_STALE_DAYS = 14;

function decayConfidence(cells: Cell[]): number {
  const now = Date.now();
  let decayed = 0;

  for (const cell of cells) {
    const lastSeen = cell.last_accessed || cell.created_at;
    const daysSince = Math.floor((now - new Date(lastSeen).getTime()) / 86400000);

    if (daysSince < 7) continue;

    const decay = DECAY_RATE * Math.floor(daysSince / 7);
    const newConf = Math.max(0.05, cell.confidence - decay);

    if (newConf < cell.confidence) {
      updateCell(cell.id, { confidence: newConf });
      decayed++;
    }
  }

  return decayed;
}

function cullStale(cells: Cell[]): number {
  let culled = 0;

  for (const cell of cells) {
    softDeleteCell(cell.id);
    culled++;
  }

  return culled;
}

function promoteSignificant(cells: Cell[]): number {
  let promoted = 0;

  for (const cell of cells) {
    const newConf = Math.min(1.0, cell.confidence + SIGNIFICANCE_BUMP);

    if (newConf > cell.confidence) {
      updateCell(cell.id, { confidence: newConf });
      promoted++;
    }
  }

  return promoted;
}

async function autoResolveContradictions(): Promise<number> {
  /* SAFETY: the SQL result matches the declared row type. */
  const pending = getOldPendingContradictions(CONTRADICTION_STALE_DAYS) as Array<{
    id: number;
    cell_a: string;
    cell_b: string;
    count_a: number;
    count_b: number;
  }>;

  let resolved = 0;

  for (const row of pending) {
    const preferA = row.count_a >= row.count_b;
    const loser = preferA ? row.cell_b : row.cell_a;
    const resolution = `auto_resolved:prefer_${preferA ? "a" : "b"}_by_access`;

    try {
      resolveContradiction(row.id, resolution);
      softDeleteCell(loser);
      resolved++;
    } catch { /* skip if already resolved */ }
  }

  return resolved;
}

async function generateReport(fields: Omit<ImprovementReport, "summary">): Promise<string> {
  const prompt = `You summarize a weekly memory improvement run for a personal AI memory system.
Data: cells_before=${fields.cells_before}, cells_after=${fields.cells_after}, culled=${fields.cells_culled}, contradictions_resolved=${fields.contradictions_resolved}, confidence_decayed=${fields.confidence_decayed}, significance_promoted=${fields.significance_promoted}.
Write 2 sentences max. Plain text. Focus on health trend.`;

  const result = await inference({
    systemPrompt: "You write brief, factual system health summaries.",
    userPrompt: prompt,
    task: "summarize",
    level: "fast",
    timeout: 10000,
  });

  return result.success ? result.text || "Improvement cycle completed." : "Improvement cycle completed.";
}

export async function runImprovementCycle(): Promise<ImprovementReport> {
  const started_at = new Date().toISOString();
  const { total: cells_before } = countCells();

  const unaccessed = getUnaccessed(CULL_DAYS);
  const stale = getStaleCandiates(CULL_DAYS, CULL_MAX_CONFIDENCE);
  const significant = getFrequentlyAccessed(SIGNIFICANCE_MIN_ACCESS);

  /* SAFETY: the SQL result matches the declared row type. */
  const allCells = db.prepare(
    `SELECT * FROM cells WHERE (valid_until IS NULL OR valid_until > date('now')) LIMIT 5000`
  ).all() as Cell[];

  const confidence_decayed = decayConfidence(allCells);

  const cullCandidates = stale.filter(c =>
    unaccessed.some(u => u.id === c.id)
  );

  const cells_culled = cullStale(cullCandidates);
  const significance_promoted = promoteSignificant(significant);
  const contradictions_resolved = await autoResolveContradictions();

  const { total: cells_after } = countCells();
  const finished_at = new Date().toISOString();

  const fields = {
    started_at,
    finished_at,
    cells_before,
    cells_after,
    cells_culled,
    contradictions_resolved,
    confidence_decayed,
    significance_promoted,
  };

  const summary = await generateReport(fields);

  insertImprovementRun({
    started_at,
    finished_at,
    cells_before,
    cells_after,
    cells_culled,
    contradictions_resolved,
    report: summary,
  });

  return { ...fields, summary };
}
