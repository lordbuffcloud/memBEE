import { inference } from "./inference";
import db, {
  getCellByHash, insertCell, insertContradiction,
} from "../db";
import { recall } from "./recall";

export interface WriteResult {
  ok: boolean;
  id: string;
  action: "created" | "duplicate" | "contradiction_flagged";
  contradiction_ids?: string[];
  error?: string;
}

interface ParsedMeta {
  summary?: string;
  tags?: string[];
  category?: string;
  confidence?: number;
  valid_until?: string | null;
}

interface ParsedContradiction {
  contradicts?: boolean;
  conflicting_ids?: string[];
}

interface ParsedFacts {
  facts?: string[];
}

interface ExtractedMeta {
  summary: string;
  tags: string[];
  category: string;
  confidence: number;
  valid_until: string | null;
}

function makeId(): string {
  const now = new Date();
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");

  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-` +
    Math.random().toString(36).slice(2, 8);

  return stamp;
}

function contentHash(text: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(text.slice(0, 512));

  return hasher.digest("hex").slice(0, 32);
}

async function extractMeta(content: string, context?: string): Promise<ExtractedMeta | null> {
  const userPrompt = context
    ? `Context: ${context}\n\nFact to classify: ${content}`
    : content;

  const result = await inference({
    systemPrompt: `You classify a memory fact for a personal AI memory system.
Return ONLY a JSON object with exactly these fields:
{
  "summary": "one sentence, under 60 words",
  "tags": ["3-6 lowercase tags, no spaces"],
  "category": "single-word lowercase slug (e.g. preferences, facts, skills, people, projects, events)",
  "confidence": 0.8,
  "valid_until": null
}
confidence: 0.8+ for established facts, 0.5-0.6 for uncertain or opinions.
valid_until: ISO date string if fact expires (e.g. event date), otherwise null.
Return ONLY the JSON object.`,
    userPrompt,
    task: "classify",
    level: "fast",
    expectJson: true,
    timeout: 20000,
  });

  if (!result.success || !result.parsed) return null;

  /* SAFETY: the classifier prompt fixes this JSON shape. */
  const p = result.parsed as ParsedMeta;
  const confidence = p.confidence ?? 0.7;

  return {
    summary: (p.summary ?? "").slice(0, 500),
    tags: (p.tags ?? []).map(t => t.toLowerCase().slice(0, 40)).slice(0, 8),
    category: (p.category ?? "notes").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || "notes",
    confidence: Math.max(0.1, Math.min(1.0, confidence)),
    valid_until: p.valid_until ?? null,
  };
}

async function checkContradictions(content: string, cellId: string): Promise<string[]> {
  const candidates = recall(content, 3, { active_only: true });

  if (candidates.length === 0) return [];

  const candidateText = candidates
    .map(c => `[${c.id}] ${c.content}`)
    .join("\n");

  const result = await inference({
    systemPrompt: `You detect contradictions between facts in a personal memory system.
A contradiction is when two facts cannot both be true at the same time.
Return ONLY JSON: {"contradicts": false} OR {"contradicts": true, "conflicting_ids": ["id1"]}
Only flag clear, direct contradictions. Complementary or unrelated facts are NOT contradictions.`,
    userPrompt: `New fact: "${content}"\n\nExisting facts:\n${candidateText}`,
    task: "contradict",
    level: "fast",
    expectJson: true,
    timeout: 15000,
  });

  if (!result.success || !result.parsed) return [];

  /* SAFETY: the detector prompt fixes this JSON shape. */
  const p = result.parsed as ParsedContradiction;

  if (!p.contradicts) return [];

  return (p.conflicting_ids ?? []).filter(id => id !== cellId);
}

export async function remember(
  content: string,
  options?: {
    context?: string;
    source_ai?: string;
    valid_until?: string;
  }
): Promise<WriteResult> {
  if (!content?.trim()) {
    return { ok: false, id: "", action: "created", error: "content required" };
  }

  const hash = contentHash(content);
  const existing = getCellByHash(hash);

  if (existing) {
    return { ok: true, id: existing.id, action: "duplicate" };
  }

  const id = makeId();
  const now = new Date().toISOString();
  const sourceAi = options?.source_ai || "user";

  const meta = await extractMeta(content, options?.context);
  const validUntil: string | null = options?.valid_until ?? meta?.valid_until ?? null;

  const conflictingIds = await checkContradictions(content, id);
  const hasContradiction = conflictingIds.length > 0;

  const confidence = hasContradiction
    ? Math.max(0.1, (meta?.confidence ?? 0.7) - 0.2)
    : (meta?.confidence ?? 0.7);

  insertCell({
    id,
    content: content.trim(),
    summary: meta?.summary || null,
    tags: meta ? JSON.stringify(meta.tags) : null,
    category: meta?.category || "notes",
    source_ai: sourceAi,
    confidence,
    valid_from: now.slice(0, 10),
    valid_until: validUntil,
    content_hash: hash,
    embedding: null,
    created_at: now,
    updated_at: now,
  });

  if (hasContradiction) {
    for (const cid of conflictingIds) {
      try {
        insertContradiction(id, cid, `Auto-detected on write: "${content.slice(0, 100)}"`);
      } catch { /* ignore duplicate contradiction rows */ }
    }

    return { ok: true, id, action: "contradiction_flagged", contradiction_ids: conflictingIds };
  }

  return { ok: true, id, action: "created" };
}

export async function extractAndRememberConversation(
  messages: Array<{ role: string; content: string }>,
  sourceAi = "conversation"
): Promise<WriteResult[]> {
  const transcript = messages
    .map(m => `${m.role}: ${m.content}`)
    .join("\n")
    .slice(0, 8000);

  const result = await inference({
    systemPrompt: `Extract discrete, self-contained facts from this conversation that are worth remembering long-term.
Focus on: preferences, decisions, skills learned, people mentioned, commitments made, facts stated.
Ignore: greetings, pleasantries, filler text.
Return ONLY JSON: {"facts": ["fact 1", "fact 2", ...]}
Maximum 10 facts. Each fact should be a complete sentence.`,
    userPrompt: transcript,
    task: "extract",
    level: "fast",
    expectJson: true,
    timeout: 30000,
  });

  if (!result.success || !result.parsed) return [];

  /* SAFETY: the extractor prompt fixes this JSON shape. */
  const p = result.parsed as ParsedFacts;
  const facts = (p.facts ?? []).filter(Boolean).slice(0, 10);

  const results: WriteResult[] = [];

  for (const fact of facts) {
    try {
      const r = await remember(fact, { source_ai: sourceAi });
      results.push(r);
    } catch (e) {
      /* SAFETY: the SQL result matches the declared row type. */
      results.push({ ok: false, id: "", action: "created", error: (e as Error).message });
    }
  }

  return results;
}
