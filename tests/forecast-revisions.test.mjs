import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { applyForecastEvent } from "../src/events/forecast-revisions.mjs";
import { createForecastVersion } from "../src/forecasting/forecast-versions.mjs";

const F0_AS_OF = "2026-08-16T16:15:00.000Z";
const F1_AS_OF = "2026-08-17T10:00:00.000Z";

function forecast({ metricId, pointEstimate, unit, basis = "REPORTED", evidenceId = `old-${metricId}` }) {
  return {
    id: `forecast-${metricId}`,
    ticker: metricId.split(".")[0],
    period: metricId === "ADI.revenue" ? "FY2026Q3" : "FY2026",
    metricId,
    asOf: F0_AS_OF,
    pointEstimate,
    unit,
    accountingBasis: basis,
    methodId: "PREVIOUS_ACTUAL",
    evidenceIds: [evidenceId],
    assumptionIds: [`assumption-${metricId}`],
    calculationTrace: [`previousActual ${pointEstimate}`],
    modelVersion: "fixture-v1",
    interval: { low: pointEstimate, high: pointEstimate },
    sensitivityDrivers: [],
    recipeId: "previous-actual",
    formulaVersion: "forecast-recipes-v1",
    recipeInputs: { previousActual: pointEstimate, outputDigits: unit === "USDm" ? 0 : 2 },
    recipeInputEvidence: { previousActual: [evidenceId], outputDigits: [] },
  };
}

function plan(item, dependsOnMetricIds = []) {
  return {
    id: `plan-${item.metricId}`,
    ticker: item.ticker,
    period: item.period,
    metricId: item.metricId,
    asOf: F0_AS_OF,
    recipeId: item.recipeId,
    formulaVersion: item.formulaVersion,
    evidenceIds: [...item.evidenceIds],
    inputBindings: { previousActual: { value: item.pointEstimate, evidenceIds: [...item.evidenceIds] } },
    assumptions: [{ id: item.assumptionIds[0], statement: "fixture" }],
    sensitivities: [],
    missingInputs: [],
    conflicts: [],
    confidence: 0.6,
    decisionTrace: [{ step: "FIXTURE" }],
    status: "FALLBACK",
    dependsOnMetricIds,
  };
}

function version(forecasts, dependencies = {}) {
  return createForecastVersion({
    asOf: F0_AS_OF,
    forecasts,
    plans: forecasts.map((item) => plan(item, dependencies[item.metricId])),
    agentDecisions: [],
    modelVersion: "fixture-v1",
  });
}

async function eventFixture(name) {
  const filePath = path.resolve("backtests", "fixtures", "events", `${name}.json`);
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

test("authoritative guidance supersedes old evidence and changes only its dependency", async () => {
  const forecasts = [
    forecast({ metricId: "ADI.revenue", pointEstimate: 3900, unit: "USDm", evidenceId: "070dc6337648e5abf7c888c7" }),
    forecast({ metricId: "ADI.adjusted_diluted_eps", pointEstimate: 3.3, unit: "USD / share", basis: "ADJUSTED" }),
    forecast({ metricId: "ADI.adjusted_gross_margin", pointEstimate: 72.5, unit: "%", basis: "ADJUSTED" }),
  ];
  const f0 = version(forecasts);
  const event = await eventFixture("guidance-update");
  const first = applyForecastEvent({ parentVersion: f0, event, asOf: F1_AS_OF });
  const second = applyForecastEvent({ parentVersion: f0, event, asOf: F1_AS_OF });
  assert.deepEqual(second, first);
  assert.equal(first.revision.decision, "CHANGE");
  assert.deepEqual(first.revision.affectedMetricIds, ["ADI.revenue"]);
  assert.deepEqual(first.revision.unchangedMetricIds, ["ADI.adjusted_diluted_eps", "ADI.adjusted_gross_margin"]);
  assert.deepEqual(first.revision.beforeAfter["ADI.revenue"], { before: 3900, after: 4000, unit: "USDm" });
  assert.deepEqual(first.revision.supersededEvidenceIds, ["070dc6337648e5abf7c888c7"]);
  assert.equal(first.childVersion.forecasts[1], f0.forecasts[1]);
  assert.equal(f0.forecasts[0].pointEstimate, 3900);
  assert.ok(Object.isFrozen(first.childVersion));
});

test("margin events propagate through profit and EPS recipes without changing revenue", () => {
  const forecasts = [
    forecast({ metricId: "NEW.revenue", pointEstimate: 100, unit: "USDm" }),
    forecast({ metricId: "NEW.profit", pointEstimate: 20, unit: "USDm" }),
    forecast({ metricId: "NEW.eps", pointEstimate: 1.6, unit: "USD / share" }),
  ];
  const f0 = version(forecasts, {
    "NEW.profit": ["NEW.revenue"],
    "NEW.eps": ["NEW.profit"],
  });
  const event = {
    id: "fixture-margin-update",
    ticker: "NEW",
    publishedAt: "2026-08-17T07:00:00.000Z",
    observedAt: "2026-08-17T07:01:00.000Z",
    eventType: "MARGIN_UPDATE",
    authority: 95,
    period: "FY2026",
    claims: [
      {
        metricId: "NEW.profit",
        period: "FY2026",
        unit: "USDm",
        accountingBasis: "REPORTED",
        recipeId: "revenue-margin-bridge",
        recipeInputs: { revenue: 100, marginPercent: 15, outputDigits: 0 },
        dependsOnMetricIds: ["NEW.revenue"],
      },
      {
        metricId: "NEW.eps",
        period: "FY2026",
        unit: "USD / share",
        accountingBasis: "REPORTED",
        recipeId: "eps-bridge",
        recipeInputs: { preTaxProfit: 15, taxRatePercent: 20, dilutedShares: 10, outputDigits: 2 },
        dependsOnMetricIds: ["NEW.profit"],
      },
    ],
    sourceEvidenceIds: ["fixture-margin-evidence"],
    sourceLocator: "fixture://margin-update",
  };
  const { childVersion, revision } = applyForecastEvent({ parentVersion: f0, event, asOf: F1_AS_OF });
  assert.deepEqual(revision.affectedMetricIds, ["NEW.profit", "NEW.eps"]);
  assert.deepEqual(childVersion.forecasts.map((item) => item.pointEstimate), [100, 15, 1.2]);
  assert.equal(childVersion.forecasts[0], f0.forecasts[0]);
});

test("irrelevant events make no change and ambiguous rumors abstain with citations", async () => {
  const f0 = version([forecast({ metricId: "ADI.revenue", pointEstimate: 3900, unit: "USDm", evidenceId: "070dc6337648e5abf7c888c7" })]);
  const irrelevant = applyForecastEvent({
    parentVersion: f0,
    event: await eventFixture("irrelevant-news"),
    asOf: F1_AS_OF,
  });
  const rumor = applyForecastEvent({
    parentVersion: f0,
    event: await eventFixture("ambiguous-rumor"),
    asOf: F1_AS_OF,
  });
  assert.equal(irrelevant.revision.decision, "NO_CHANGE");
  assert.equal(rumor.revision.decision, "ABSTAIN");
  assert.ok(irrelevant.revision.citations.length > 0);
  assert.ok(rumor.revision.citations.length > 0);
  assert.deepEqual(irrelevant.childVersion.forecasts, f0.forecasts);
  assert.deepEqual(rumor.childVersion.forecasts, f0.forecasts);
});

test("future and incompatible events cannot alter an existing version", async () => {
  const f0 = version([forecast({ metricId: "ADI.revenue", pointEstimate: 3900, unit: "USDm", evidenceId: "070dc6337648e5abf7c888c7" })]);
  const guidance = await eventFixture("guidance-update");
  const future = applyForecastEvent({ parentVersion: f0, event: guidance, asOf: F0_AS_OF });
  const incompatible = applyForecastEvent({
    parentVersion: f0,
    event: { ...guidance, id: "wrong-unit", claims: [{ ...guidance.claims[0], unit: "%" }] },
    asOf: F1_AS_OF,
  });
  assert.equal(future.revision.decision, "NO_CHANGE");
  assert.match(future.revision.explanation, /after/);
  assert.equal(incompatible.revision.decision, "ABSTAIN");
  assert.match(incompatible.revision.explanation, /unsupported/);
});
