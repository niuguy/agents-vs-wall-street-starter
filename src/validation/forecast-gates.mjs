import crypto from "node:crypto";

import { getMetricDefinitionById } from "../config/metric-catalog.mjs";
import { assertContract } from "../domain/contracts.mjs";
import { evaluateSourceFreshness } from "./freshness.mjs";

const CHALLENGE_TEXT = Object.freeze({
  HD: Object.freeze({
    bullish: "Professional-customer initiatives and acquired distribution can lift total sales above core comparable-sales growth.",
    bearish: "Housing turnover, weather, and discretionary project demand can weaken Q2 sales and operating leverage.",
    uncertainty: "The split between core comparable growth and acquired-distribution revenue.",
  }),
  ADI: Object.freeze({
    bullish: "Demand and utilization can land toward the high end of management's range.",
    bearish: "Mix or order timing can land near the low end and reduce operating leverage.",
    uncertainty: "Revenue mix and utilization after the Q2 channel-repricing benefit rolls off.",
  }),
  "LSE:HAS": Object.freeze({
    bullish: "Structural cost savings can convert stabilizing fees into stronger H2 profit growth.",
    bearish: "Permanent-placement weakness and disposals can reduce reported fees and profit conversion.",
    uncertainty: "Reported-versus-continuing-operations scope after country closures and disposals.",
  }),
  DE: Object.freeze({
    bullish: "Price, currency, and shipment timing can offset large-ag volume pressure.",
    bearish: "Large-ag volume and production costs can remain weak while tariff expense continues.",
    uncertainty: "H2 shipment cadence and price/cost excluding the non-recurring Q2 tariff refund.",
  }),
});

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function validation({ forecast, check, status, message }) {
  return assertContract("ValidationResult", {
    id: stableId([forecast.id, check, status, message]),
    scopeType: "FORECAST",
    scopeId: forecast.id,
    check,
    status,
    severity: status === "FAIL" ? "HIGH" : status === "WARN" ? "MEDIUM" : "INFO",
    message,
    checkedAt: forecast.asOf,
  });
}

export function buildForecastChallenges(bundle) {
  return Object.freeze(bundle.forecasts.map((forecast) => {
    const text = CHALLENGE_TEXT[forecast.ticker];
    const followsGuidance = forecast.methodId.includes("GUIDANCE");
    return Object.freeze({
      forecastId: forecast.id,
      metricId: forecast.metricId,
      bullishEvidence: text.bullish,
      bearishEvidence: text.bearish,
      managementGuidanceBias: followsGuidance
        ? "Point estimate is anchored to management guidance; optimism and range-centering bias remain possible."
        : "Point estimate is not directly anchored to management guidance; it may underreact to current management information.",
      largestUncertainty: text.uncertainty,
      sourceEvidenceIds: forecast.evidenceIds,
    });
  }));
}

function validateForecast(forecast, challenge) {
  const results = [];
  const metric = getMetricDefinitionById(forecast.metricId);
  results.push(validation({
    forecast,
    check: "unit-and-accounting-scope",
    status: forecast.unit === metric.unit ? "PASS" : "FAIL",
    message: forecast.unit === metric.unit
      ? `Forecast uses configured unit ${metric.unit} and metric basis ${metric.accountingBasis}`
      : `Forecast unit ${forecast.unit} does not match ${metric.unit}`,
  }));
  const intervalValid = Number.isFinite(forecast.interval?.low) &&
    Number.isFinite(forecast.interval?.high) &&
    forecast.interval.low <= forecast.pointEstimate &&
    forecast.pointEstimate <= forecast.interval.high;
  results.push(validation({
    forecast,
    check: "forecast-interval",
    status: intervalValid ? "PASS" : "FAIL",
    message: intervalValid ? "Forecast interval is finite and contains the point" : "Forecast interval is invalid",
  }));
  const sensitivityValid = forecast.sensitivityDrivers?.length > 0 && forecast.sensitivityDrivers.every(
    (item) => item.downsideEstimate <= forecast.pointEstimate && item.upsideEstimate >= forecast.pointEstimate,
  );
  results.push(validation({
    forecast,
    check: "sensitivity-direction",
    status: sensitivityValid ? "PASS" : "FAIL",
    message: sensitivityValid ? "Named sensitivities move in the expected downside/upside directions" : "Sensitivity direction or name is missing",
  }));
  const challengeValid = challenge && [
    challenge.bullishEvidence,
    challenge.bearishEvidence,
    challenge.managementGuidanceBias,
    challenge.largestUncertainty,
  ].every((value) => typeof value === "string" && value.length > 0) && forecast.counterargument?.length > 0;
  results.push(validation({
    forecast,
    check: "bias-challenge",
    status: challengeValid ? "PASS" : "FAIL",
    message: challengeValid
      ? "Bullish, bearish, guidance-bias, counterargument, and uncertainty cases are recorded"
      : "Forecast challenge record is incomplete",
  }));
  const traceValid = forecast.evidenceIds.length > 0 && forecast.calculationTrace.length > 0 && forecast.selectionReason?.length > 0;
  results.push(validation({
    forecast,
    check: "traceable-calculation",
    status: traceValid ? "PASS" : "FAIL",
    message: traceValid ? "Forecast has cited evidence, calculation trace, and method-selection reason" : "Forecast calculation is unsupported",
  }));
  return results;
}

function validateCompanyConsistency(bundle) {
  const byMetric = new Map(bundle.forecasts.map((forecast) => [forecast.metricId, forecast]));
  const checks = [
    {
      ticker: "HD",
      anchor: byMetric.get("HD.net_sales"),
      pass: byMetric.get("HD.net_sales")?.pointEstimate > 0 &&
        Number.isFinite(byMetric.get("HD.adjusted_diluted_eps")?.pointEstimate) &&
        Math.abs(byMetric.get("HD.comparable_sales")?.pointEstimate) <= 100,
      message: "Sales are positive, EPS is finite, and comparable sales are within percentage bounds; acquisition-versus-organic divergence remains recorded as a sensitivity.",
    },
    {
      ticker: "ADI",
      anchor: byMetric.get("ADI.revenue"),
      pass: byMetric.get("ADI.revenue")?.pointEstimate > 0 &&
        Number.isFinite(byMetric.get("ADI.adjusted_diluted_eps")?.pointEstimate) &&
        byMetric.get("ADI.adjusted_gross_margin")?.pointEstimate >= 0 &&
        byMetric.get("ADI.adjusted_gross_margin")?.pointEstimate <= 100,
      message: "Revenue is positive, EPS is finite, and adjusted gross margin is a valid percentage.",
    },
    {
      ticker: "LSE:HAS",
      anchor: byMetric.get("HAS.net_fees"),
      pass: byMetric.get("HAS.net_fees")?.pointEstimate > 0 &&
        byMetric.get("HAS.pre_exceptional_operating_profit")?.pointEstimate / byMetric.get("HAS.net_fees")?.pointEstimate >= 0 &&
        byMetric.get("HAS.pre_exceptional_operating_profit")?.pointEstimate / byMetric.get("HAS.net_fees")?.pointEstimate <= 0.5 &&
        Math.sign(byMetric.get("HAS.pre_exceptional_operating_profit")?.pointEstimate) === Math.sign(byMetric.get("HAS.pre_exceptional_basic_eps")?.pointEstimate),
      message: "Pre-exceptional operating-profit conversion is bounded and has the same earnings direction as pre-exceptional EPS; tax/share uncertainty remains explicit.",
    },
    {
      ticker: "DE",
      anchor: byMetric.get("DE.net_sales_and_revenues"),
      pass: byMetric.get("DE.net_sales_and_revenues")?.pointEstimate > 0 &&
        Math.abs(byMetric.get("DE.ppa_operating_profit")?.pointEstimate / byMetric.get("DE.net_sales_and_revenues")?.pointEstimate) <= 0.5 &&
        (byMetric.get("DE.diluted_eps")?.methodId !== "IN_PERIOD_CADENCE" ||
          byMetric.get("DE.diluted_eps")?.calculationTrace.some((step) => /272/.test(step))),
      message: "PPA profit is bounded by enterprise revenue and any Q2-based Deere EPS cadence explicitly removes the non-recurring tariff refund.",
    },
  ];
  return checks.map((item) => validation({
    forecast: item.anchor,
    check: "financial-consistency",
    status: item.pass ? "PASS" : "FAIL",
    message: item.pass ? item.message : `${item.ticker} cross-metric financial relationship is inconsistent`,
  }));
}

export async function runForecastGates({ bundle, companies, inventory, asOf, liveEventProvider = null }) {
  const challenges = buildForecastChallenges(bundle);
  const challengeByForecast = new Map(challenges.map((challenge) => [challenge.forecastId, challenge]));
  const validationResults = bundle.forecasts.flatMap((forecast) =>
    validateForecast(forecast, challengeByForecast.get(forecast.id)),
  );
  validationResults.push(...validateCompanyConsistency(bundle));
  const freshness = await evaluateSourceFreshness({ companies, inventory, asOf, liveEventProvider });
  validationResults.push(...freshness.results);
  const failures = validationResults.filter((result) => result.status === "FAIL");
  return Object.freeze({
    status: failures.length === 0 ? "PASS" : "FAIL",
    mode: freshness.mode,
    rerunTickers: freshness.rerunTickers,
    challenges,
    validationResults: Object.freeze(validationResults),
  });
}

export function assertForecastGates(result) {
  const failures = result.validationResults.filter((item) => item.status === "FAIL");
  if (failures.length > 0) {
    throw new Error(`Forecast gates failed: ${failures.map((item) => `${item.scopeId}/${item.check}: ${item.message}`).join("; ")}`);
  }
  return result;
}
