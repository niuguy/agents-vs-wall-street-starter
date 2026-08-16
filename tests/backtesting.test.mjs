import assert from "node:assert/strict";
import test from "node:test";

import { runBaselineBacktests, summarizeBacktests } from "../src/backtesting/baselines.mjs";
import { buildHistoricalDataset } from "../src/backtesting/historical-labels.mjs";
import { assertNoLeakage, leakageViolations } from "../src/backtesting/leakage.mjs";
import { renderBacktestReport } from "../src/backtesting/report.mjs";
import { METRIC_CATALOG } from "../src/config/metric-catalog.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";

let contextPromise;

async function context() {
  contextPromise ??= (async () => {
    const inventory = await buildDocumentInventory();
    const documentStore = new DocumentStore({ inventory });
    const companies = await loadChallengeCompanies();
    const dataset = await buildHistoricalDataset({ inventory, documentStore, companies });
    const records = runBaselineBacktests(dataset);
    const summary = summarizeBacktests(records);
    return { inventory, dataset, records, summary };
  })();
  return contextPromise;
}

function label(dataset, metricId, period) {
  return dataset.labels.find((item) => item.metricId === metricId && item.period === period);
}

test("every challenge metric has at least three audited historical labels", async () => {
  const { dataset } = await context();
  assert.equal(dataset.coverage.length, 12);
  assert.ok(dataset.coverage.every((item) => item.status === "PASS" && item.count >= 3));
  assert.deepEqual(new Set(dataset.coverage.map((item) => item.metricId)), new Set(METRIC_CATALOG.map((item) => item.id)));
});

test("historical labels reproduce audited target-period results", async () => {
  const { dataset } = await context();
  const expected = [
    ["HD.net_sales", "FY2021Q2", 41_100],
    ["HD.adjusted_diluted_eps", "FY2023Q2", 4.68],
    ["HD.comparable_sales", "FY2022Q2", 5.8],
    ["ADI.revenue", "FY2022Q3", 3_110],
    ["ADI.adjusted_diluted_eps", "FY2023Q3", 2.49],
    ["ADI.adjusted_gross_margin", "FY2024Q3", 67.9],
    ["HAS.net_fees", "FY2023", 1_294.6],
    ["HAS.pre_exceptional_basic_eps", "FY2024", 4.03],
    ["HAS.pre_exceptional_operating_profit", "FY2021", 95.1],
    ["DE.net_sales_and_revenues", "FY2022Q3", 14_102],
    ["DE.diluted_eps", "FY2024Q3", 6.29],
    ["DE.ppa_operating_profit", "FY2025Q3", 580],
  ];
  for (const [metricId, period, value] of expected) {
    assert.equal(label(dataset, metricId, period)?.value, value, `${metricId}/${period}`);
  }
});

test("every label resolves to an indexed source and preserves accounting units", async () => {
  const { inventory, dataset } = await context();
  for (const item of dataset.labels) {
    assert.ok(inventory.byId.has(item.sourceDocumentId));
    assert.match(item.sourceLocator, /^challenge\/offline-data\/.+#L\d+$/);
    assert.match(item.releasedAt, /^20\d{2}-\d{2}-\d{2}$/);
    assert.ok(Number.isFinite(item.value));
  }
  assert.equal(label(dataset, "HAS.pre_exceptional_basic_eps", "FY2025").unit, "GBp");
  const retrospective = label(dataset, "HD.adjusted_diluted_eps", "FY2023Q2");
  assert.equal(retrospective.labelKind, "LATER_REPORTED_COMPARATIVE");
  assert.equal(retrospective.releasedAt, "2024-08-13");
});

test("walk-forward inputs are strictly earlier than each held-out result", async () => {
  const { records } = await context();
  assert.ok(records.length > 0);
  for (const record of records) {
    assert.equal(leakageViolations({ cutoff: record.cutoff, evidence: record.inputEvidence }).length, 0);
    assert.ok(record.inputEvidence.every((item) => item.publishedAt < record.cutoff));
  }
});

test("a deliberately leaked result-date fixture fails the temporal gate", () => {
  const leaked = [{ id: "future-result", publishedAt: "2025-08-19" }];
  assert.throws(
    () => assertNoLeakage({ cutoff: "2025-08-19", evidence: leaked }),
    /Point-in-time leakage/,
  );
});

test("all baselines produce finite, reproducible results for usable labels", async () => {
  const { dataset, records } = await context();
  assert.ok(records.every((record) => Number.isFinite(record.forecast)));
  const previousMetrics = new Set(
    records.filter((record) => record.methodId === "PREVIOUS_ACTUAL").map((record) => record.metricId),
  );
  assert.deepEqual(previousMetrics, new Set(METRIC_CATALOG.map((metric) => metric.id)));
  assert.deepEqual(runBaselineBacktests(dataset), records);
});

test("management guidance is evaluated only where matching point-in-time ranges exist", async () => {
  const { records, summary } = await context();
  const guidance = records.filter((record) => record.methodId === "GUIDANCE_MIDPOINT");
  assert.equal(guidance.length, 8);
  assert.ok(guidance.every((record) => record.ticker === "ADI"));
  assert.ok(guidance.every((record) => record.interval && record.evaluation.intervalCoverage !== null));
  const guidanceSummary = summary.find((item) => item.methodId === "GUIDANCE_MIDPOINT");
  assert.ok(guidanceSummary.meanProxyRelativeScore < 1);
});

test("backtest report clearly distinguishes proxy scoring from hidden Wall Street scoring", async () => {
  const { dataset, records, summary } = await context();
  const report = renderBacktestReport({ dataset, records, summary });
  assert.match(report, /development proxy/);
  assert.match(report, /Wall Street forecasts are not available/);
  assert.match(report, /must not be compared across metrics/);
  assert.match(report, /## Walk-forward observations/);
});
