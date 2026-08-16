import assert from "node:assert/strict";
import test from "node:test";

import {
  competitionRelativeScore,
  denominatorFloor,
  evaluateForecast,
} from "../src/backtesting/scoring.mjs";

test("competition-style relative scoring reproduces the published worked example", () => {
  assert.equal(
    competitionRelativeScore({ forecast: 106, actual: 110, benchmark: 100, unit: "USDm" }),
    0.4,
  );
});

test("percentage and monetary denominator floors follow the judging rules", () => {
  assert.equal(denominatorFloor(4.5, "%"), 0.5);
  assert.equal(denominatorFloor(1_000, "USDm"), 5);
  assert.equal(denominatorFloor(0, "USD / share"), 0.01);
  assert.equal(
    competitionRelativeScore({ forecast: 5, actual: 4.5, benchmark: 4.4, unit: "%" }),
    1,
  );
});

test("relative score is capped and evaluation reports direction and interval coverage", () => {
  assert.equal(
    competitionRelativeScore({ forecast: 1_000, actual: 100, benchmark: 99, unit: "USDm" }),
    5,
  );
  const evaluation = evaluateForecast({
    forecast: 110,
    actual: 108,
    benchmark: 100,
    unit: "USDm",
    previousActual: 100,
    interval: { low: 105, high: 115 },
  });
  assert.equal(evaluation.absoluteError, 2);
  assert.equal(evaluation.directionalAccuracy, true);
  assert.equal(evaluation.intervalCoverage, true);
});
