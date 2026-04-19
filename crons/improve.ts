import { ensureTables } from "../db";
import { runImprovementCycle } from "../lib/improve";

ensureTables();

console.log("[memBEE improve] Starting weekly improvement cycle...");

try {
  const report = await runImprovementCycle();
  console.log("[memBEE improve] Cycle complete:");
  console.log(`  Cells: ${report.cells_before} -> ${report.cells_after} (culled ${report.cells_culled})`);
  console.log(`  Confidence decayed: ${report.confidence_decayed}`);
  console.log(`  Significance promoted: ${report.significance_promoted}`);
  console.log(`  Contradictions resolved: ${report.contradictions_resolved}`);
  console.log(`  Summary: ${report.summary}`);
  process.exit(0);
} catch (e) {
  console.error("[memBEE improve] ERROR:", e);
  process.exit(1);
}
