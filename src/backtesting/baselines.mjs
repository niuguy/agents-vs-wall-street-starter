import { assertNoLeakage } from "./leakage.mjs";
import { evaluateForecast } from "./scoring.mjs";

function median(values) {
  if (values.length === 0) throw new TypeError("Median requires at least one value");
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
}

function round(value) {
  return Number(value.toFixed(8));
}

function seasonalForecast(labels, unit) {
  if (labels.length < 2) return null;
  const ordered = [...labels].sort((left, right) => left.fiscalYear - right.fiscalYear);
  const changes = [];
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1].value;
    const current = ordered[index].value;
    if (unit === "%") changes.push(current - previous);
    else if (previous !== 0) changes.push(current / previous);
  }
  if (changes.length === 0) return null;
  const latest = ordered.at(-1).value;
  return round(unit === "%" ? latest + median(changes) : latest * median(changes));
}

function evidenceReference(label) {
  return {
    id: label.sourceEvidenceId,
    publishedAt: label.releasedAt,
    sourceLocator: label.sourceLocator,
  };
}

function makeRecord({ methodId, label, forecast, evidence, benchmark, previousActual, interval }) {
  assertNoLeakage({ cutoff: label.releasedAt, evidence });
  if (!Number.isFinite(forecast)) throw new TypeError(`${methodId} produced a non-finite forecast`);
  return Object.freeze({
    id: `${label.id}:${methodId}`,
    ticker: label.ticker,
    metricId: label.metricId,
    targetPeriod: label.period,
    cutoff: label.releasedAt,
    methodId,
    forecast,
    actual: label.value,
    unit: label.unit,
    interval: interval ?? null,
    inputEvidence: Object.freeze(evidence),
    evaluation: evaluateForecast({
      forecast,
      actual: label.value,
      benchmark,
      unit: label.unit,
      previousActual,
      interval,
    }),
  });
}

export function runBaselineBacktests(dataset) {
  const records = [];
  const metricIds = [...new Set(dataset.labels.map((label) => label.metricId))];
  for (const metricId of metricIds) {
    const labels = dataset.labels
      .filter((label) => label.metricId === metricId)
      .sort((left, right) => left.fiscalYear - right.fiscalYear);
    for (const label of labels) {
      const available = labels.filter(
        (candidate) =>
          candidate.fiscalYear < label.fiscalYear && candidate.releasedAt < label.releasedAt,
      );
      if (available.length === 0) continue;
      const previous = available.at(-1);
      const priorEvidence = available.map(evidenceReference);
      records.push(
        makeRecord({
          methodId: "PREVIOUS_ACTUAL",
          label,
          forecast: previous.value,
          evidence: [evidenceReference(previous)],
          benchmark: previous.value,
          previousActual: previous.value,
        }),
      );

      const trendForecast = seasonalForecast(available, label.unit);
      if (trendForecast !== null) {
        records.push(
          makeRecord({
            methodId: "SEASONAL_TREND",
            label,
            forecast: trendForecast,
            evidence: priorEvidence,
            benchmark: previous.value,
            previousActual: previous.value,
          }),
        );
      }

      const guidance = dataset.guidanceEvidence
        .filter(
          (evidence) =>
            evidence.metricId === metricId &&
            evidence.period === label.period &&
            evidence.publishedAt < label.releasedAt &&
            evidence.unit === label.unit &&
            evidence.accountingBasis === label.accountingBasis,
        )
        .sort(
          (left, right) =>
            right.publishedAt.localeCompare(left.publishedAt) ||
            (right.sourceAuthority ?? 0) - (left.sourceAuthority ?? 0),
        )[0];
      if (guidance) {
        records.push(
          makeRecord({
            methodId: "GUIDANCE_MIDPOINT",
            label,
            forecast: guidance.value,
            evidence: [guidance],
            benchmark: previous.value,
            previousActual: previous.value,
            interval:
              Number.isFinite(guidance.rangeLow) && Number.isFinite(guidance.rangeHigh)
                ? { low: guidance.rangeLow, high: guidance.rangeHigh }
                : null,
          }),
        );
      }
    }
  }
  return Object.freeze(
    records.sort(
      (left, right) =>
        left.metricId.localeCompare(right.metricId) ||
        left.targetPeriod.localeCompare(right.targetPeriod) ||
        left.methodId.localeCompare(right.methodId),
    ),
  );
}

function average(values) {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function summarizeBacktests(records) {
  const methods = [...new Set(records.map((record) => record.methodId))];
  return Object.freeze(
    methods.map((methodId) => {
      const matching = records.filter((record) => record.methodId === methodId);
      const percentages = matching.map((record) => record.evaluation.percentageError).filter(Number.isFinite);
      const directions = matching
        .map((record) => record.evaluation.directionalAccuracy)
        .filter((value) => value !== null);
      const coverage = matching
        .map((record) => record.evaluation.intervalCoverage)
        .filter((value) => value !== null);
      return Object.freeze({
        methodId,
        observations: matching.length,
        meanAbsoluteError: average(matching.map((record) => record.evaluation.absoluteError)),
        meanAbsolutePercentageError: average(percentages),
        meanProxyRelativeScore: average(
          matching.map((record) => record.evaluation.proxyRelativeScore),
        ),
        directionalAccuracy: directions.length
          ? directions.filter(Boolean).length / directions.length
          : null,
        intervalCoverage: coverage.length ? coverage.filter(Boolean).length / coverage.length : null,
      });
    }),
  );
}
