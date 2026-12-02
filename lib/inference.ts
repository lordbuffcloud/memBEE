/* ⬡ CK42X · ck42x.com
 * inference: pluggable LLM call with a no-LLM fallback.
 * gold on black. sting once.
 */

/* WHY: memory write-path reasoning must not require the author's PAI install.
 * Provider order: MEMBEE_INFERENCE_CMD, then OpenAI-compatible HTTP, then heuristics.
 * SAFETY: the CLI route runs on the same machine; only base_url leaves the host.
 */

export type InferenceTask = "classify" | "contradict" | "extract" | "summarize";

export interface InferenceRequest {
  systemPrompt: string;
  userPrompt: string;
  task: InferenceTask;
  /** Prompt-detail hint; only forwarded as temperature on the HTTP route. */
  level?: "fast" | "deep";
  /** Parse the reply as JSON into `parsed`; a parse miss leaves it undefined. */
  expectJson?: boolean;
  /** Milliseconds. Defaults to 20s. */
  timeout?: number;
}

interface LlmHeaders {
  [key: string]: string;
  "content-type": string;
}

export interface InferenceResult {
  success: boolean;
  text: string | null;
  parsed?: unknown;
  provider: "cmd" | "http" | "heuristic";
  error?: string;
}

const DEFAULT_TIMEOUT_MS = Number(process.env.MEMBEE_INFERENCE_TIMEOUT_MS) || 20_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms)),
  ]);
}

function limitMs(req: InferenceRequest): number {
  return Math.max(req.timeout ?? 0, DEFAULT_TIMEOUT_MS);
}

function buildPrompt(req: InferenceRequest): string {
  return `${req.systemPrompt}\n\n${req.userPrompt}`;
}

/** Runs MEMBEE_INFERENCE_CMD with the prompt on stdin, prints reply on stdout. */
async function runCommand(req: InferenceRequest): Promise<InferenceResult> {
  const cmd = process.env.MEMBEE_INFERENCE_CMD;

  if (!cmd) throw new Error("MEMBEE_INFERENCE_CMD unset");

  const proc = Bun.spawn(["sh", "-c", cmd], {
    stdin: new TextEncoder().encode(buildPrompt(req)),
    stdout: "pipe",
    stderr: "pipe",
  });

  const code = await withTimeout(proc.exited, limitMs(req));
  const text = (await new Response(proc.stdout).text()).trim();

  if (code !== 0) {
    const err = (await new Response(proc.stderr).text()).trim();
    throw new Error(`inference command exited ${code}: ${err.slice(0, 200)}`);
  }

  if (!text) throw new Error("inference command returned empty output");

  return { success: true, text, provider: "cmd" };
}

/** Calls an OpenAI-compatible /chat/completions endpoint. Ollama, LM Studio, OpenRouter, OpenAI. */
async function runHttp(req: InferenceRequest): Promise<InferenceResult> {
  const base = process.env.MEMBEE_LLM_BASE_URL?.replace(/\/$/, "");

  if (!base) throw new Error("MEMBEE_LLM_BASE_URL unset");

  const model = process.env.MEMBEE_LLM_MODEL || "llama3.1";
  const key = process.env.MEMBEE_LLM_API_KEY;
  const headers: LlmHeaders = { "content-type": "application/json" };

  if (key) headers.authorization = `Bearer ${key}`;

  const res = await withTimeout(
    fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: req.level === "deep" ? 0.4 : 0.1,
        messages: [
          { role: "system", content: req.systemPrompt },
          { role: "user", content: req.userPrompt },
        ],
      }),
    }),
    limitMs(req),
  );

  if (!res.ok) throw new Error(`LLM endpoint returned ${res.status}`);
  /* SAFETY: the OpenAI chat shape is the contract this endpoint was configured for. */
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content?.trim();

  if (!text) throw new Error("LLM endpoint returned no content");

  return { success: true, text, provider: "http" };
}

const STOP_WORDS = new Set(
  "the a an and or but if then than that this these those is are was were be been being to of in on at for with from by as it its into about over under after before".split(
    " ",
  ),
);

function keywords(text: string, limit: number): string[] {
  const counts = new Map<string, number>();

  for (const raw of text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? []) {
    if (STOP_WORDS.has(raw)) continue;
    counts.set(raw, (counts.get(raw) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([word]) => word);
}

/** Deterministic answers so write-path storage still works with no model attached. */
function heuristic(req: InferenceRequest): string {
  if (req.task === "contradict") return JSON.stringify({ contradicts: false });

  if (req.task === "summarize") return "Improvement cycle completed.";

  if (req.task === "extract") {
    const facts = req.userPrompt
      .split(/\n+/)
      .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
      .filter((line) => line.length > 20);

    return JSON.stringify({ facts: facts.slice(0, 10) });
  }

  const sentence = req.userPrompt.trim().split(/(?<=[.!?])\s/)[0] ?? req.userPrompt;

  return JSON.stringify({
    summary: sentence.split(/\s+/).slice(0, 30).join(" ").slice(0, 200),
    tags: keywords(req.userPrompt, 4),
    category: "notes",
    confidence: 0.6,
    valid_until: null,
  });
}

function parseJson(result: InferenceResult, req: InferenceRequest): InferenceResult {
  if (!req.expectJson || !result.text) return result;
  const start = result.text.search(/[[{]/);

  if (start === -1) return result;

  try {
    result.parsed = JSON.parse(result.text.slice(start));
  } catch {
    /* leave parsed undefined; callers already tolerate a null parse */
  }

  return result;
}

/** Resolves through the configured provider, degrading to heuristics instead of failing the write. */
export async function inference(req: InferenceRequest): Promise<InferenceResult> {
  for (const route of [runCommand, runHttp]) {
    try {
      return parseJson(await route(req), req);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      /* MEMBEE_DEBUG surfaces why a configured provider was skipped. */
      if (process.env.MEMBEE_DEBUG) console.error(`inference ${route.name}:`, message);
    }
  }

  return parseJson({ success: true, text: heuristic(req), provider: "heuristic" }, req);
}
