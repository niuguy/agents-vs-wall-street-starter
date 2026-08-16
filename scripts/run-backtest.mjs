import path from "node:path";

import { runBaselineBacktests, summarizeBacktests } from "../src/backtesting/baselines.mjs";
import { buildHistoricalDataset } from "../src/backtesting/historical-labels.mjs";
import { writeBacktestArtifacts } from "../src/backtesting/report.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";

if (process.argv.includes("--compare-models")) {
  throw new Error("Model comparison is not available until the forecasting-model checkpoint");
}
const checkOnly = process.argv.includes("--check");
const repositoryRoot = path.resolve(import.meta.dirname, "..");
const startedAt = performance.now();
const inventory = await buildDocumentInventory({ repositoryRoot });
const documentStore = new DocumentStore({ inventory, repositoryRoot });
const companies = await loadChallengeCompanies(repositoryRoot);
const dataset = await buildHistoricalDataset({ inventory, documentStore, companies });
const records = runBaselineBacktests(dataset);
const summary = summarizeBacktests(records);

if (records.length === 0 || records.some((record) => !Number.isFinite(record.forecast))) {
  throw new Error("Baseline backtests did not produce finite observations");
}
if (!checkOnly) {
  await writeBacktestArtifacts(
    { dataset, records, summary },
    path.join(repositoryRoot, "backtests", "generated"),
  );
}

for (const item of dataset.coverage) console.log(`${item.metricId}: ${item.count} labels (${item.status})`);
for (const item of summary) {
  console.log(
    `${item.methodId}: ${item.observations} observations, proxy score ${item.meanProxyRelativeScore.toFixed(3)}`,
  );
}
console.log(
  `PASS leakage-safe backtests: ${records.length} forecasts in ${Math.round(performance.now() - startedAt)} ms${checkOnly ? " (check only)" : ""}`,
);
