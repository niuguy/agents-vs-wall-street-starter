import assert from "node:assert/strict";
import test from "node:test";

import { createAgentTools } from "../src/agents/agent-tools.mjs";
import { runCompanyAnalysisAgent } from "../src/agents/company-analysis-agent.mjs";
import { validateForecastPlanIntegrity } from "../src/domain/contracts.mjs";
import { FORECAST_RECIPE_IDS } from "../src/forecasting/recipe-engine.mjs";

const AS_OF = "2026-08-14T12:00:00.000Z";
const EVIDENCE = Object.freeze([{ id: "e1", metricId: "NEW.turnover", period: "FY2026", publishedAt: "2026-08-13" }]);
const FORECAST = Object.freeze({
  id: "f1",
  ticker: "NEW",
  period: "FY2026",
  metricId: "NEW.turnover",
  asOf: AS_OF,
  pointEstimate: 100,
  unit: "USDm",
  methodId: "PREVIOUS_ACTUAL",
  evidenceIds: Object.freeze(["e1"]),
  assumptionIds: Object.freeze(["a1"]),
  calculationTrace: Object.freeze(["100"]),
  modelVersion: "fixture-v1",
  recipeId: "previous-actual",
  formulaVersion: "forecast-recipes-v1",
  recipeInputs: Object.freeze({ previousActual: 100 }),
  recipeInputEvidence: Object.freeze({ previousActual: Object.freeze(["e1"]) }),
  sensitivityDrivers: Object.freeze([]),
});
const ASSUMPTION = Object.freeze({
  id: "a1",
  ticker: "NEW",
  metricId: "NEW.turnover",
  asOf: AS_OF,
  statement: "Prior result remains representative.",
  rationale: "Fixture",
  sourceEvidenceIds: Object.freeze(["e1"]),
  confidence: 0.6,
});

async function fallbackOutput(options = {}) {
  return runCompanyAnalysisAgent({
    ticker: "NEW",
    forecasts: [FORECAST],
    assumptions: [ASSUMPTION],
    evidence: EVIDENCE,
    asOf: AS_OF,
    ...options,
  });
}

test("bounded agent falls back to a complete cited deterministic plan", async () => {
  const output = await fallbackOutput();
  assert.equal(output.plans.length, 1);
  assert.equal(output.plans[0].status, "FALLBACK");
  assert.equal(output.decisions[0].action, "DETERMINISTIC_FALLBACK");
  assert.deepEqual(validateForecastPlanIntegrity(output.plans[0], {
    evidenceIds: new Set(["e1"]),
    recipeIds: FORECAST_RECIPE_IDS,
  }), []);
  assert.deepEqual(output.dependencyEdges.map(({ from, to }) => [from, to]), [
    ["e1", output.plans[0].id],
    ["a1", output.plans[0].id],
    [output.plans[0].id, "f1"],
  ]);
});

test("malformed planner output is retried and only a cited valid plan finishes", async () => {
  const base = await fallbackOutput();
  let calls = 0;
  const output = await fallbackOutput({
    plannerModelId: "fixture-planner",
    planner: async () => {
      calls += 1;
      return {
        ...base.plans[0],
        status: "PROPOSED",
        evidenceIds: calls === 1 ? ["invented"] : ["e1"],
        inputBindings: calls === 1
          ? { previousActual: { value: 100, evidenceIds: ["invented"] } }
          : { previousActual: { value: 100, evidenceIds: ["e1"] } },
      };
    },
  });
  assert.equal(calls, 2);
  assert.equal(output.plans[0].status, "ACCEPTED");
  assert.equal(output.decisions[0].action, "FINISH");
});

test("model failure abstains explicitly when deterministic fallback is disabled", async () => {
  const output = await fallbackOutput({
    allowDeterministicFallback: false,
    plannerModelId: "broken-planner",
    planner: async () => { throw new Error("provider unavailable"); },
  });
  assert.equal(output.plans[0].status, "ABSTAINED");
  assert.equal(output.decisions[0].action, "ABSTAIN");
  assert.match(output.decisions[0].reason, /provider unavailable/);
});

test("agent decision cache replays the exact validated decision", async () => {
  const cache = new Map();
  const first = await fallbackOutput({ decisionCache: cache });
  const second = await fallbackOutput({
    decisionCache: cache,
    planner: async () => { throw new Error("cache was not used"); },
  });
  assert.deepEqual(second.plans, first.plans);
  assert.deepEqual(second.decisions, first.decisions);
});

test("typed tool boundary enforces allowlist, cutoff and call budget", async () => {
  const tools = createAgentTools({ evidence: [
    ...EVIDENCE,
    { id: "future", metricId: "NEW.turnover", publishedAt: "2026-08-15" },
  ], asOf: AS_OF, maxToolCalls: 1 });
  assert.deepEqual((await tools.invoke("searchEvidence", { query: "turnover" })).map((item) => item.id), ["e1"]);
  await assert.rejects(() => tools.invoke("listForecastRecipes"), /budget exhausted/);
  await assert.rejects(() => tools.invoke("executeCode"), /not allowed/);
});
