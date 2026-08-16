import crypto from "node:crypto";

import {
  assertContract,
  validateForecastPlanIntegrity,
  validateForecastRevisionIntegrity,
} from "../domain/contracts.mjs";
import { getMetricDefinitionById } from "../config/metric-catalog.mjs";
import { evaluateRecipe, FORECAST_RECIPE_IDS } from "../forecasting/recipe-engine.mjs";
import { createForecastVersion, deepFreeze } from "../forecasting/forecast-versions.mjs";

const MINIMUM_AUTHORITY = 80;

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function metricBasis(forecast) {
  if (forecast.accountingBasis) return forecast.accountingBasis;
  try {
    return getMetricDefinitionById(forecast.metricId).accountingBasis;
  } catch {
    return null;
  }
}

function noChangeVersion(parentVersion, event, asOf, decision) {
  return createForecastVersion({
    asOf,
    forecasts: parentVersion.forecasts,
    plans: parentVersion.plans,
    agentDecisions: parentVersion.agentDecisions,
    parentVersionId: parentVersion.id,
    modelVersion: parentVersion.modelVersion,
    versionKey: `${event.id}:${decision}`,
  });
}

function finishRevision({ parentVersion, childVersion, event, decision, explanation, changed = [] }) {
  const changedIds = new Set(changed.map((item) => item.before.metricId));
  const revision = assertContract("ForecastRevision", {
    id: stableId([parentVersion.id, childVersion.id, event.id, decision]),
    parentVersionId: parentVersion.id,
    childVersionId: childVersion.id,
    eventId: event.id,
    createdAt: childVersion.createdAt,
    affectedMetricIds: changed.map((item) => item.before.metricId),
    unchangedMetricIds: parentVersion.forecasts
      .map((forecast) => forecast.metricId)
      .filter((metricId) => !changedIds.has(metricId)),
    supersededEvidenceIds: [...new Set(changed.flatMap((item) => item.supersededEvidenceIds))],
    beforeAfter: Object.fromEntries(changed.map((item) => [item.before.metricId, {
      before: item.before.pointEstimate,
      after: item.after.pointEstimate,
      unit: item.before.unit,
    }])),
    calculationDeltas: changed.map((item) => ({
      metricId: item.before.metricId,
      before: item.before.pointEstimate,
      after: item.after.pointEstimate,
      delta: Number((item.after.pointEstimate - item.before.pointEstimate).toFixed(8)),
      recipeId: item.after.recipeId,
      trace: item.after.calculationTrace,
    })),
    citations: [...new Set([...event.sourceEvidenceIds, event.sourceLocator])],
    confidence: decision === "CHANGE" ? Math.min(0.99, event.authority / 100) : decision === "NO_CHANGE" ? 0.95 : 0.25,
    decision,
    explanation,
  });
  const errors = validateForecastRevisionIntegrity(revision, {
    versionIds: new Set([parentVersion.id, childVersion.id]),
    eventIds: new Set([event.id]),
  });
  if (errors.length > 0) throw new Error(errors.join("; "));
  return deepFreeze({ childVersion, revision });
}

function updateForecast(before, claim, event, asOf) {
  const calculation = evaluateRecipe(claim.recipeId, claim.recipeInputs);
  const sourceEvidenceIds = [...new Set(claim.sourceEvidenceIds ?? event.sourceEvidenceIds)];
  const superseded = new Set(claim.supersedesEvidenceIds ?? []);
  const evidenceIds = [...before.evidenceIds.filter((id) => !superseded.has(id)), ...sourceEvidenceIds];
  const interval = claim.interval ?? (Number.isFinite(claim.rangeLow) && Number.isFinite(claim.rangeHigh)
    ? { low: claim.rangeLow, high: claim.rangeHigh }
    : {
      low: calculation.pointEstimate,
      high: calculation.pointEstimate,
    });
  return deepFreeze({
    ...before,
    id: stableId([before.id, event.id, calculation.recipeId, String(calculation.pointEstimate)]),
    asOf,
    pointEstimate: calculation.pointEstimate,
    methodId: `EVENT_${event.eventType}`,
    evidenceIds: [...new Set(evidenceIds)],
    calculationTrace: [
      `Event ${event.id} (${event.publishedAt}) superseded or supplemented forecast inputs.`,
      ...calculation.calculationTrace,
    ],
    interval: deepFreeze(interval),
    recipeId: claim.recipeId,
    formulaVersion: calculation.formulaVersion,
    recipeInputs: deepFreeze({ ...claim.recipeInputs }),
    recipeInputEvidence: deepFreeze(Object.fromEntries(
      Object.keys(claim.recipeInputs).map((name) => [
        name,
        name === "outputDigits" ? [] : [...sourceEvidenceIds],
      ]),
    )),
  });
}

function updatePlan(beforePlan, beforeForecast, afterForecast, event, asOf, claim) {
  const plan = deepFreeze({
    ...beforePlan,
    id: stableId([beforePlan.id, event.id, afterForecast.id]),
    asOf,
    recipeId: afterForecast.recipeId,
    formulaVersion: afterForecast.formulaVersion,
    evidenceIds: [...afterForecast.evidenceIds],
    inputBindings: Object.fromEntries(Object.entries(afterForecast.recipeInputs).map(([name, value]) => [name, {
      value,
      evidenceIds: afterForecast.recipeInputEvidence[name] ?? [],
    }])),
    missingInputs: [],
    conflicts: [],
    confidence: Math.min(0.99, event.authority / 100),
    decisionTrace: [
      ...beforePlan.decisionTrace,
      { step: "EVENT_REVISION", eventId: event.id, action: claim.action ?? "SUPPLEMENT" },
    ],
    status: "ACCEPTED",
    dependsOnMetricIds: claim.dependsOnMetricIds ?? beforePlan.dependsOnMetricIds ?? [],
  });
  const errors = validateForecastPlanIntegrity(plan, {
    evidenceIds: new Set([...beforeForecast.evidenceIds, ...event.sourceEvidenceIds]),
    recipeIds: FORECAST_RECIPE_IDS,
  });
  if (errors.length > 0) throw new Error(errors.join("; "));
  return plan;
}

export function applyForecastEvent({ parentVersion, event, asOf, minimumAuthority = MINIMUM_AUTHORITY }) {
  assertContract("ForecastVersion", parentVersion);
  assertContract("Event", event);
  const cutoff = Date.parse(asOf);
  if (Date.parse(event.publishedAt) > cutoff || Date.parse(event.observedAt) > cutoff) {
    const childVersion = noChangeVersion(parentVersion, event, asOf, "AFTER_CUTOFF");
    return finishRevision({
      parentVersion,
      childVersion,
      event,
      decision: "NO_CHANGE",
      explanation: `Event is after the ${asOf} cutoff and was not available to this forecast version.`,
    });
  }
  if (event.authority < minimumAuthority) {
    const childVersion = noChangeVersion(parentVersion, event, asOf, "LOW_AUTHORITY");
    return finishRevision({
      parentVersion,
      childVersion,
      event,
      decision: "ABSTAIN",
      explanation: `Event authority ${event.authority} is below the required ${minimumAuthority}; authoritative evidence is required.`,
    });
  }

  const forecastByMetric = new Map(parentVersion.forecasts.map((forecast) => [forecast.metricId, forecast]));
  const applicable = [];
  const incompatible = [];
  for (const claim of event.claims) {
    const before = forecastByMetric.get(claim.metricId);
    if (!before || (claim.period && claim.period !== before.period)) continue;
    const expectedBasis = metricBasis(before);
    if (claim.unit !== before.unit || (expectedBasis && claim.accountingBasis !== expectedBasis)) {
      incompatible.push(claim.metricId);
      continue;
    }
    if (!FORECAST_RECIPE_IDS.includes(claim.recipeId) || !claim.recipeInputs) {
      incompatible.push(claim.metricId);
      continue;
    }
    applicable.push({ claim, before });
  }
  if (incompatible.length > 0) {
    const childVersion = noChangeVersion(parentVersion, event, asOf, "INCOMPATIBLE");
    return finishRevision({
      parentVersion,
      childVersion,
      event,
      decision: "ABSTAIN",
      explanation: `Claims for ${incompatible.join(", ")} have unsupported units, accounting basis, or recipes.`,
    });
  }
  if (applicable.length === 0) {
    const childVersion = noChangeVersion(parentVersion, event, asOf, "IRRELEVANT");
    return finishRevision({
      parentVersion,
      childVersion,
      event,
      decision: "NO_CHANGE",
      explanation: "The authoritative event has no claim matching a forecasted metric and period.",
    });
  }

  const changed = applicable.map(({ claim, before }) => ({
    claim,
    before,
    after: updateForecast(before, claim, event, asOf),
    supersededEvidenceIds: claim.supersedesEvidenceIds ?? [],
  }));
  const afterByMetric = new Map(changed.map((item) => [item.before.metricId, item.after]));
  const forecasts = parentVersion.forecasts.map((forecast) => afterByMetric.get(forecast.metricId) ?? forecast);
  const planByMetric = new Map(parentVersion.plans.map((plan) => [plan.metricId, plan]));
  const plans = parentVersion.plans.map((plan) => {
    const item = changed.find((candidate) => candidate.before.metricId === plan.metricId);
    return item ? updatePlan(plan, item.before, item.after, event, asOf, item.claim) : plan;
  });
  const decisions = parentVersion.agentDecisions.filter((decision) => {
    const plan = parentVersion.plans.find((candidate) => candidate.id === decision.planId);
    return !plan || !afterByMetric.has(plan.metricId);
  });
  for (const item of changed) {
    const plan = plans.find((candidate) => candidate.metricId === item.before.metricId);
    decisions.push(deepFreeze(assertContract("AgentDecision", {
      id: stableId([plan.id, event.id, "FINISH"]),
      planId: plan.id,
      action: "FINISH",
      reason: `Authoritative ${event.eventType} mapped to declared forecast dependencies`,
      iteration: 1,
      toolCallsUsed: 0,
      modelId: "deterministic-event-policy",
      promptVersion: "event-revision-v1",
      createdAt: asOf,
    })));
  }
  const childVersion = createForecastVersion({
    asOf,
    forecasts,
    plans,
    agentDecisions: decisions,
    parentVersionId: parentVersion.id,
    modelVersion: parentVersion.modelVersion,
    versionKey: event.id,
  });
  return finishRevision({
    parentVersion,
    childVersion,
    event,
    decision: "CHANGE",
    explanation: `Recalculated ${changed.length} metric(s) from an authoritative, in-period event; unrelated metrics are unchanged.`,
    changed,
  });
}
