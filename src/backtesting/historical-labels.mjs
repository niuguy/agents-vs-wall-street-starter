import crypto from "node:crypto";

import { METRIC_CATALOG, metricsForTicker } from "../config/metric-catalog.mjs";
import { applyExtractionRule, rulesForTicker } from "../evidence/extraction-rules.mjs";

export const DEFAULT_HISTORY_YEARS = Object.freeze([2021, 2022, 2023, 2024, 2025]);

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

export function targetPeriodForYear(targetPeriod, year) {
  if (!/20\d{2}/.test(targetPeriod)) throw new TypeError(`Target period has no fiscal year: ${targetPeriod}`);
  return targetPeriod.replace(/20\d{2}/, String(year));
}

export function fiscalYear(period) {
  const match = period.match(/^FY(20\d{2})/);
  if (!match) throw new TypeError(`Cannot determine fiscal year from ${period}`);
  return Number(match[1]);
}

function candidateOrder(left, right) {
  const typeRank = { REPORTED_ACTUAL: 2, HISTORICAL_COMPARISON: 1 };
  return (
    (typeRank[right.evidenceType] ?? 0) - (typeRank[left.evidenceType] ?? 0) ||
    (right.sourceAuthority ?? 0) - (left.sourceAuthority ?? 0) ||
    left.publishedAt.localeCompare(right.publishedAt) ||
    left.sourceLocator.localeCompare(right.sourceLocator)
  );
}

function buildLabel(evidence) {
  const label = {
    id: stableId([evidence.ticker, evidence.metricId, evidence.period, evidence.value]),
    ticker: evidence.ticker,
    metricId: evidence.metricId,
    period: evidence.period,
    fiscalYear: fiscalYear(evidence.period),
    value: evidence.value,
    unit: evidence.unit,
    accountingBasis: evidence.accountingBasis,
    releasedAt: evidence.publishedAt,
    sourceEvidenceId: evidence.id,
    sourceDocumentId: evidence.documentId,
    sourceLocator: evidence.sourceLocator,
    labelKind:
      evidence.evidenceType === "REPORTED_ACTUAL"
        ? "CONTEMPORANEOUS_ACTUAL"
        : "LATER_REPORTED_COMPARATIVE",
  };
  for (const key of ["id", "ticker", "metricId", "period", "unit", "accountingBasis", "releasedAt", "sourceLocator"]) {
    if (typeof label[key] !== "string" || label[key].length === 0) {
      throw new TypeError(`Historical label ${key} is required`);
    }
  }
  if (!Number.isFinite(label.value)) throw new TypeError("Historical label value must be finite");
  return Object.freeze(label);
}

function reconcileLabels(candidates) {
  const groups = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.ticker}|${candidate.metricId}|${candidate.period}`;
    const group = groups.get(key) ?? [];
    group.push(candidate);
    groups.set(key, group);
  }
  const labels = [];
  const audits = [];
  for (const [key, group] of groups) {
    const ordered = [...group].sort(candidateOrder);
    const values = new Set(ordered.map((candidate) => `${candidate.value}|${candidate.unit}|${candidate.accountingBasis}`));
    if (values.size > 1) {
      throw new Error(
        `Historical label conflict for ${key}: ${ordered.map((candidate) => `${candidate.value} at ${candidate.sourceLocator}`).join(", ")}`,
      );
    }
    const label = buildLabel(ordered[0]);
    labels.push(label);
    audits.push(
      Object.freeze({
        labelId: label.id,
        candidateEvidenceIds: Object.freeze(ordered.map((candidate) => candidate.id)),
        result: ordered.length === 1 ? "single cited value" : "equivalent cited values reconciled",
      }),
    );
  }
  return { labels, audits };
}

export async function buildHistoricalDataset({
  inventory,
  documentStore,
  companies,
  years = DEFAULT_HISTORY_YEARS,
}) {
  const expectedPeriods = new Set();
  for (const company of companies) {
    for (const metric of metricsForTicker(company.ticker)) {
      for (const year of years) {
        expectedPeriods.add(`${metric.id}|${targetPeriodForYear(company.period, year)}`);
      }
    }
  }

  const allCandidates = [];
  for (const company of companies) {
    const rules = rulesForTicker(company.ticker);
    const documents = inventory
      .find({ ticker: company.ticker, asOf: `${Math.max(...years)}-12-31` })
      .filter(
        (document) =>
          document.publishedAt >= `${Math.min(...years)}-01-01` &&
          rules.some((rule) => rule.applies(document)),
      );
    for (const document of documents) {
      const loaded = await documentStore.load(document);
      for (const rule of rules) allCandidates.push(...applyExtractionRule(rule, document, loaded));
    }
  }

  const labelCandidates = allCandidates.filter(
    (evidence) =>
      ["REPORTED_ACTUAL", "HISTORICAL_COMPARISON"].includes(evidence.evidenceType) &&
      expectedPeriods.has(`${evidence.metricId}|${evidence.period}`),
  );
  const { labels, audits } = reconcileLabels(labelCandidates);
  const challengeMetricIds = new Set(METRIC_CATALOG.map((metric) => metric.id));
  const driverCandidates = allCandidates.filter(
    (evidence) =>
      evidence.evidenceType === "REPORTED_ACTUAL" &&
      challengeMetricIds.has(evidence.metricId) &&
      years.includes(fiscalYear(evidence.period)),
  );
  const { labels: driverActuals } = reconcileLabels(driverCandidates);
  const guidanceEvidence = allCandidates.filter(
    (evidence) =>
      evidence.evidenceType === "MANAGEMENT_GUIDANCE" &&
      expectedPeriods.has(`${evidence.metricId}|${evidence.period}`),
  );

  const coverage = METRIC_CATALOG.map((metric) => {
    const count = labels.filter((label) => label.metricId === metric.id).length;
    return Object.freeze({
      ticker: metric.ticker,
      metricId: metric.id,
      count,
      status: count >= 3 ? "PASS" : "FAIL",
      message: count >= 3 ? `${count} audited historical labels` : `Only ${count} historical labels; at least 3 required`,
    });
  });
  const failures = coverage.filter((item) => item.status === "FAIL");
  if (failures.length > 0) {
    throw new Error(`Historical coverage failed: ${failures.map((item) => item.message).join("; ")}`);
  }

  return Object.freeze({
    years: Object.freeze([...years]),
    labels: Object.freeze(
      labels.sort(
        (left, right) =>
          left.metricId.localeCompare(right.metricId) || left.fiscalYear - right.fiscalYear,
      ),
    ),
    guidanceEvidence: Object.freeze(
      guidanceEvidence.sort(
        (left, right) =>
          left.metricId.localeCompare(right.metricId) || left.period.localeCompare(right.period),
      ),
    ),
    driverActuals: Object.freeze(
      driverActuals.sort(
        (left, right) =>
          left.metricId.localeCompare(right.metricId) || left.period.localeCompare(right.period),
      ),
    ),
    audits: Object.freeze(audits),
    coverage: Object.freeze(coverage),
  });
}
