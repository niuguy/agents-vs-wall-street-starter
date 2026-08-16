import path from "node:path";
import { pathToFileURL } from "node:url";

import { buildDocumentInventory } from "../src/data/document-inventory.mjs";

const EXPECTED = Object.freeze({
  documentCount: 1_139,
  byCompany: Object.freeze({ ADI: 271, DE: 310, HD: 319, "LSE:HAS": 239 }),
  byType: Object.freeze({ CALL_TRANSCRIPT: 538, FILING: 507, SLIDE: 94 }),
});

export function validateInventorySummary(summary) {
  const errors = [];
  if (summary.documentCount !== EXPECTED.documentCount) {
    errors.push(`expected ${EXPECTED.documentCount} documents, found ${summary.documentCount}`);
  }
  for (const [ticker, count] of Object.entries(EXPECTED.byCompany)) {
    if (summary.byCompany[ticker] !== count) {
      errors.push(`expected ${count} ${ticker} documents, found ${summary.byCompany[ticker] ?? 0}`);
    }
  }
  for (const [documentType, count] of Object.entries(EXPECTED.byType)) {
    if (summary.byType[documentType] !== count) {
      errors.push(
        `expected ${count} ${documentType} documents, found ${summary.byType[documentType] ?? 0}`,
      );
    }
  }
  return errors;
}

async function main() {
  const startedAt = performance.now();
  try {
    const inventory = await buildDocumentInventory();
    const summary = inventory.summary();
    const errors = validateInventorySummary(summary);
    if (errors.length > 0) throw new Error(errors.join("; "));

    const elapsedMilliseconds = Math.round(performance.now() - startedAt);
    const output = { ...summary, elapsedMilliseconds };
    if (process.argv.includes("--json")) console.log(JSON.stringify(output, null, 2));
    else {
      console.log(
        `PASS inventory: ${summary.documentCount} documents in ${summary.eventGroupCount} event groups (${elapsedMilliseconds} ms)`,
      );
      console.log(`Companies: ${JSON.stringify(summary.byCompany)}`);
      console.log(`Types: ${JSON.stringify(summary.byType)}`);
    }
  } catch (error) {
    console.error(`FAIL inventory: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
