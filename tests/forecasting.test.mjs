import assert from "node:assert/strict";
import test from "node:test";

import { runBaselineBacktests } from "../src/backtesting/baselines.mjs";
import { buildHistoricalDataset } from "../src/backtesting/historical-labels.mjs";
import { METRIC_CATALOG } from "../src/config/metric-catalog.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { validateContract } from "../src/domain/contracts.mjs";
import { assertEvidenceBundle, extractEvidenceBundle } from "../src/evidence/extract-evidence.mjs";
import { buildChallengeForecasts } from "../src/forecasting/forecast-models.mjs";
import { evaluateRecipe } from "../src/forecasting/recipe-engine.mjs";
import {
  runCandidateModelBacktests,
  selectForecastMethods,
  selectedBacktestPortfolio,
} from "../src/forecasting/model-comparison.mjs";
import { runForecastGates } from "../src/validation/forecast-gates.mjs";

const AS_OF = "2026-08-14";
let contextPromise;

async function context() {
  contextPromise ??= (async () => {
    const inventory = await buildDocumentInventory();
    const documentStore = new DocumentStore({ inventory });
    const companies = await loadChallengeCompanies();
    const [dataset, evidenceResults] = await Promise.all([
      buildHistoricalDataset({ inventory, documentStore, companies }),
      Promise.all(companies.map(async (company) => {
        const eventBundle = await buildEventBundle({ company, asOf: AS_OF, inventory, documentStore });
        return assertEvidenceBundle(
          await extractEvidenceBundle({ company, bundle: eventBundle, documentStore, inventory }),
        );
      })),
    ]);
    const baselineRecords = runBaselineBacktests(dataset);
    const candidateRecords = runCandidateModelBacktests(dataset);
    const selections = selectForecastMethods({ baselineRecords, candidateRecords });
    const portfolio = selectedBacktestPortfolio({ baselineRecords, candidateRecords, selections });
    const args = {
      companies,
      evidenceResults,
      dataset,
      selections,
      backtestRecords: [...baselineRecords, ...candidateRecords],
      asOf: AS_OF,
    };
    return { ...args, inventory, baselineRecords, candidateRecords, portfolio, bundle: buildChallengeForecasts(args) };
  })();
  return contextPromise;
}

test("model selection improves the aggregate matched walk-forward proxy", async () => {
  const { portfolio, selections } = await context();
  assert.ok(portfolio.meanProxyRelativeScore < portfolio.previousActualMeanProxyRelativeScore);
  assert.equal(selections.length, 12);
  assert.ok(
    selections
      .filter((item) => item.selectedMethodId !== "PREVIOUS_ACTUAL")
      .every((item) => item.observations >= 2),
  );
});

test("all 12 current forecasts are finite, typed, cited and deterministic", async () => {
  const values = await context();
  const { bundle } = values;
  assert.equal(bundle.forecasts.length, 12);
  assert.deepEqual(
    new Set(bundle.forecasts.map((forecast) => forecast.metricId)),
    new Set(METRIC_CATALOG.map((metric) => metric.id)),
  );
  for (const forecast of bundle.forecasts) {
    const metric = METRIC_CATALOG.find((item) => item.id === forecast.metricId);
    assert.deepEqual(validateContract("Forecast", forecast), []);
    assert.equal(forecast.unit, metric.unit);
    assert.ok(Number.isFinite(forecast.pointEstimate));
    assert.ok(forecast.evidenceIds.length > 0);
    assert.ok(forecast.calculationTrace.length > 0);
    assert.equal(
      Number(evaluateRecipe(forecast.recipeId, forecast.recipeInputs).pointEstimate.toFixed(8)),
      Number(forecast.pointEstimate.toFixed(8)),
      `${forecast.metricId} must be calculated by its declared deterministic recipe`,
    );
    assert.ok(forecast.interval.low <= forecast.pointEstimate);
    assert.ok(forecast.pointEstimate <= forecast.interval.high);
    for (const sensitivity of forecast.sensitivityDrivers) {
      assert.ok(sensitivity.downsideEstimate <= forecast.pointEstimate, forecast.metricId);
      assert.equal(sensitivity.baseEstimate, forecast.pointEstimate, forecast.metricId);
      assert.ok(sensitivity.upsideEstimate >= forecast.pointEstimate, forecast.metricId);
    }
  }
  assert.deepEqual(buildChallengeForecasts(values), bundle);
});

test("management ranges and one-time Deere adjustments are applied explicitly", async () => {
  const { bundle } = await context();
  const forecast = (metricId) => bundle.forecasts.find((item) => item.metricId === metricId);
  assert.deepEqual(
    [forecast("ADI.revenue").pointEstimate, forecast("ADI.revenue").interval],
    [3_900, { low: 3_800, high: 4_000 }],
  );
  assert.deepEqual(
    [forecast("ADI.adjusted_diluted_eps").pointEstimate, forecast("ADI.adjusted_diluted_eps").interval],
    [3.3, { low: 3.15, high: 3.45 }],
  );
  assert.equal(forecast("ADI.adjusted_gross_margin").pointEstimate, 72.5);
  assert.equal(forecast("HAS.pre_exceptional_operating_profit").pointEstimate, 46);
  assert.match(forecast("DE.diluted_eps").calculationTrace[0], /272/);
  assert.match(forecast("DE.diluted_eps").calculationTrace[0], /270\.8/);
});

test("assumptions retain rationale and source evidence", async () => {
  const { bundle } = await context();
  assert.equal(bundle.assumptions.length, 12);
  for (const assumption of bundle.assumptions) {
    assert.deepEqual(validateContract("Assumption", assumption), []);
    assert.ok(assumption.sourceEvidenceIds.length > 0);
    assert.ok(assumption.rationale.length > 0);
  }
});

test("every forecast passes structural, bias and declared-offline freshness gates", async () => {
  const { bundle, companies, inventory } = await context();
  const gates = await runForecastGates({ bundle, companies, inventory, asOf: AS_OF });
  assert.equal(gates.status, "PASS");
  assert.equal(gates.challenges.length, 12);
  assert.equal(gates.validationResults.length, 68);
  assert.equal(gates.validationResults.filter((item) => item.status === "WARN").length, 4);
  assert.ok(gates.validationResults.filter((item) => item.scopeType === "FORECAST").every((item) => item.status === "PASS"));
});
