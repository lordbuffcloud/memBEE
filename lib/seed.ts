/* ⬡ CK42X · ck42x.com
 * seed: fills an empty serverless hive so the preview dashboard is not blank.
 */

import { countCells, insertCell } from "../db";

const SEEDS = [
  "Cris retired from the Air Force and is moving to Pennsylvania to be near his daughter.",
  "Cris prefers Bun over Node for new tooling and names new things after insects.",
  "memBEE keeps one SQLite file per hive and exposes it over MCP as hiveMIND.",
  "Cris wants no em dashes in any file he ships.",
];

/* WHY: /tmp is wiped on cold start, so a preview with zero cells reseeds itself. */
export function seedIfEmpty() {
  if (countCells().total > 0) return;

  const now = new Date().toISOString();

  for (const content of SEEDS) {
    insertCell({
      id: `${now.slice(0, 10).replace(/-/g, "")}-${Math.random().toString(36).slice(2, 8)}`,
      content,
      summary: content,
      tags: JSON.stringify(["seed"]),
      category: "notes",
      source_ai: "seed",
      confidence: 0.7,
      valid_from: now.slice(0, 10),
      valid_until: null,
      content_hash: null,
      embedding: null,
      created_at: now,
      updated_at: now,
    });
  }
}
