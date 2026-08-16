import { assertNoLeakage } from "../backtesting/leakage.mjs";
import { evaluateForecast } from "../backtesting/scoring.mjs";
import { METRIC_CATALOG } from "../config/metric-catalog.mjs";

export const MODEL_VERSION = "metric-models-v1";

function average(values) {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function median(values) {
  if (values.length === 0) throw new TypeError("Median requires at least one value");
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
}

export function predecessorPeriod(period) {
  if (/^FY20\d{2}Q2$/.test(period)) return period.replace(/Q2$/, "Q1");
  if (/^FY20\d{2}Q3$/.test(period)) return period.replace(/Q3$/, "Q2");
  if (/^FY20\d{2}$/.test(period)) return `${period}H1`;
  return null;
}

function evidenceReference(item) {
  return Object.freeze({
    id: item.sourceEvidenceId ?? item.id,
    publishedAt: item.releasedAt ?? item.publishedAt,
    sourceLocator: item.sourceLocator,
  });
}

function round(value) {
  return Number(value.toFixed(8));
}

function cadenceTransform(target, driver, unit) {
  if (unit === "%") return target - driver;
  return driver === 0 ? null : target / driver;
}

export function applyCadenceTransform(driver, transforms, unit) {
  const central = median(transforms);
  return round(unit === "%" ? driver + central : driver * central);
}

function makeRecord({ methodId, label, forecast, evidence, previousActual, interval = null }) {
  assertNoLeakage({ cutoff: label.releasedAt, evidence });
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
    interval,
    inputEvidence: Object.freeze(evidence),
    evaluation: evaluateForecast({
      forecast,
      actual: label.value,
      benchmark: previousActual,
      unit: label.unit,
      previousActual,
      interval,
    }),
  });
}

function priorTarget(dataset, label) {
  return dataset.labels
    .filter(
      (candidate) =>
        candidate.metricId === label.metricId &&
        candidate.fiscalYear < label.fiscalYear &&
        candidate.releasedAt < label.releasedAt,
    )
    .sort((left, right) => left.fiscalYear - right.fiscalYear)
    .at(-1);
}

function cadenceBacktests(dataset) {
  const records = [];
  for (const label of dataset.labels) {
    const predecessor = predecessorPeriod(label.period);
    const currentDriver = dataset.driverActuals.find(
      (actual) =>
        actual.metricId === label.metricId &&
        actual.period === predecessor &&
        actual.releasedAt < label.releasedAt,
    );
    const previous = priorTarget(dataset, label);
    if (!currentDriver || !previous) continue;

    const historicalPairs = dataset.labels
      .filter(
        (target) =>
          target.metricId === label.metricId &&
          target.fiscalYear < label.fiscalYear &&
          target.releasedAt < label.releasedAt,
      )
      .map((target) => {
        const driver = dataset.driverActuals.find(
          (candidate) =>
            candidate.metricId === label.metricId &&
            candidate.period === predecessorPeriod(target.period) &&
            candidate.releasedAt < label.releasedAt,
        );
        const transform = driver ? cadenceTransform(target.value, driver.value, label.unit) : null;
        return { target, driver, transform };
      })
      .filter((pair) => Number.isFinite(pair.transform));
    if (historicalPairs.length === 0) continue;
    const forecast = applyCadenceTransform(
      currentDriver.value,
      historicalPairs.map((pair) => pair.transform),
      label.unit,
    );
    const evidence = [
      evidenceReference(currentDriver),
      ...historicalPairs.flatMap((pair) => [
        evidenceReference(pair.target),
        evidenceReference(pair.driver),
      ]),
    ];
    records.push(
      makeRecord({
        methodId: "IN_PERIOD_CADENCE",
        label,
        forecast,
        evidence,
        previousActual: previous.value,
      }),
    );
  }
  return records;
}

function sequentialGuidanceBacktests(dataset) {
  const records = [];
  for (const label of dataset.labels) {
    const guidance = dataset.guidanceEvidence
      .filter(
        (item) =>
          item.metricId === label.metricId &&
          item.period === label.period &&
          item.qualifier === "SEQUENTIAL_CHANGE" &&
          item.unit === "bps" &&
          item.publishedAt < label.releasedAt,
      )
      .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))[0];
    const driver = dataset.driverActuals.find(
      (actual) =>
        actual.metricId === label.metricId &&
        actual.period === predecessorPeriod(label.period) &&
        actual.releasedAt < label.releasedAt,
    );
    const previous = priorTarget(dataset, label);
    if (!guidance || !driver || !previous) continue;
    records.push(
      makeRecord({
        methodId: "SEQUENTIAL_GUIDANCE_BRIDGE",
        label,
        forecast: round(driver.value + guidance.value / 100),
        evidence: [evidenceReference(driver), evidenceReference(guidance)],
        previousActual: previous.value,
      }),
    );
  }
  return records;
}

export function runCandidateModelBacktests(dataset) {
  return Object.freeze(
    [...cadenceBacktests(dataset), ...sequentialGuidanceBacktests(dataset)].sort(
      (left, right) =>
        left.metricId.localeCompare(right.metricId) ||
        left.targetPeriod.localeCompare(right.targetPeriod) ||
        left.methodId.localeCompare(right.methodId),
    ),
  );
}

function matchedComparison(candidateRecords, previousRecords) {
  const previousByPeriod = new Map(previousRecords.map((record) => [record.targetPeriod, record]));
  const matched = candidateRecords.filter((record) => previousByPeriod.has(record.targetPeriod));
  return {
    observations: matched.length,
    candidateScore: average(matched.map((record) => record.evaluation.proxyRelativeScore)),
    previousScore: average(
      matched.map((record) => previousByPeriod.get(record.targetPeriod).evaluation.proxyRelativeScore),
    ),
  };
}

export function selectForecastMethods({ baselineRecords, candidateRecords }) {
  const allCandidates = [
    ...baselineRecords.filter((record) => record.methodId === "GUIDANCE_MIDPOINT"),
    ...candidateRecords,
  ];
  return Object.freeze(
    METRIC_CATALOG.map((metric) => {
      const previous = baselineRecords.filter(
        (record) => record.metricId === metric.id && record.methodId === "PREVIOUS_ACTUAL",
      );
      const methods = [...new Set(
        allCandidates.filter((record) => record.metricId === metric.id).map((record) => record.methodId),
      )];
      const comparisons = methods
        .map((methodId) => {
          const comparison = matchedComparison(
            allCandidates.filter(
              (record) => record.metricId === metric.id && record.methodId === methodId,
            ),
            previous,
          );
          return { methodId, ...comparison };
        })
        .filter(
          (comparison) =>
            comparison.observations >= 2 && comparison.candidateScore < comparison.previousScore,
        )
        .sort(
          (left, right) =>
            left.candidateScore - right.candidateScore || right.observations - left.observations,
        );
      const winner = comparisons[0];
      return Object.freeze({
        metricId: metric.id,
        selectedMethodId: winner?.methodId ?? "PREVIOUS_ACTUAL",
        observations: winner?.observations ?? previous.length,
        selectedProxyScore: winner?.candidateScore ?? average(previous.map((r) => r.evaluation.proxyRelativeScore)),
        matchedPreviousProxyScore: winner?.previousScore ?? average(previous.map((r) => r.evaluation.proxyRelativeScore)),
        reason: winner
          ? `${winner.methodId} improved matched proxy score from ${winner.previousScore.toFixed(3)} to ${winner.candidateScore.toFixed(3)}`
          : "No candidate with at least two walk-forward observations beat previous actual",
      });
    }),
  );
}

export function selectedBacktestPortfolio({ baselineRecords, candidateRecords, selections }) {
  const candidates = [...baselineRecords, ...candidateRecords];
  const selected = [];
  for (const previous of baselineRecords.filter((record) => record.methodId === "PREVIOUS_ACTUAL")) {
    const methodId = selections.find((item) => item.metricId === previous.metricId).selectedMethodId;
    selected.push(
      candidates.find(
        (record) =>
          record.metricId === previous.metricId &&
          record.targetPeriod === previous.targetPeriod &&
          record.methodId === methodId,
      ) ?? previous,
    );
  }
  return Object.freeze({
    records: Object.freeze(selected),
    meanProxyRelativeScore: average(selected.map((record) => record.evaluation.proxyRelativeScore)),
    previousActualMeanProxyRelativeScore: average(
      baselineRecords
        .filter((record) => record.methodId === "PREVIOUS_ACTUAL")
        .map((record) => record.evaluation.proxyRelativeScore),
    ),
  });
}
