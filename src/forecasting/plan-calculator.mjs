import crypto from "node:crypto";

import { assertContract } from "../domain/contracts.mjs";
import { evaluateRecipe } from "./recipe-engine.mjs";
import { digitsForUnit, forecastTimestamp, medianAbsoluteError } from "./forecast-targets.mjs";

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function roundForUnit(value, unit) {
  return Number(value.toFixed(digitsForUnit(unit)));
}

function intervalAround(point, radius, unit) {
  return Object.freeze({
    low: roundForUnit(point - radius, unit),
    high: roundForUnit(point + radius, unit),
  });
}

function flattenBindings(plan) {
  return Object.fromEntries(Object.entries(plan.inputBindings).map(([name, binding]) => [name, binding.value]));
}

export function calculateForecastsFromPlans({
  targetBundle,
  planning,
  asOf = targetBundle.asOf,
  recipeEvaluator = evaluateRecipe,
  beforeEvaluate = null,
}) {
  const plansByMetric = new Map(planning.plans.map((plan) => [plan.metricId, plan]));
  const decisionsByPlan = new Map(planning.decisions.map((decision) => [decision.planId, decision]));
  const forecasts = [];
  const assumptions = [];

  for (const targetContext of targetBundle.targets) {
    const target = targetContext.targetSpec;
    const plan = plansByMetric.get(target.metricId);
    if (!plan) throw new Error(`No ForecastPlan exists before calculation for ${target.metricId}`);
    const decision = decisionsByPlan.get(plan.id);
    if (!decision || !["FINISH", "DETERMINISTIC_FALLBACK"].includes(decision.action)) {
      throw new Error(`ForecastPlan ${plan.id} is not accepted for calculation`);
    }
    if (!["ACCEPTED", "FALLBACK"].includes(plan.status)) {
      throw new Error(`ForecastPlan ${plan.id} has non-calculable status ${plan.status}`);
    }
    beforeEvaluate?.({ targetContext, plan, decision });
    const calculation = recipeEvaluator(plan.recipeId, flattenBindings(plan));
    const point = roundForUnit(calculation.pointEstimate, target.unit);
    const metadata = targetContext.forecastMetadata;
    const interval = metadata.explicitInterval ?? intervalAround(
      point,
      medianAbsoluteError(targetContext, point),
      target.unit,
    );
    const fallbackAssumption = metadata.assumption;
    const proposedAssumption = plan.assumptions.find((item) => typeof item?.statement === "string");
    const assumption = Object.freeze(assertContract("Assumption", {
      id: stableId([target.ticker, target.metricId, asOf, proposedAssumption?.statement ?? fallbackAssumption.statement]),
      ticker: target.ticker,
      metricId: target.metricId,
      asOf: forecastTimestamp(asOf),
      statement: proposedAssumption?.statement ?? fallbackAssumption.statement,
      rationale: proposedAssumption?.rationale ?? fallbackAssumption.rationale,
      sourceEvidenceIds: Object.freeze([...plan.evidenceIds]),
      confidence: plan.confidence,
    }));
    const sensitivityRadius = Math.max(
      (interval.high - interval.low) / 4,
      target.unit === "%" ? 0.25 : 0.01,
    );
    const sensitivityDrivers = Object.freeze([Object.freeze({
      name: plan.sensitivities[0]?.name ?? metadata.sensitivityName,
      downsideEstimate: roundForUnit(point - sensitivityRadius, target.unit),
      baseEstimate: point,
      upsideEstimate: roundForUnit(point + sensitivityRadius, target.unit),
    })]);
    const forecast = Object.freeze(assertContract("Forecast", {
      id: stableId([target.ticker, target.period, target.metricId, asOf, targetBundle.modelVersion]),
      ticker: target.ticker,
      period: target.period,
      metricId: target.metricId,
      asOf: forecastTimestamp(asOf),
      pointEstimate: point,
      unit: target.unit,
      accountingBasis: target.accountingBasis,
      methodId: metadata.methodId,
      evidenceIds: Object.freeze([...plan.evidenceIds]),
      assumptionIds: Object.freeze([assumption.id]),
      calculationTrace: Object.freeze([...metadata.tracePrefix, ...calculation.calculationTrace]),
      modelVersion: targetBundle.modelVersion,
      interval,
      sensitivityDrivers,
      counterargument: metadata.counterargument,
      selectionReason: metadata.selectionReason,
      recipeId: plan.recipeId,
      formulaVersion: calculation.formulaVersion,
      recipeInputs: Object.freeze(flattenBindings(plan)),
      recipeInputEvidence: Object.freeze(Object.fromEntries(
        Object.entries(plan.inputBindings).map(([name, binding]) => [name, Object.freeze([...binding.evidenceIds])]),
      )),
      planId: plan.id,
      agentDecisionId: decision.id,
    }));
    forecasts.push(forecast);
    assumptions.push(assumption);
  }
  return Object.freeze({
    asOf: forecastTimestamp(asOf),
    modelVersion: targetBundle.modelVersion,
    forecasts: Object.freeze(forecasts),
    assumptions: Object.freeze(assumptions),
  });
}
