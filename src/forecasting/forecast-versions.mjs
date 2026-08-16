import crypto from "node:crypto";

import { assertContract, validateDependencyGraph } from "../domain/contracts.mjs";

function stableHash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export function buildDependencyEdges({ forecasts, plans }) {
  const forecastByMetric = new Map(forecasts.map((forecast) => [forecast.metricId, forecast]));
  return Object.freeze(plans.flatMap((plan) => {
    const forecast = forecastByMetric.get(plan.metricId);
    if (!forecast) throw new Error(`No forecast exists for plan metric ${plan.metricId}`);
    return [
      ...plan.evidenceIds.map((evidenceId) => ({ from: evidenceId, to: plan.id, type: "EVIDENCE_INPUT" })),
      ...plan.assumptions.filter((assumption) => assumption?.id).map((assumption) => ({ from: assumption.id, to: plan.id, type: "ASSUMPTION_INPUT" })),
      ...(plan.dependsOnMetricIds ?? []).map((metricId) => {
        const dependency = forecastByMetric.get(metricId);
        if (!dependency) throw new Error(`Plan ${plan.id} depends on unknown metric ${metricId}`);
        return { from: dependency.id, to: plan.id, type: "FORECAST_INPUT" };
      }),
      { from: plan.id, to: forecast.id, type: "PLAN_OUTPUT" },
    ].map(deepFreeze);
  }));
}

export function createForecastVersion({
  asOf,
  forecasts,
  plans,
  agentDecisions,
  parentVersionId = null,
  modelVersion,
  versionKey = "INITIAL",
}) {
  const dependencyEdges = buildDependencyEdges({ forecasts, plans });
  const nodeIds = new Set(dependencyEdges.flatMap((edge) => [edge.from, edge.to]));
  const graphErrors = validateDependencyGraph(dependencyEdges, { nodeIds });
  if (graphErrors.length > 0) throw new Error(graphErrors.join("; "));
  const sourceEvidenceIds = [...new Set(plans.flatMap((plan) => plan.evidenceIds))].sort();
  const id = stableHash({
    parentVersionId,
    asOf,
    versionKey,
    forecasts: forecasts.map((forecast) => [forecast.id, forecast.pointEstimate]),
    plans: plans.map((plan) => plan.id),
  }).slice(0, 24);
  return deepFreeze(assertContract("ForecastVersion", {
    id,
    asOf,
    createdAt: asOf,
    parentVersionId,
    forecasts: [...forecasts],
    plans: [...plans],
    agentDecisions: [...agentDecisions],
    dependencyEdges: [...dependencyEdges],
    sourceEvidenceIds,
    modelVersion,
    versionKey,
  }));
}
