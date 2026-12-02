/* ⬡ CK42X · ck42x.com
 * inference.test: provider order and the no-model fallback.
 * gold on black. sting once.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { inference } from "./inference";

const ENV_KEYS = ["MEMBEE_INFERENCE_CMD", "MEMBEE_LLM_BASE_URL", "MEMBEE_LLM_MODEL", "MEMBEE_LLM_API_KEY"] as const;

function clearProviders() {
  for (const key of ENV_KEYS) delete process.env[key];
}

afterEach(clearProviders);

describe("fallback without a model", () => {
  test("classify returns usable metadata", async () => {
    clearProviders();

    const result = await inference({
      systemPrompt: "classify",
      userPrompt: "Cris prefers Bun over Node for new tooling. Written in 2026.",
      task: "classify",
      expectJson: true,
    });

    expect(result.provider).toBe("heuristic");

    /* SAFETY: the heuristic classifier always emits this shape. */
    const parsed = result.parsed as { category: string; confidence: number; tags: string[] };
    expect(parsed.category).toBe("notes");
    expect(parsed.confidence).toBe(0.6);
    expect(parsed.tags.length).toBeGreaterThan(0);
  });

  test("contradict stays quiet instead of guessing", async () => {
    clearProviders();
    const result = await inference({ systemPrompt: "x", userPrompt: "y", task: "contradict", expectJson: true });
    expect(result.parsed).toEqual({ contradicts: false });
  });

  test("extract keeps whole lines and caps at ten", async () => {
    clearProviders();
    const lines = Array.from({ length: 14 }, (_, i) => `- fact number ${i} is long enough to count`).join("\n");
    const result = await inference({ systemPrompt: "x", userPrompt: lines, task: "extract", expectJson: true });
    /* SAFETY: the heuristic extractor always emits a facts array. */
    expect((result.parsed as { facts: string[] }).facts).toHaveLength(10);
  });
});

describe("command provider", () => {
  test("stdin prompt reaches the command and its stdout is returned", async () => {
    clearProviders();
    process.env.MEMBEE_INFERENCE_CMD = "tr a-z A-Z";
    const result = await inference({ systemPrompt: "sys", userPrompt: "payload", task: "summarize" });
    expect(result.provider).toBe("cmd");
    expect(result.text).toContain("PAYLOAD");
  });

  test("a failing command degrades to the fallback", async () => {
    clearProviders();
    process.env.MEMBEE_INFERENCE_CMD = "exit 1";
    const result = await inference({ systemPrompt: "x", userPrompt: "y", task: "summarize" });
    expect(result.provider).toBe("heuristic");
    expect(result.success).toBe(true);
  });
});
