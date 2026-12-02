/* ⬡ CK42X · ck42x.com
 * recall.test: sentence queries reach near neighbours, punctuation is inert.
 * gold on black. sting once.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

process.env.MEMBEE_DB_PATH = join(mkdtempSync(join(tmpdir(), "membee-recall-")), "test.db");

delete process.env.MEMBEE_LLM_BASE_URL;

delete process.env.MEMBEE_INFERENCE_CMD;

const { remember } = await import("./write");
const { recall } = await import("./recall");

beforeAll(async () => {
  await remember("Cris lives in Dayton, Ohio.", { source_ai: "test" });
  await remember("Cris ships ESP32 firmware for nyanBOX devices.", { source_ai: "test" });
  await remember("The hive file is SQLite, not Postgres.", { source_ai: "test" });
});

describe("sentence recall", () => {
  test("a full sentence still finds the related older cell", () => {
    const results = recall("Cris lives in Pennsylvania now", 3);
    expect(results.map((r) => r.content)).toContain("Cris lives in Dayton, Ohio.");
  });

  test("FTS operators inside the query do not throw", () => {
    expect(() => recall('sqlite AND "postgres" (file)', 3)).not.toThrow();
    expect(recall('sqlite AND "postgres" (file)', 3).length).toBeGreaterThan(0);
  });

  test("unrelated query stays empty", () => {
    expect(recall("zebra banana", 3)).toHaveLength(0);
  });
});
