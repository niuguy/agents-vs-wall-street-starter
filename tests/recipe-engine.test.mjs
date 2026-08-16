import assert from "node:assert/strict";
import test from "node:test";

import { mapDriverTerm } from "../src/config/driver-ontology.mjs";
import {
  evaluateRecipe,
  FORECAST_RECIPE_IDS,
  listForecastRecipes,
} from "../src/forecasting/recipe-engine.mjs";

test("recipe library exposes deterministic identities and required inputs", () => {
  assert.equal(FORECAST_RECIPE_IDS.length, 10);
  assert.ok(listForecastRecipes().every((recipe) =>
    recipe.formulaVersion === "forecast-recipes-v1" &&
    recipe.requiredInputs.length > 0 &&
    recipe.financialIdentity.length > 0,
  ));
  assert.equal(evaluateRecipe("previous-actual", { previousActual: 100 }).pointEstimate, 100);
  assert.equal(evaluateRecipe("guidance-midpoint", { rangeLow: 90, rangeHigh: 110 }).pointEstimate, 100);
  assert.equal(evaluateRecipe("sequential-change", { currentActual: 72, changeBps: 50 }).pointEstimate, 72.5);
  assert.equal(evaluateRecipe("revenue-margin-bridge", { revenue: 400, marginPercent: 25 }).pointEstimate, 100);
  assert.equal(evaluateRecipe("eps-bridge", { preTaxProfit: 125, taxRatePercent: 20, dilutedShares: 50 }).pointEstimate, 2);
  assert.equal(evaluateRecipe("h1-plus-h2", { h1Actual: 45, h2Estimate: 55 }).pointEstimate, 100);
  assert.equal(evaluateRecipe("segment-enterprise", { segmentValues: [40, 60], reconcilingItems: [-5] }).pointEstimate, 95);
  assert.equal(evaluateRecipe("in-period-cadence", {
    driverValue: 80,
    historicalTransforms: [1.1, 1.2, 1.3],
    transformMode: "MULTIPLICATIVE",
  }).pointEstimate, 96);
  assert.throws(() => evaluateRecipe("eps-bridge", { preTaxProfit: 10 }), /missing required inputs/);
  assert.throws(() => evaluateRecipe("eps-bridge", {
    preTaxProfit: 10,
    taxRatePercent: 20,
    dilutedShares: 0,
  }), /must not be zero/);
});

test("a held-out company maps unfamiliar terminology without company code", () => {
  assert.equal(mapDriverTerm("Turnover").concept, "REVENUE");
  assert.equal(mapDriverTerm("effective tax rate").concept, "TAX_RATE");
  assert.equal(mapDriverTerm("weighted-average shares").concept, "DILUTED_SHARES");
  assert.equal(mapDriverTerm("unmapped mystery KPI").ambiguous, true);
  const forecast = evaluateRecipe("revenue-margin-bridge", { revenue: 275, marginPercent: 12 });
  assert.equal(forecast.pointEstimate, 33);
});
