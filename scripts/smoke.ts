/* ⬡ CK42X · ck42x.com
 * smoke: boot a throwaway hive and exercise every public route.
 * gold on black. sting once.
 */

/* WHY: proves a fresh clone serves memory end to end without a model attached.
 * TRAP: uses a temp DB and a random port; touches nothing under data/.
 */

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const dir = mkdtempSync(join(tmpdir(), "membee-smoke-"));
const port = 18000 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${port}`;

const server = Bun.spawn(["bun", "run", "server.ts"], {
  cwd: resolve(import.meta.dir, ".."),
  env: { ...process.env, MEMBEE_PORT: String(port), MEMBEE_DB_PATH: join(dir, "smoke.db") },
  stdout: "pipe",
  stderr: "pipe",
});

let failures = 0;

function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` ${detail}` : ""}`);

  if (!ok) failures++;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${base}${path}`, init);

  /* SAFETY: each caller names the documented route shape it expects. */
  return (await res.json()) as T;
}

interface MemoryPayload {
  content: string;
  source_ai: string;
}

interface ConversationPayload {
  messages: { role: string; content: string }[];
}

function postJson<T>(path: string, payload: MemoryPayload | ConversationPayload): Promise<T> {
  return call<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function waitForHealth(): Promise<boolean> {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const health = await call<{ ok: boolean }>("/api/health");

      if (health.ok) return true;
    } catch {
      /* server still booting */
    }

    await Bun.sleep(100);
  }

  return false;
}

try {
  check("boot", await waitForHealth());

  const health = await call<{ ok: boolean }>("/api/health");
  check("health payload", health.ok === true);

  const stored = await postJson<{ ok: boolean; id: string }>("/api/intake/memory", {
    content: "Cris runs memBEE against a local Ollama model.",
    source_ai: "smoke",
  });

  check("store", stored.ok === true, stored.id);

  const recalled = await call<{ count: number }>("/api/recall?q=ollama");
  check("recall", recalled.count >= 1);

  const status = await call<{ total_cells: number }>("/api/status");
  check("status counts", status.total_cells >= 1);

  const exported = await call<unknown[]>("/api/export");
  check("export", Array.isArray(exported) && exported.length >= 1);

  const dashboard = await (await fetch(`${base}/dashboard`)).text();
  check("dashboard html", dashboard.includes("memBEE"));

  const conv = await postJson<{ results?: unknown[] }>("/api/intake/conversation", {
    messages: [{ role: "user", content: "Cris ships firmware for ESP32 devices and writes at ck42x.com." }],
  });

  check("conversation intake", Array.isArray(conv.results));
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? "smoke: all routes pass" : `smoke: ${failures} failure(s)`);

process.exit(failures === 0 ? 0 : 1);
