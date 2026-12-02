import { Hono, type Context } from "hono";
import { ensureTables, countCells, getAvgConfidence, getPendingContradictions, getCells, getContradictions, exportAllCells, resolveContradiction } from "./db";
import { recall } from "./lib/recall";
import { remember, extractAndRememberConversation } from "./lib/write";
import pkg from "./package.json";
import { seedIfEmpty } from "./lib/seed";

ensureTables();

if (process.env.VERCEL) seedIfEmpty();

const app = new Hono();

// ── Body parsing ──────────────────────────────────────────────────────────

interface MemoryBody {
  content?: string;
  context?: string;
  source_ai?: string;
  valid_until?: string;
}

interface ConversationBody {
  messages?: { role: string; content: string }[];
  source_ai?: string;
}

interface ImportItem {
  content?: string;
  source_ai?: string;
  valid_until?: string;
}

async function readBody<T>(c: Context): Promise<T | null> {
  try {
    /* SAFETY: the caller names the body shape it wants; every field is optional and read defensively. */
    return (await c.req.json()) as T;
  } catch {
    return null;
  }
}

/* WHY: import items are either a bare fact string or an object carrying one. */
function isImportItem(value: string | ImportItem): value is ImportItem {
  return "content" in Object(value);
}

// ── Health ────────────────────────────────────────────────────────────────

app.get("/", (c) => c.redirect("/dashboard"));

app.get("/api/health", (c) =>
  c.json({ ok: true, name: "memBEE", version: pkg.version, port: Number(process.env.PORT) || 8082 })
);

/* WHY: minimal POST probe; isolates the transport from the write path. */
app.post("/api/echo", async (c) => {
  const body = await readBody<{ ping?: string }>(c);

  return c.json({ ok: true, ping: body?.ping ?? null });
});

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
  const body = await readBody<MemoryBody>(c);

  if (!body) return c.json({ error: "invalid JSON" }, 400);

  const content = body.content?.trim() ?? "";

  if (!content) return c.json({ error: "content required" }, 400);

  const result = await remember(content, {
    context: body.context,
    source_ai: body.source_ai || "api",
    valid_until: body.valid_until,
  });

  return c.json(result);
});

// ── Conversation Intake ───────────────────────────────────────────────────

app.post("/api/intake/conversation", async (c) => {
  const body = await readBody<ConversationBody>(c);

  if (!body) return c.json({ error: "invalid JSON" }, 400);

  const messages = body.messages ?? [];

  if (!Array.isArray(messages) || messages.length === 0) {
    return c.json({ error: "messages array required" }, 400);
  }

  const source_ai = body.source_ai || "conversation";
  const results = await extractAndRememberConversation(messages, source_ai);

  return c.json({ count: results.length, results });
});

// ── Bulk Import ───────────────────────────────────────────────────────────

app.post("/api/intake/import", async (c) => {
  const body = await readBody<ImportItem[] | { facts?: (string | ImportItem)[] }>(c);

  if (!body) return c.json({ error: "invalid JSON" }, 400);

  const items = Array.isArray(body) ? body : body.facts;

  if (!Array.isArray(items)) return c.json({ error: "expected array or {facts: []}" }, 400);

  const results = [];

  for (const item of items.slice(0, 200)) {
    const entry: ImportItem = isImportItem(item) ? item : { content: item };
    const content = entry.content?.trim() ?? "";

    if (!content) continue;

    try {
      const r = await remember(content, {
        source_ai: entry.source_ai || "import",
        valid_until: entry.valid_until,
      });

      results.push(r);
    } catch (e) {
      results.push({ ok: false, error: e instanceof Error ? e.message : String(e) });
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
  const body = await readBody<{ resolution?: string }>(c);

  const resolution = body?.resolution || "resolved";
  resolveContradiction(id, resolution);

  return c.json({ ok: true, id, resolution });
});

// ── Dashboard UI ──────────────────────────────────────────────────────────

/* WHY: a hosted copy needs to say what it is and that it forgets, or it reads as a broken product. */
const DEMO_BANNER = process.env.VERCEL
  ? `<div class="banner">
  <strong>Live preview.</strong> This is memBEE running on a real serverless function with a real SQLite hive.
  The filesystem is wiped on cold start, so what you store here is temporary. Store a fact, then search it,
  then store a contradicting one and watch the write path flag it.
  <a href="https://github.com/lordbuffcloud/memBEE">Install your own</a> or
  <a href="https://www.ck42x.com/membee">read the product page</a>.
</div>`
  : "";

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>memBEE | hiveMIND Dashboard</title>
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
  .banner { background: #2a2000; border-bottom: 1px solid #4a3800; color: #e8d9a8; font-size: 0.85rem; line-height: 1.5; padding: 0.85rem 2rem; }
  .banner a { color: #f5a623; }
  .empty { color: #777; font-size: 0.85rem; padding: 1rem 0; }
  .tag { display: inline-block; background: #2a2000; color: #f5a623; border-radius: 4px; padding: 0.1rem 0.4rem; font-size: 0.7rem; margin-right: 0.25rem; }
</style>
</head>
<body>
<header>
  <h1>memBEE</h1>
  <span>hiveMIND Dashboard</span>
</header>
${DEMO_BANNER}

<div class="grid" id="stats">
  <div class="stat"><div class="val" id="s-active">...</div><div class="lbl" id="l-active">Active Cells</div></div>
  <div class="stat"><div class="val" id="s-total">...</div><div class="lbl" id="l-total">Total Cells</div></div>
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
  <div class="results" id="results"><div class="empty">Loading hive...</div></div>
</div>

<script>
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }

async function loadStats() {
  const r = await fetch('/api/status').then(r => r.json());
  document.getElementById('s-active').textContent = r.active_cells;
  document.getElementById('s-total').textContent = r.total_cells;
  document.getElementById('s-conf').textContent = (r.avg_confidence || 0).toFixed(2);
  document.getElementById('s-contra').textContent = r.pending_contradictions;
  document.getElementById('l-active').textContent = r.active_cells === 1 ? 'Active Cell' : 'Active Cells';
  document.getElementById('l-total').textContent = r.total_cells === 1 ? 'Total Cell' : 'Total Cells';
}

function renderCells(cells) {
  const el = document.getElementById('results');
  if (!cells.length) { el.innerHTML = '<div class="empty">Nothing in the hive yet. Store a fact above.</div>'; return; }
  el.innerHTML = cells.map(c => '<div class="cell"><div class="content">' + esc(c.content) + '</div><div class="meta"><span class="conf">' + c.confidence + '</span><span>' + esc(c.source_ai) + '</span><span>' + esc(c.created_at) + '</span></div></div>').join('');
}

async function loadRecent() {
  const data = await fetch('/api/cells?limit=10').then(r => r.json());
  renderCells(data.cells || []);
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
    if (r.ok && r.action !== 'duplicate') { document.getElementById('mem-input').value = ''; loadStats().then(loadRecent); }
  } catch (e) { resultEl.textContent = 'Error: ' + e.message; }
}

loadStats().then(loadRecent);
</script>
</body>
</html>`;

app.get("/dashboard", (c) => c.html(DASHBOARD_HTML));

app.get("/dashboard/", (c) => c.redirect("/dashboard", 301));

/* WHY: a bare 500 hides the cause; the message is not a secret in a personal hive. */
app.onError((err, c) => c.json({ error: err.message }, 500));

/* WHY: the Hono app is runtime-agnostic; only the entry file decides where it runs.
 * The default export also lets Vercel mount app.ts directly if it treats it as a function.
 */
export { app };

export default { fetch: app.fetch };
