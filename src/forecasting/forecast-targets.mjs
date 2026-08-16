import crypto from "node:crypto";

import { buildCompanySpecs } from "../config/company-specs.mjs";
import { assertContract } from "../domain/contracts.mjs";
import { median, MODEL_VERSION, predecessorPeriod } from "./model-comparison.mjs";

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

export function forecastTimestamp(asOf) {
  return /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${asOf}T23:59:59.999Z` : new Date(asOf).toISOString();
}

export function digitsForUnit(unit) {
  return unit === "USDm" ? 0 : unit === "GBPm" || unit === "%" ? 1 : 2;
}

function historicalPairs(dataset, metricId, targetPeriod) {
  return dataset.labels
    .filter((target) => target.metricId === metricId)
    .map((target) => {
      const driver = dataset.driverActuals.find((actual) =>
        actual.metricId === metricId && actual.period === predecessorPeriod(target.period));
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

function findCurrentEvidence(result, metricId, period, predicate = () => true) {
  return result.selected
    .filter((evidence) => evidence.metricId === metricId && evidence.period === period && predicate(evidence))
    .sort((left, right) =>
      right.publishedAt.localeCompare(left.publishedAt) ||
      (right.sourceAuthority ?? 0) - (left.sourceAuthority ?? 0))[0];
}

function historicalEvidence(item) {
  return Object.freeze({
    id: item.sourceEvidenceId,
    metricId: item.metricId,
    period: item.period,
    value: item.value,
    unit: item.unit,
    accountingBasis: item.accountingBasis ?? "UNSPECIFIED",
    publishedAt: item.releasedAt ?? item.publishedAt,
    sourceLocator: item.sourceLocator,
    evidenceType: item.evidenceType ?? "REPORTED_ACTUAL",
    historical: true,
  });
}

function makeAssumption({ target, asOf, statement, rationale, evidenceIds, confidence }) {
  return Object.freeze(assertContract("Assumption", {
    id: stableId([target.ticker, target.metricId, asOf, statement]),
    ticker: target.ticker,
    metricId: target.metricId,
    asOf: forecastTimestamp(asOf),
    statement,
    rationale,
    sourceEvidenceIds: Object.freeze([...new Set(evidenceIds)]),
    confidence,
  }));
}

function recurringPpa(result, driver) {
  const refund = findCurrentEvidence(result, "DE.tariff_refund", driver.period);
  const share = findCurrentEvidence(result, "DE.ppa_tariff_refund_share", driver.period);
  if (!refund || !share) return null;
  const value = driver.value - refund.value * share.value / 100;
  return {
    value,
    evidenceIds: [driver.id, refund.id, share.id],
    trace: `${driver.value} - (${refund.value} × ${share.value}%) = ${value.toFixed(1)} USDm recurring Q2 PPA operating profit`,
  };
}

function recurringEps(result, driver) {
  const refund = findCurrentEvidence(result, "DE.tariff_refund", driver.period);
  const pretax = findCurrentEvidence(result, "DE.pretax_income", driver.period);
  const tax = findCurrentEvidence(result, "DE.income_tax_provision", driver.period);
  const shares = findCurrentEvidence(result, "DE.diluted_shares", driver.period);
  if (!refund || !pretax || !tax || !shares || pretax.value === 0 || shares.value === 0) return null;
  const value = driver.value - refund.value * (1 - tax.value / pretax.value) / shares.value;
  return {
    value,
    evidenceIds: [driver.id, refund.id, pretax.id, tax.id, shares.id],
    trace: `${driver.value} - [${refund.value} × (1 - ${tax.value} ÷ ${pretax.value}) ÷ ${shares.value}] = ${value.toFixed(3)} recurring Q2 diluted EPS`,
  };
}

function inputBindings(inputs, evidenceByInput) {
  return Object.freeze(Object.fromEntries(Object.entries(inputs).map(([name, value]) => [name, Object.freeze({
    value,
    evidenceIds: Object.freeze([...(evidenceByInput[name] ?? [])]),
  })])));
}

function prepareTarget({ companySpec, target, result, dataset, selection, backtestRecords, asOf }) {
  const guide = findCurrentEvidence(result, target.metricId, target.period, (evidence) =>
    evidence.evidenceType === "MANAGEMENT_GUIDANCE" && evidence.qualifier !== "SEQUENTIAL_CHANGE");
  const sequential = findCurrentEvidence(result, target.metricId, target.period, (evidence) =>
    evidence.qualifier === "SEQUENTIAL_CHANGE");
  const driverPeriod = predecessorPeriod(target.period);
  const driver = findCurrentEvidence(result, target.metricId, driverPeriod, (evidence) =>
    evidence.evidenceType === "REPORTED_ACTUAL");
  const previous = previousTarget(dataset, target.metricId);
  if (!previous) throw new Error(`No previous-period baseline for ${target.metricId}`);

  let recipeId;
  let inputs;
  let evidenceByInput;
  let evidenceIds;
  let methodId;
  let tracePrefix = [];
  let explicitInterval = null;
  let assumptionStatement;
  let rationale;
  let confidence;
  let selectionReason = selection.reason;
  const historicalItems = [previous];

  const useDirectGuide = guide && (
    selection.selectedMethodId === "GUIDANCE_MIDPOINT" ||
    target.metricId === "HAS.pre_exceptional_operating_profit"
  );
  if (useDirectGuide) {
    recipeId = Number.isFinite(guide.rangeLow) && Number.isFinite(guide.rangeHigh) && guide.qualifier !== "TOP_OF_RANGE"
      ? "guidance-midpoint"
      : "guidance-point";
    inputs = recipeId === "guidance-midpoint"
      ? { rangeLow: guide.rangeLow, rangeHigh: guide.rangeHigh, outputDigits: digitsForUnit(target.unit) }
      : { guidancePoint: guide.value, outputDigits: digitsForUnit(target.unit) };
    evidenceByInput = Object.fromEntries(Object.keys(inputs).map((name) => [name, name === "outputDigits" ? [] : [guide.id]]));
    evidenceIds = [guide.id];
    methodId = guide.qualifier === "TOP_OF_RANGE" ? "MANAGEMENT_GUIDANCE_TOP" : "GUIDANCE_MIDPOINT";
    tracePrefix = [`Management guidance ${guide.rangeLow ?? guide.value}–${guide.rangeHigh ?? guide.value} ${guide.unit}.`];
    explicitInterval = Number.isFinite(guide.rangeLow) && Number.isFinite(guide.rangeHigh)
      ? { low: guide.rangeLow, high: guide.rangeHigh }
      : null;
    assumptionStatement = guide.qualifier === "TOP_OF_RANGE"
      ? "The reported result reaches management's explicitly stated top of the current consensus range."
      : "The reported result remains centered on the latest authoritative management outlook.";
    selectionReason = selection.selectedMethodId === "GUIDANCE_MIDPOINT"
      ? selection.reason
      : "Explicit current management guidance is the simplest available forward-looking rule; the historical corpus was insufficient to select it by backtest.";
    rationale = selectionReason;
    confidence = 0.85;
  } else if (sequential && driver && (
    selection.selectedMethodId === "SEQUENTIAL_GUIDANCE_BRIDGE" || target.metricId === "ADI.adjusted_gross_margin"
  )) {
    recipeId = "sequential-change";
    inputs = { currentActual: driver.value, changeBps: sequential.value, outputDigits: digitsForUnit(target.unit) };
    evidenceByInput = { currentActual: [driver.id], changeBps: [sequential.id], outputDigits: [] };
    evidenceIds = [driver.id, sequential.id];
    methodId = "SEQUENTIAL_GUIDANCE_BRIDGE";
    assumptionStatement = "Management's stated sequential margin bridge is applied to the reported Q2 adjusted margin.";
    selectionReason = `${selection.reason}; the current point uses management's more specific 50 bps sequential bridge.`;
    rationale = "This uses the directly stated one-time benefit, mix, and utilization bridge rather than extrapolating Q2 margin.";
    confidence = 0.82;
  } else if (selection.selectedMethodId === "IN_PERIOD_CADENCE" && driver) {
    const pairs = historicalPairs(dataset, target.metricId, target.period);
    if (pairs.length === 0) throw new Error(`No historical cadence pairs for ${target.metricId}`);
    historicalItems.push(...pairs.flatMap((pair) => [pair.target, pair.driver]));
    let driverValue = driver.value;
    evidenceIds = [driver.id, ...pairs.flatMap((pair) => [pair.target.sourceEvidenceId, pair.driver.sourceEvidenceId])];
    if (target.metricId === "DE.ppa_operating_profit") {
      const recurring = recurringPpa(result, driver);
      if (!recurring) throw new Error("Deere PPA cadence requires cited tariff-refund allocation evidence");
      driverValue = recurring.value;
      evidenceIds.push(...recurring.evidenceIds);
      tracePrefix.push(recurring.trace);
    }
    if (target.metricId === "DE.diluted_eps") {
      const recurring = recurringEps(result, driver);
      if (!recurring) throw new Error("Deere EPS cadence requires cited tax and diluted-share evidence");
      driverValue = recurring.value;
      evidenceIds.push(...recurring.evidenceIds);
      tracePrefix.push(recurring.trace);
    }
    recipeId = "in-period-cadence";
    inputs = {
      driverValue,
      historicalTransforms: pairs.map((pair) => pair.transform),
      transformMode: target.unit === "%" ? "ADDITIVE" : "MULTIPLICATIVE",
      outputDigits: digitsForUnit(target.unit),
    };
    evidenceByInput = {
      driverValue: [...evidenceIds],
      historicalTransforms: pairs.flatMap((pair) => [pair.target.sourceEvidenceId, pair.driver.sourceEvidenceId]),
      transformMode: [],
      outputDigits: [],
    };
    methodId = "IN_PERIOD_CADENCE";
    assumptionStatement = "The median historical in-period cadence remains a reasonable central case for the target period.";
    rationale = selection.reason;
    confidence = 0.68;
  } else {
    recipeId = "previous-actual";
    inputs = { previousActual: previous.value, outputDigits: digitsForUnit(target.unit) };
    evidenceByInput = { previousActual: [previous.sourceEvidenceId], outputDigits: [] };
    evidenceIds = [previous.sourceEvidenceId];
    methodId = "PREVIOUS_ACTUAL";
    tracePrefix = [`No backtested adjustment beat the simple baseline; carry forward ${previous.period} actual ${previous.value} ${previous.unit}.`];
    assumptionStatement = "The prior target-period actual is retained because tested adjustments did not improve the matched walk-forward score.";
    rationale = selection.reason;
    confidence = 0.55;
  }

  const uniqueEvidenceIds = [...new Set(evidenceIds)];
  const evidence = [...new Map([
    ...result.selected,
    ...historicalItems.filter(Boolean).map(historicalEvidence),
  ].map((item) => [item.id, item])).values()];
  const evidenceById = new Map(evidence.map((item) => [item.id, item]));
  for (const evidenceId of uniqueEvidenceIds) {
    if (!evidenceById.has(evidenceId)) {
      const historical = [...dataset.labels, ...dataset.driverActuals]
        .find((item) => item.sourceEvidenceId === evidenceId);
      if (historical) evidence.push(historicalEvidence(historical));
    }
  }
  const assumption = makeAssumption({
    target,
    asOf,
    statement: assumptionStatement,
    rationale,
    evidenceIds: uniqueEvidenceIds,
    confidence,
  });
  const absoluteErrors = backtestRecords
    .filter((record) => record.metricId === target.metricId && record.methodId === methodId)
    .map((record) => record.evaluation.absoluteError)
    .filter(Number.isFinite);

  return Object.freeze({
    companySpec,
    targetSpec: target,
    asOf: forecastTimestamp(asOf),
    evidence: Object.freeze(evidence),
    backtestRecommendation: Object.freeze({
      selectedMethodId: selection.selectedMethodId,
      selectedRecipeId: recipeId,
      observations: selection.observations,
      reason: selectionReason,
    }),
    fallbackPlanDraft: Object.freeze({
      recipeId,
      inputBindings: inputBindings(inputs, evidenceByInput),
      evidenceIds: Object.freeze(uniqueEvidenceIds),
      assumptions: Object.freeze([Object.freeze({
        id: assumption.id,
        statement: assumption.statement,
        confidence: assumption.confidence,
      })]),
      sensitivities: Object.freeze([Object.freeze({ name: SENSITIVITY_NAMES[target.metricId], direction: "TWO_SIDED" })]),
      confidence,
    }),
    forecastMetadata: Object.freeze({
      methodId,
      tracePrefix: Object.freeze(tracePrefix),
      explicitInterval: explicitInterval ? Object.freeze(explicitInterval) : null,
      absoluteErrors: Object.freeze(absoluteErrors),
      selectionReason,
      sensitivityName: SENSITIVITY_NAMES[target.metricId],
      counterargument: COUNTERARGUMENTS[target.ticker],
      assumption,
    }),
  });
}

export function buildChallengeTargetBundle({ companies, evidenceResults, dataset, selections, backtestRecords, asOf }) {
  const companySpecs = buildCompanySpecs(companies);
  const evidenceByTicker = new Map(evidenceResults.map((result) => [result.ticker, result]));
  const targets = [];
  for (const companySpec of companySpecs) {
    const result = evidenceByTicker.get(companySpec.ticker);
    if (!result) throw new Error(`Missing current evidence for ${companySpec.ticker}`);
    for (const target of companySpec.targets) {
      const selection = selections.find((item) => item.metricId === target.metricId);
      if (!selection) throw new Error(`Missing method selection for ${target.metricId}`);
      targets.push(prepareTarget({ companySpec, target, result, dataset, selection, backtestRecords, asOf }));
    }
  }
  return Object.freeze({
    asOf: forecastTimestamp(asOf),
    modelVersion: MODEL_VERSION,
    companySpecs,
    targets: Object.freeze(targets),
  });
}

export function medianAbsoluteError(targetContext, point) {
  const values = targetContext.forecastMetadata.absoluteErrors;
  const unit = targetContext.targetSpec.unit;
  const minimum = unit === "%"
    ? 0.5
    : Math.max(Math.abs(point) * 0.03, unit.includes("share") || unit === "GBp" ? 0.1 : 0.5);
  return Math.max(values.length > 0 ? median(values) : 0, minimum);
}
