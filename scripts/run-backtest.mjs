import path from "node:path";

import { runBaselineBacktests, summarizeBacktests } from "../src/backtesting/baselines.mjs";
import { buildHistoricalDataset } from "../src/backtesting/historical-labels.mjs";
import { writeBacktestArtifacts } from "../src/backtesting/report.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { writeModelComparison } from "../src/forecasting/forecast-report.mjs";
import {
  runCandidateModelBacktests,
  selectForecastMethods,
  selectedBacktestPortfolio,
} from "../src/forecasting/model-comparison.mjs";

const compareModels = process.argv.includes("--compare-models");
const checkOnly = process.argv.includes("--check");
const repositoryRoot = path.resolve(import.meta.dirname, "..");
const startedAt = performance.now();
const inventory = await buildDocumentInventory({ repositoryRoot });
const documentStore = new DocumentStore({ inventory, repositoryRoot });
const companies = await loadChallengeCompanies(repositoryRoot);
const dataset = await buildHistoricalDataset({ inventory, documentStore, companies });
const records = runBaselineBacktests(dataset);
const summary = summarizeBacktests(records);
const candidateRecords = compareModels ? runCandidateModelBacktests(dataset) : [];
const selections = compareModels
  ? selectForecastMethods({ baselineRecords: records, candidateRecords })
  : [];
const portfolio = compareModels
  ? selectedBacktestPortfolio({ baselineRecords: records, candidateRecords, selections })
  : null;

if (records.length === 0 || records.some((record) => !Number.isFinite(record.forecast))) {
  throw new Error("Baseline backtests did not produce finite observations");
}
if (!checkOnly) {
  await writeBacktestArtifacts(
    { dataset, records, summary },
    path.join(repositoryRoot, "backtests", "generated"),
  );
  if (compareModels) {
    await writeModelComparison(
      { selections, portfolio },
      path.join(repositoryRoot, "backtests", "generated"),
    );
  }
}

for (const item of dataset.coverage) console.log(`${item.metricId}: ${item.count} labels (${item.status})`);
for (const item of summary) {
  console.log(
    `${item.methodId}: ${item.observations} observations, proxy score ${item.meanProxyRelativeScore.toFixed(3)}`,
  );
}
if (compareModels) {
  for (const item of selections) {
    console.log(`${item.metricId}: ${item.selectedMethodId} (${item.reason})`);
  }
  if (!(portfolio.meanProxyRelativeScore < portfolio.previousActualMeanProxyRelativeScore)) {
    throw new Error("Selected model portfolio did not improve on previous actual");
  }
  console.log(
    `Selected portfolio: proxy ${portfolio.meanProxyRelativeScore.toFixed(3)} vs ${portfolio.previousActualMeanProxyRelativeScore.toFixed(3)} previous actual`,
  );
}
console.log(
  `PASS leakage-safe backtests: ${records.length} forecasts in ${Math.round(performance.now() - startedAt)} ms${checkOnly ? " (check only)" : ""}`,
);
