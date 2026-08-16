import crypto from "node:crypto";

import {
  validateDependencyGraph,
  validateForecastPlanIntegrity,
} from "../domain/contracts.mjs";
import {
  evaluateRecipe,
  FORECAST_RECIPE_IDS,
  listForecastRecipes,
} from "../forecasting/recipe-engine.mjs";

export const AGENT_TOOL_NAMES = Object.freeze([
  "searchEvidence",
  "getEventBundle",
  "listForecastRecipes",
  "evaluateRecipe",
  "validateForecastPlan",
  "getForecastDependencies",
]);

function hash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

export function createAgentTools({
  evidence = [],
  eventBundle = null,
  dependencyEdges = [],
  asOf,
  maxToolCalls = 12,
} = {}) {
  let calls = 0;
  const trace = [];
  const cutoff = Date.parse(asOf);
  const knownEvidenceIds = new Set(evidence.map((item) => item.id));

  async function invoke(name, input = {}) {
    if (!AGENT_TOOL_NAMES.includes(name)) throw new Error(`Agent tool is not allowed: ${name}`);
    if (calls >= maxToolCalls) throw new Error(`Agent tool-call budget exhausted at ${maxToolCalls}`);
    calls += 1;
    let output;
    if (name === "searchEvidence") {
      const query = String(input.query ?? "").toLowerCase();
      output = evidence.filter((item) => {
        const available = !item.publishedAt || Date.parse(item.publishedAt) <= cutoff;
        const searchable = `${item.metricId ?? ""} ${item.text ?? ""} ${item.period ?? ""}`.toLowerCase();
        return available && (!query || searchable.includes(query));
      }).slice(0, Math.min(Number(input.limit) || 10, 25));
    } else if (name === "getEventBundle") {
      output = eventBundle;
    } else if (name === "listForecastRecipes") {
      output = listForecastRecipes();
    } else if (name === "evaluateRecipe") {
      output = evaluateRecipe(input.recipeId, input.inputs);
    } else if (name === "validateForecastPlan") {
      output = validateForecastPlanIntegrity(input.plan, {
        evidenceIds: knownEvidenceIds,
        recipeIds: FORECAST_RECIPE_IDS,
      });
    } else if (name === "getForecastDependencies") {
      output = dependencyEdges;
    }
    trace.push(Object.freeze({ sequence: calls, name, inputHash: hash(input), outputHash: hash(output) }));
    return output;
  }

  return Object.freeze({
    invoke,
    get calls() { return calls; },
    get trace() { return Object.freeze([...trace]); },
  });
}
