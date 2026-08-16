import crypto from "node:crypto";

import { assertContract } from "../domain/contracts.mjs";
import { getMetricDefinitionById, metricsForTicker } from "../config/metric-catalog.mjs";
import {
  median,
  MODEL_VERSION,
  predecessorPeriod,
} from "./model-comparison.mjs";
import { evaluateRecipe } from "./recipe-engine.mjs";

const SENSITIVITY_NAMES = Object.freeze({
  "HD.net_sales": "Q2 seasonal demand and acquired-distribution contribution",
  "HD.adjusted_diluted_eps": "sales conversion and adjusted operating margin",
  "HD.comparable_sales": "core customer transactions and average ticket",
  "ADI.revenue": "industrial and data-center demand within management guidance",
  "ADI.adjusted_diluted_eps": "revenue conversion and operating leverage",
  "ADI.adjusted_gross_margin": "mix, utilization, and absence of the Q2 repricing benefit",
  "HAS.net_fees": "H2 fee decline and continuing-operations mix",
  "HAS.pre_exceptional_basic_eps": "pre-exceptional profit, finance cost, tax, and shares",
  "HAS.pre_exceptional_operating_profit": "fee conversion and structural cost savings",
  "DE.net_sales_and_revenues": "shipment cadence, price, currency, and volume",
  "DE.diluted_eps": "H2 enterprise earnings within annual guidance",
  "DE.ppa_operating_profit": "large-ag volume, price/cost, and tariff expense",
});

const COUNTERARGUMENTS = Object.freeze({
  HD: "Q1 cadence may not carry into weather-sensitive Q2 demand, and acquisitions can lift sales without lifting comparable sales or EPS proportionally.",
  ADI: "The point estimate follows management's range, but order timing, mix, and utilization can move results within that range.",
  "LSE:HAS": "Quarterly fee trends are like-for-like while the submitted annual figures are reported and affected by disposals, currency, finance costs, and tax.",
  DE: "Agricultural shipment timing and price/cost can change quickly; the Q2 tariff refund is non-recurring and must not be extrapolated.",
});

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function timestamp(asOf) {
  return /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${asOf}T23:59:59.999Z` : new Date(asOf).toISOString();
}

function roundForUnit(value, unit) {
  return Number(value.toFixed(digitsForUnit(unit)));
}

function digitsForUnit(unit) {
  return unit === "USDm" ? 0 : unit === "GBPm" || unit === "%" ? 1 : 2;
}

function historicalPairs(dataset, metricId, targetPeriod) {
  return dataset.labels
    .filter((target) => target.metricId === metricId)
    .map((target) => {
      const driver = dataset.driverActuals.find(
        (actual) =>
          actual.metricId === metricId && actual.period === predecessorPeriod(target.period),
      );
      if (!driver) return null;
      const transform = target.unit === "%"
        ? target.value - driver.value
        : driver.value === 0 ? null : target.value / driver.value;
      return Number.isFinite(transform) ? { target, driver, transform } : null;
    })
    .filter(Boolean)
    .filter((pair) => pair.target.period < targetPeriod);
}

function previousTarget(dataset, metricId) {
  return dataset.labels
    .filter((label) => label.metricId === metricId)
    .sort((left, right) => left.fiscalYear - right.fiscalYear)
    .at(-1);
}

function evidenceById(results) {
  return new Map(results.flatMap((result) => result.selected.map((evidence) => [evidence.id, evidence])));
}

function findCurrentEvidence(result, metricId, period, predicate = () => true) {
  return result.selected
    .filter(
      (evidence) =>
        evidence.metricId === metricId && evidence.period === period && predicate(evidence),
    )
    .sort(
      (left, right) =>
        right.publishedAt.localeCompare(left.publishedAt) ||
        (right.sourceAuthority ?? 0) - (left.sourceAuthority ?? 0),
    )[0];
}

function modelError(records, metricId, methodId, fallbackPoint, unit) {
  const errors = records
    .filter((record) => record.metricId === metricId && record.methodId === methodId)
    .map((record) => record.evaluation.absoluteError)
    .filter(Number.isFinite);
  const minimum = unit === "%" ? 0.5 : Math.max(Math.abs(fallbackPoint) * 0.03, unit.includes("share") || unit === "GBp" ? 0.1 : 0.5);
  return Math.max(errors.length ? median(errors) : 0, minimum);
}

function intervalAround(point, radius, unit) {
  return Object.freeze({
    low: roundForUnit(point - radius, unit),
    high: roundForUnit(point + radius, unit),
  });
}

function makeAssumption({ ticker, metricId, asOf, statement, rationale, evidenceIds, confidence }) {
  return assertContract("Assumption", {
    id: stableId([ticker, metricId, asOf, statement]),
    ticker,
    metricId,
    asOf: timestamp(asOf),
    statement,
    rationale,
    sourceEvidenceIds: Object.freeze([...new Set(evidenceIds)]),
    confidence,
  });
}

function ppaRecurringDriver(result, driver) {
  const refund = findCurrentEvidence(result, "DE.tariff_refund", driver.period);
  const share = findCurrentEvidence(result, "DE.ppa_tariff_refund_share", driver.period);
  if (!refund || !share) return null;
  return {
    value: driver.value - refund.value * share.value / 100,
    evidenceIds: [driver.id, refund.id, share.id],
    trace: `${driver.value} - (${refund.value} × ${share.value}%) = ${(driver.value - refund.value * share.value / 100).toFixed(1)} USDm recurring Q2 PPA operating profit`,
  };
}

function epsRecurringDriver(result, driver) {
  const refund = findCurrentEvidence(result, "DE.tariff_refund", driver.period);
  const pretax = findCurrentEvidence(result, "DE.pretax_income", driver.period);
  const tax = findCurrentEvidence(result, "DE.income_tax_provision", driver.period);
  const shares = findCurrentEvidence(result, "DE.diluted_shares", driver.period);
  if (!refund || !pretax || !tax || !shares || pretax.value === 0 || shares.value === 0) return null;
  const effectiveTaxRate = tax.value / pretax.value;
  const afterTaxRefundPerShare = refund.value * (1 - effectiveTaxRate) / shares.value;
  return {
    value: driver.value - afterTaxRefundPerShare,
    evidenceIds: [driver.id, refund.id, pretax.id, tax.id, shares.id],
    trace: `${driver.value} - [${refund.value} × (1 - ${tax.value} ÷ ${pretax.value}) ÷ ${shares.value}] = ${(driver.value - afterTaxRefundPerShare).toFixed(3)} recurring Q2 diluted EPS`,
  };
}

function forecastMetric({ company, result, metric, dataset, selection, backtestRecords, asOf }) {
  const guide = findCurrentEvidence(
    result,
    metric.id,
    company.period,
    (evidence) =>
      evidence.evidenceType === "MANAGEMENT_GUIDANCE" && evidence.qualifier !== "SEQUENTIAL_CHANGE",
  );
  const sequential = findCurrentEvidence(
    result,
    metric.id,
    company.period,
    (evidence) => evidence.qualifier === "SEQUENTIAL_CHANGE",
  );
  const driverPeriod = predecessorPeriod(company.period);
  const driver = findCurrentEvidence(
    result,
    metric.id,
    driverPeriod,
    (evidence) => evidence.evidenceType === "REPORTED_ACTUAL",
  );
  const previous = previousTarget(dataset, metric.id);
  if (!previous) throw new Error(`No previous-period baseline for ${metric.id}`);

  let point;
  let methodId;
  let evidenceIds;
  let trace;
  let interval;
  let assumptionStatement;
  let rationale;
  let confidence;
  let selectionReason = selection.reason;
  let recipeId;
  let recipeInputs;
  let recipeInputEvidence;

  const useDirectGuide = guide && (
    selection.selectedMethodId === "GUIDANCE_MIDPOINT" ||
    metric.id === "HAS.pre_exceptional_operating_profit"
  );
  if (useDirectGuide) {
    recipeId = Number.isFinite(guide.rangeLow) && Number.isFinite(guide.rangeHigh) && guide.qualifier !== "TOP_OF_RANGE"
      ? "guidance-midpoint"
      : "guidance-point";
    recipeInputs = recipeId === "guidance-midpoint"
      ? { rangeLow: guide.rangeLow, rangeHigh: guide.rangeHigh, outputDigits: digitsForUnit(metric.unit) }
      : { guidancePoint: guide.value, outputDigits: digitsForUnit(metric.unit) };
    recipeInputEvidence = Object.fromEntries(
      Object.keys(recipeInputs).map((name) => [name, name === "outputDigits" ? [] : [guide.id]]),
    );
    point = evaluateRecipe(recipeId, recipeInputs).pointEstimate;
    methodId = guide.qualifier === "TOP_OF_RANGE" ? "MANAGEMENT_GUIDANCE_TOP" : "GUIDANCE_MIDPOINT";
    evidenceIds = [guide.id];
    trace = [`Management guidance ${guide.rangeLow ?? guide.value}–${guide.rangeHigh ?? guide.value} ${guide.unit}; selected point ${guide.value}.`];
    interval = Number.isFinite(guide.rangeLow) && Number.isFinite(guide.rangeHigh)
      ? Object.freeze({ low: guide.rangeLow, high: guide.rangeHigh })
      : intervalAround(point, modelError(backtestRecords, metric.id, methodId, point, metric.unit), metric.unit);
    assumptionStatement = guide.qualifier === "TOP_OF_RANGE"
      ? "The reported result reaches management's explicitly stated top of the current consensus range."
      : "The reported result remains centered on the latest authoritative management outlook.";
    selectionReason = selection.selectedMethodId === "GUIDANCE_MIDPOINT"
      ? selection.reason
      : "Explicit current management guidance is the simplest available forward-looking rule; the historical corpus was insufficient to select it by backtest.";
    rationale = selectionReason;
    confidence = 0.85;
  } else if (sequential && driver && (
    selection.selectedMethodId === "SEQUENTIAL_GUIDANCE_BRIDGE" || metric.id === "ADI.adjusted_gross_margin"
  )) {
    recipeId = "sequential-change";
    recipeInputs = { currentActual: driver.value, changeBps: sequential.value, outputDigits: digitsForUnit(metric.unit) };
    recipeInputEvidence = { currentActual: [driver.id], changeBps: [sequential.id], outputDigits: [] };
    point = evaluateRecipe(recipeId, recipeInputs).pointEstimate;
    methodId = "SEQUENTIAL_GUIDANCE_BRIDGE";
    evidenceIds = [driver.id, sequential.id];
    trace = [`${driver.value}% + (${sequential.value} bps ÷ 100) = ${point}%`];
    interval = intervalAround(point, modelError(backtestRecords, metric.id, methodId, point, metric.unit), metric.unit);
    assumptionStatement = "Management's stated sequential margin bridge is applied to the reported Q2 adjusted margin.";
    selectionReason = `${selection.reason}; the current point uses management's more specific 50 bps sequential bridge.`;
    rationale = "This uses the directly stated one-time benefit, mix, and utilization bridge rather than extrapolating Q2 margin.";
    confidence = 0.82;
  } else if (selection.selectedMethodId === "IN_PERIOD_CADENCE" && driver) {
    const pairs = historicalPairs(dataset, metric.id, company.period);
    if (pairs.length === 0) throw new Error(`No historical cadence pairs for ${metric.id}`);
    let driverValue = driver.value;
    evidenceIds = [driver.id, ...pairs.flatMap((pair) => [pair.target.sourceEvidenceId, pair.driver.sourceEvidenceId])];
    trace = [];
    if (metric.id === "DE.ppa_operating_profit") {
      const recurring = ppaRecurringDriver(result, driver);
      if (!recurring) throw new Error("Deere PPA cadence requires cited tariff-refund allocation evidence");
      driverValue = recurring.value;
      evidenceIds.push(...recurring.evidenceIds);
      trace.push(recurring.trace);
    }
    if (metric.id === "DE.diluted_eps") {
      const recurring = epsRecurringDriver(result, driver);
      if (!recurring) throw new Error("Deere EPS cadence requires cited tax and diluted-share evidence");
      driverValue = recurring.value;
      evidenceIds.push(...recurring.evidenceIds);
      trace.push(recurring.trace);
    }
    recipeId = "in-period-cadence";
    recipeInputs = {
      driverValue,
      historicalTransforms: pairs.map((pair) => pair.transform),
      transformMode: metric.unit === "%" ? "ADDITIVE" : "MULTIPLICATIVE",
      outputDigits: digitsForUnit(metric.unit),
    };
    recipeInputEvidence = {
      driverValue: [...evidenceIds],
      historicalTransforms: pairs.flatMap((pair) => [pair.target.sourceEvidenceId, pair.driver.sourceEvidenceId]),
      transformMode: [],
      outputDigits: [],
    };
    point = evaluateRecipe(recipeId, recipeInputs).pointEstimate;
    const central = median(pairs.map((pair) => pair.transform));
    methodId = "IN_PERIOD_CADENCE";
    trace.push(
      metric.unit === "%"
        ? `${driverValue} + median historical in-period change ${central.toFixed(4)} = ${point}`
        : `${driverValue} × median historical in-period ratio ${central.toFixed(4)} = ${point}`,
    );
    interval = intervalAround(point, modelError(backtestRecords, metric.id, methodId, point, metric.unit), metric.unit);
    assumptionStatement = "The median historical in-period cadence remains a reasonable central case for the target period.";
    rationale = selection.reason;
    confidence = 0.68;
  } else {
    recipeId = "previous-actual";
    recipeInputs = { previousActual: previous.value, outputDigits: digitsForUnit(metric.unit) };
    recipeInputEvidence = { previousActual: [previous.sourceEvidenceId], outputDigits: [] };
    point = evaluateRecipe(recipeId, recipeInputs).pointEstimate;
    methodId = "PREVIOUS_ACTUAL";
    evidenceIds = [previous.sourceEvidenceId];
    trace = [`No backtested adjustment beat the simple baseline; carry forward ${previous.period} actual ${previous.value} ${previous.unit}.`];
    interval = intervalAround(point, modelError(backtestRecords, metric.id, methodId, point, metric.unit), metric.unit);
    assumptionStatement = "The prior target-period actual is retained because tested adjustments did not improve the matched walk-forward score.";
    rationale = selection.reason;
    confidence = 0.55;
  }

  point = roundForUnit(point, metric.unit);
  const uniqueEvidenceIds = Object.freeze([...new Set(evidenceIds)]);
  const assumption = makeAssumption({
    ticker: company.ticker,
    metricId: metric.id,
    asOf,
    statement: assumptionStatement,
    rationale,
    evidenceIds: uniqueEvidenceIds,
    confidence,
  });
  const sensitivityRadius = Math.max((interval.high - interval.low) / 4, metric.unit === "%" ? 0.25 : 0.01);
  const sensitivityDrivers = Object.freeze([Object.freeze({
    name: SENSITIVITY_NAMES[metric.id],
    downsideEstimate: roundForUnit(point - sensitivityRadius, metric.unit),
    baseEstimate: point,
    upsideEstimate: roundForUnit(point + sensitivityRadius, metric.unit),
  })]);
  const forecast = assertContract("Forecast", {
    id: stableId([company.ticker, company.period, metric.id, asOf, MODEL_VERSION]),
    ticker: company.ticker,
    period: company.period,
    metricId: metric.id,
    asOf: timestamp(asOf),
    pointEstimate: point,
    unit: metric.unit,
    accountingBasis: metric.accountingBasis,
    methodId,
    evidenceIds: uniqueEvidenceIds,
    assumptionIds: Object.freeze([assumption.id]),
    calculationTrace: Object.freeze(trace),
    modelVersion: MODEL_VERSION,
    interval,
    sensitivityDrivers,
    counterargument: COUNTERARGUMENTS[company.ticker],
    selectionReason,
    recipeId,
    formulaVersion: "forecast-recipes-v1",
    recipeInputs: Object.freeze(recipeInputs),
    recipeInputEvidence: Object.freeze(
      Object.fromEntries(Object.entries(recipeInputEvidence).map(([name, ids]) => [name, Object.freeze([...new Set(ids)])])),
    ),
  });
  return { forecast: Object.freeze(forecast), assumption: Object.freeze(assumption) };
}

export function buildChallengeForecasts({ companies, evidenceResults, dataset, selections, backtestRecords, asOf }) {
  const resultsByTicker = new Map(evidenceResults.map((result) => [result.ticker, result]));
  const knownEvidence = evidenceById(evidenceResults);
  const forecasts = [];
  const assumptions = [];
  for (const company of companies) {
    const result = resultsByTicker.get(company.ticker);
    if (!result) throw new Error(`Missing current evidence for ${company.ticker}`);
    for (const metric of metricsForTicker(company.ticker)) {
      const selection = selections.find((item) => item.metricId === metric.id);
      const output = forecastMetric({
        company,
        result,
        metric,
        dataset,
        selection,
        backtestRecords,
        asOf,
      });
      for (const evidenceId of output.forecast.evidenceIds) {
        const isHistorical = dataset.labels.some((label) => label.sourceEvidenceId === evidenceId) ||
          dataset.driverActuals.some((actual) => actual.sourceEvidenceId === evidenceId);
        if (!knownEvidence.has(evidenceId) && !isHistorical) {
          throw new Error(`${output.forecast.metricId} cites unknown evidence ${evidenceId}`);
        }
      }
      forecasts.push(output.forecast);
      assumptions.push(output.assumption);
    }
  }
  return Object.freeze({
    asOf: timestamp(asOf),
    modelVersion: MODEL_VERSION,
    forecasts: Object.freeze(forecasts),
    assumptions: Object.freeze(assumptions),
  });
}
