import { Hono } from "hono";
import { serve } from "bun";
import { ensureTables, countCells, getAvgConfidence, getPendingContradictions, getCells, getContradictions, exportAllCells, resolveContradiction } from "./db";
import { recall } from "./lib/recall";
import { remember, extractAndRememberConversation } from "./lib/write";

ensureTables();

const app = new Hono();
const PORT = Number(process.env.MEMBEE_PORT) || 8082;

// ── Health ────────────────────────────────────────────────────────────────

app.get("/", (c) => c.redirect("/dashboard"));

app.get("/api/health", (c) =>
  c.json({ ok: true, name: "memBEE", version: "0.1.0", port: PORT })
);

// ── Status ────────────────────────────────────────────────────────────────

app.get("/api/status", (c) => {
  const { total, active } = countCells();
  return c.json({
    total_cells: total,
    active_cells: active,
    avg_confidence: getAvgConfidence(),
    pending_contradictions: getPendingContradictions(),
  });
});

// ── Recall ────────────────────────────────────────────────────────────────

app.get("/api/recall", (c) => {
  const q = c.req.query("q") || "";
  const limit = Math.min(50, Number(c.req.query("limit")) || 10);
  const category = c.req.query("category") || undefined;
  const min_confidence = c.req.query("min_confidence") ? Number(c.req.query("min_confidence")) : undefined;

  if (!q) return c.json({ error: "q is required" }, 400);

  const results = recall(q, limit, { category, min_confidence, active_only: true });
  return c.json({ count: results.length, cells: results });
});

// ── Memory Write ──────────────────────────────────────────────────────────

app.post("/api/intake/memory", async (c) => {
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid JSON" }, 400); }

  const content = String(body.content || "").trim();
  if (!content) return c.json({ error: "content required" }, 400);

  const result = await remember(content, {
    context: body.context ? String(body.context) : undefined,
    source_ai: body.source_ai ? String(body.source_ai) : "api",
    valid_until: body.valid_until ? String(body.valid_until) : undefined,
  });
  return c.json(result);
});

// ── Conversation Intake ───────────────────────────────────────────────────

app.post("/api/intake/conversation", async (c) => {
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid JSON" }, 400); }

  const messages = body.messages as Array<{ role: string; content: string }>;
  if (!Array.isArray(messages) || messages.length === 0) {
    return c.json({ error: "messages array required" }, 400);
  }

  const source_ai = body.source_ai ? String(body.source_ai) : "conversation";
  const results = await extractAndRememberConversation(messages, source_ai);
  return c.json({ count: results.length, results });
});

// ── Bulk Import ───────────────────────────────────────────────────────────

app.post("/api/intake/import", async (c) => {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "invalid JSON" }, 400); }

  const items = Array.isArray(body) ? body : (body as Record<string, unknown>).facts;
  if (!Array.isArray(items)) return c.json({ error: "expected array or {facts: []}" }, 400);

  const results = [];
  for (const item of items.slice(0, 200)) {
    const content = typeof item === "string" ? item : String((item as Record<string, unknown>).content || "");
    if (!content.trim()) continue;
    try {
      const r = await remember(content, {
        source_ai: typeof item === "object" ? String((item as Record<string, unknown>).source_ai || "import") : "import",
        valid_until: typeof item === "object" ? (item as Record<string, unknown>).valid_until as string | undefined : undefined,
      });
      results.push(r);
    } catch (e) {
      results.push({ ok: false, error: (e as Error).message });
    }
  }
  return c.json({ count: results.length, results });
});

// ── Export ────────────────────────────────────────────────────────────────

app.get("/api/export", (c) => {
  const cells = exportAllCells();
  return c.json(cells);
});

// ── Cells CRUD ────────────────────────────────────────────────────────────

app.get("/api/cells", (c) => {
  const limit = Math.min(100, Number(c.req.query("limit")) || 20);
  const offset = Number(c.req.query("offset")) || 0;
  const cells = getCells(limit, offset, true);
  return c.json({ cells });
});

// ── Contradictions ────────────────────────────────────────────────────────

app.get("/api/contradictions", (c) => {
  const contradictions = getContradictions(false);
  return c.json({ contradictions });
});

app.post("/api/contradictions/:id/resolve", async (c) => {
  const id = Number(c.req.param("id"));
  let body: Record<string, unknown>;
  try { body = await c.req.json(); } catch { body = {}; }
  const resolution = String(body.resolution || "resolved");
  resolveContradiction(id, resolution);
  return c.json({ ok: true, id, resolution });
});

// ── Dashboard UI ──────────────────────────────────────────────────────────

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>memBEE — hiveMIND Dashboard</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: system-ui, sans-serif; background: #0f0f0f; color: #e8e8e8; min-height: 100vh; }
  header { background: #1a1500; border-bottom: 2px solid #f5a623; padding: 1rem 2rem; display: flex; align-items: center; gap: 1rem; }
  header h1 { font-size: 1.5rem; color: #f5a623; }
  header span { color: #888; font-size: 0.85rem; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; padding: 2rem; }
  .stat { background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 8px; padding: 1.5rem; text-align: center; }
  .stat .val { font-size: 2.5rem; font-weight: bold; color: #f5a623; }
  .stat .lbl { font-size: 0.8rem; color: #888; margin-top: 0.25rem; text-transform: uppercase; letter-spacing: 0.05em; }
  .section { padding: 0 2rem; margin-top: 1rem; }
  .section h2 { font-size: 1rem; color: #f5a623; margin-bottom: 1rem; }
  .search-bar { display: flex; gap: 0.5rem; margin-bottom: 1.5rem; }
  .search-bar input { flex: 1; background: #1a1a1a; border: 1px solid #333; color: #e8e8e8; padding: 0.5rem 1rem; border-radius: 6px; font-size: 0.9rem; }
  .search-bar button { background: #f5a623; color: #000; border: none; padding: 0.5rem 1.2rem; border-radius: 6px; cursor: pointer; font-weight: bold; }
  .results { display: flex; flex-direction: column; gap: 0.5rem; }
  .cell { background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 6px; padding: 1rem; }
  .cell .content { font-size: 0.9rem; }
  .cell .meta { font-size: 0.75rem; color: #666; margin-top: 0.4rem; display: flex; gap: 1rem; }
  .cell .conf { color: #f5a623; }
  .remember-form { background: #1a1a1a; border: 1px solid #2a2a2a; border-radius: 8px; padding: 1.5rem; margin: 0 2rem 2rem; }
  .remember-form textarea { width: 100%; background: #111; border: 1px solid #333; color: #e8e8e8; padding: 0.75rem; border-radius: 6px; font-size: 0.9rem; min-height: 80px; resize: vertical; font-family: inherit; }
  .remember-form button { margin-top: 0.5rem; background: #f5a623; color: #000; border: none; padding: 0.5rem 1.5rem; border-radius: 6px; cursor: pointer; font-weight: bold; }
  .remember-form .result { margin-top: 0.5rem; font-size: 0.8rem; color: #888; }
  .tag { display: inline-block; background: #2a2000; color: #f5a623; border-radius: 4px; padding: 0.1rem 0.4rem; font-size: 0.7rem; margin-right: 0.25rem; }
</style>
</head>
<body>
<header>
  <h1>memBEE</h1>
  <span>hiveMIND Dashboard</span>
</header>

<div class="grid" id="stats">
  <div class="stat"><div class="val" id="s-active">...</div><div class="lbl">Active Cells</div></div>
  <div class="stat"><div class="val" id="s-total">...</div><div class="lbl">Total Cells</div></div>
  <div class="stat"><div class="val" id="s-conf">...</div><div class="lbl">Avg Confidence</div></div>
  <div class="stat"><div class="val" id="s-contra">...</div><div class="lbl">Pending Contradictions</div></div>
</div>

<div class="section">
  <h2>Remember</h2>
</div>
<div class="remember-form">
  <textarea id="mem-input" placeholder="Enter a fact or memory to store..."></textarea>
  <button onclick="submitMemory()">Store in Hive</button>
  <div class="result" id="mem-result"></div>
</div>

<div class="section">
  <h2>Recall</h2>
  <div class="search-bar">
    <input id="search" type="text" placeholder="Search memories..." onkeydown="if(event.key==='Enter')doSearch()">
    <button onclick="doSearch()">Search</button>
  </div>
  <div class="results" id="results"></div>
</div>

<script>
async function loadStats() {
  const r = await fetch('/api/status').then(r => r.json());
  document.getElementById('s-active').textContent = r.active_cells;
  document.getElementById('s-total').textContent = r.total_cells;
  document.getElementById('s-conf').textContent = (r.avg_confidence || 0).toFixed(2);
  document.getElementById('s-contra').textContent = r.pending_contradictions;
}

async function doSearch() {
  const q = document.getElementById('search').value.trim();
  if (!q) return;
  const data = await fetch('/api/recall?q=' + encodeURIComponent(q) + '&limit=20').then(r => r.json());
  const el = document.getElementById('results');
  if (!data.cells?.length) { el.innerHTML = '<div class="cell"><div class="content">No results found.</div></div>'; return; }
  el.innerHTML = data.cells.map(c => {
    const tags = c.tags ? (Array.isArray(c.tags) ? c.tags : JSON.parse(c.tags || '[]')) : [];
    return '<div class="cell">' +
      '<div class="content">' + c.content + '</div>' +
      '<div class="meta">' +
        '<span class="conf">conf: ' + (c.confidence || 0).toFixed(2) + '</span>' +
        '<span>' + (c.category || '') + '</span>' +
        '<span>' + c.source_ai + '</span>' +
        '<span>' + tags.map(t => '<span class="tag">' + t + '</span>').join('') + '</span>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function submitMemory() {
  const content = document.getElementById('mem-input').value.trim();
  if (!content) return;
  const resultEl = document.getElementById('mem-result');
  resultEl.textContent = 'Storing...';
  try {
    const r = await fetch('/api/intake/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, source_ai: 'dashboard' }),
    }).then(r => r.json());
    resultEl.textContent = r.ok
      ? (r.action === 'duplicate' ? 'Already stored (' + r.id + ')' : 'Stored: ' + r.id + (r.action === 'contradiction_flagged' ? ' [contradiction flagged]' : ''))
      : 'Error: ' + r.error;
    if (r.ok && r.action !== 'duplicate') { document.getElementById('mem-input').value = ''; loadStats(); }
  } catch (e) { resultEl.textContent = 'Error: ' + e.message; }
}

loadStats();
</script>
</body>
</html>`;

app.get("/dashboard", (c) => c.html(DASHBOARD_HTML));
app.get("/dashboard/", (c) => c.redirect("/dashboard", 301));

// ── Start ─────────────────────────────────────────────────────────────────

console.log(`memBEE listening on http://localhost:${PORT}`);
serve({ fetch: app.fetch, port: PORT });
