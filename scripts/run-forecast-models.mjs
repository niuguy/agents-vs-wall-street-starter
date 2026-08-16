import path from "node:path";

import { runBaselineBacktests } from "../src/backtesting/baselines.mjs";
import { buildHistoricalDataset } from "../src/backtesting/historical-labels.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { assertEvidenceBundle, extractEvidenceBundle } from "../src/evidence/extract-evidence.mjs";
import { buildChallengeForecasts } from "../src/forecasting/forecast-models.mjs";
import { writeForecastArtifacts } from "../src/forecasting/forecast-report.mjs";
import {
  runCandidateModelBacktests,
  selectForecastMethods,
  selectedBacktestPortfolio,
} from "../src/forecasting/model-comparison.mjs";
import { assertForecastGates, runForecastGates } from "../src/validation/forecast-gates.mjs";
import { writeValidationArtifacts } from "../src/validation/validation-report.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const checkOnly = process.argv.includes("--check");
const asOfArgument = process.argv.find((argument) => argument.startsWith("--as-of="));
const asOf = asOfArgument?.slice("--as-of=".length) ?? "2026-08-14";
const startedAt = performance.now();
const inventory = await buildDocumentInventory({ repositoryRoot });
const documentStore = new DocumentStore({ inventory, repositoryRoot });
const companies = await loadChallengeCompanies(repositoryRoot);
const [dataset, evidenceResults] = await Promise.all([
  buildHistoricalDataset({ inventory, documentStore, companies }),
  Promise.all(companies.map(async (company) => {
    const eventBundle = await buildEventBundle({ company, asOf, inventory, documentStore });
    return assertEvidenceBundle(
      await extractEvidenceBundle({ company, bundle: eventBundle, documentStore, inventory }),
    );
  })),
]);
const baselineRecords = runBaselineBacktests(dataset);
const candidateRecords = runCandidateModelBacktests(dataset);
const selections = selectForecastMethods({ baselineRecords, candidateRecords });
const portfolio = selectedBacktestPortfolio({ baselineRecords, candidateRecords, selections });
if (!(portfolio.meanProxyRelativeScore < portfolio.previousActualMeanProxyRelativeScore)) {
  throw new Error("Selected model portfolio did not improve on the previous-actual baseline");
}
const bundle = buildChallengeForecasts({
  companies,
  evidenceResults,
  dataset,
  selections,
  backtestRecords: [...baselineRecords, ...candidateRecords],
  asOf,
});
const gates = assertForecastGates(await runForecastGates({ bundle, companies, inventory, asOf }));
if (bundle.forecasts.length !== 12 || bundle.forecasts.some((forecast) => !Number.isFinite(forecast.pointEstimate))) {
  throw new Error("Forecast model run did not produce 12 finite challenge outputs");
}
if (!checkOnly) {
  const outputDirectory = path.join(repositoryRoot, "research", "forecasts");
  await Promise.all([
    writeForecastArtifacts({ bundle, selections, portfolio }, outputDirectory),
    writeValidationArtifacts(gates, outputDirectory),
  ]);
}
for (const forecast of bundle.forecasts) {
  console.log(`${forecast.metricId}: ${forecast.pointEstimate} ${forecast.unit} (${forecast.methodId})`);
}
console.log(
  `PASS forecast models and gates: 12 outputs, ${gates.validationResults.length} checks, proxy ${portfolio.meanProxyRelativeScore.toFixed(3)} vs ${portfolio.previousActualMeanProxyRelativeScore.toFixed(3)} baseline in ${Math.round(performance.now() - startedAt)} ms${checkOnly ? " (check only)" : ""}`,
);
