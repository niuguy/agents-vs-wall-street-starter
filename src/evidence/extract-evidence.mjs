import crypto from "node:crypto";

import { getMetricDefinitionById, metricsForTicker } from "../config/metric-catalog.mjs";
import { assertContract } from "../domain/contracts.mjs";
import { applyExtractionRule, rulesForTicker } from "./extraction-rules.mjs";

function timestampForAsOf(asOf) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return `${asOf}T23:59:59.999Z`;
  return new Date(asOf).toISOString();
}

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function validation({ scopeId, check, status, severity, message, checkedAt }) {
  return assertContract("ValidationResult", {
    id: stableId([scopeId, check, status, message]),
    scopeType: "EVIDENCE",
    scopeId,
    check,
    status,
    severity,
    message,
    checkedAt,
  });
}

function resolutionKey(candidate) {
  return [
    candidate.ticker,
    candidate.metricId,
    candidate.period,
    candidate.evidenceType,
    candidate.accountingBasis,
    candidate.qualifier ?? "POINT",
  ].join("|");
}

function sameMeasurement(left, right) {
  return (
    left.value === right.value &&
    (left.rangeLow ?? null) === (right.rangeLow ?? null) &&
    (left.rangeHigh ?? null) === (right.rangeHigh ?? null) &&
    left.unit === right.unit
  );
}

function candidateOrder(left, right) {
  return (
    (right.sourceAuthority ?? 0) - (left.sourceAuthority ?? 0) ||
    right.publishedAt.localeCompare(left.publishedAt) ||
    right.confidence - left.confidence ||
    left.sourceLocator.localeCompare(right.sourceLocator)
  );
}

export function resolveEvidenceCandidates(candidates, { checkedAt }) {
  const grouped = new Map();
  for (const candidate of candidates) {
    const key = resolutionKey(candidate);
    const group = grouped.get(key) ?? [];
    group.push(candidate);
    grouped.set(key, group);
  }

  const selected = [];
  const resolutions = [];
  const validationResults = [];
  for (const [key, unsorted] of grouped) {
    const group = [...unsorted].sort(candidateOrder);
    const winner = group[0];
    const conflict = group.some((candidate) => !sameMeasurement(winner, candidate));
    if (!conflict) {
      selected.push(winner);
      resolutions.push({
        key,
        selectedEvidenceId: winner.id,
        candidateEvidenceIds: group.map((candidate) => candidate.id),
        reason: group.length === 1 ? "only candidate" : "equivalent values; highest-authority citation retained",
      });
      continue;
    }

    const nextAuthority = group[1]?.sourceAuthority ?? 0;
    if ((winner.sourceAuthority ?? 0) > nextAuthority) {
      selected.push(winner);
      resolutions.push({
        key,
        selectedEvidenceId: winner.id,
        candidateEvidenceIds: group.map((candidate) => candidate.id),
        reason: "conflicting values; highest-authority source selected",
      });
      validationResults.push(
        validation({
          scopeId: key,
          check: "conflicting-candidates",
          status: "WARN",
          severity: "MEDIUM",
          message: `Conflicting values retained; selected ${winner.sourceLocator} by source authority`,
          checkedAt,
        }),
      );
    } else {
      resolutions.push({
        key,
        selectedEvidenceId: null,
        candidateEvidenceIds: group.map((candidate) => candidate.id),
        reason: "unresolved conflict between equally authoritative sources",
      });
      validationResults.push(
        validation({
          scopeId: key,
          check: "conflicting-candidates",
          status: "FAIL",
          severity: "HIGH",
          message: "Conflicting equally authoritative values require explicit resolution",
          checkedAt,
        }),
      );
    }
  }
  return { selected, resolutions, validationResults };
}

export function evidenceMatchesMetric(evidence, metric) {
  return (
    evidence.ticker === metric.ticker &&
    evidence.metricId === metric.id &&
    evidence.unit === metric.unit &&
    evidence.accountingBasis === metric.accountingBasis
  );
}

function validateSelectedEvidence({ ticker, asOf, inventory, selected, checkedAt }) {
  const results = [];
  const cutoff = asOf.slice(0, 10);
  for (const evidence of selected) {
    const document = inventory.byId.get(evidence.documentId);
    if (!document || !evidence.sourceLocator.startsWith(`${document.relativePath}#L`)) {
      results.push(
        validation({
          scopeId: evidence.id,
          check: "source-provenance",
          status: "FAIL",
          severity: "HIGH",
          message: "Evidence source does not resolve to its indexed document",
          checkedAt,
        }),
      );
    }
    if (evidence.publishedAt > cutoff) {
      results.push(
        validation({
          scopeId: evidence.id,
          check: "point-in-time-cutoff",
          status: "FAIL",
          severity: "HIGH",
          message: `${evidence.publishedAt} is later than the ${cutoff} cutoff`,
          checkedAt,
        }),
      );
    }
    if (
      (evidence.rangeLow !== undefined || evidence.rangeHigh !== undefined) &&
      !(
        Number.isFinite(evidence.rangeLow) &&
        Number.isFinite(evidence.rangeHigh) &&
        evidence.rangeLow <= evidence.value &&
        evidence.value <= evidence.rangeHigh
      )
    ) {
      results.push(
        validation({
          scopeId: evidence.id,
          check: "guidance-range-arithmetic",
          status: "FAIL",
          severity: "HIGH",
          message: "Guidance range must be finite and contain the selected value",
          checkedAt,
        }),
      );
    }
  }

  for (const metric of metricsForTicker(ticker)) {
    const compatible = selected.filter((evidence) => evidenceMatchesMetric(evidence, metric));
    results.push(
      validation({
        scopeId: metric.id,
        check: "metric-evidence-coverage",
        status: compatible.length > 0 ? "PASS" : "FAIL",
        severity: compatible.length > 0 ? "INFO" : "HIGH",
        message:
          compatible.length > 0
            ? `${compatible.length} compatible cited value(s) available`
            : `No evidence with required unit ${metric.unit} and basis ${metric.accountingBasis}`,
        checkedAt,
      }),
    );
  }
  return results;
}

export async function extractEvidenceBundle({ company, bundle, documentStore, inventory }) {
  if (company.ticker !== bundle.ticker) throw new Error("Company and event bundle tickers differ");
  const documents = [...new Map(
    [...bundle.currentDocuments, ...bundle.historicalDocuments].map((document) => [document.id, document]),
  ).values()];
  const candidates = [];
  const rules = rulesForTicker(company.ticker);
  for (const document of documents) {
    const loaded = await documentStore.load(document);
    for (const rule of rules) candidates.push(...applyExtractionRule(rule, document, loaded));
  }

  const checkedAt = timestampForAsOf(bundle.asOf);
  const resolution = resolveEvidenceCandidates(candidates, { checkedAt });
  const validationResults = [
    ...resolution.validationResults,
    ...validateSelectedEvidence({
      ticker: company.ticker,
      asOf: bundle.asOf,
      inventory,
      selected: resolution.selected,
      checkedAt,
    }),
  ];
  const failed = validationResults.filter((result) => result.status === "FAIL");
  return Object.freeze({
    company: company.company,
    ticker: company.ticker,
    targetPeriod: company.period,
    asOf: bundle.asOf,
    candidates: Object.freeze([...candidates].sort(candidateOrder)),
    selected: Object.freeze([...resolution.selected].sort((left, right) =>
      left.metricId.localeCompare(right.metricId) || right.period.localeCompare(left.period),
    )),
    resolutions: Object.freeze(resolution.resolutions),
    validationResults: Object.freeze(validationResults),
    status: failed.length === 0 ? "PASS" : "FAIL",
  });
}

export function assertEvidenceBundle(result) {
  const failures = result.validationResults.filter((validationResult) => validationResult.status === "FAIL");
  if (failures.length > 0) {
    throw new Error(
      `${result.ticker} evidence validation failed: ${failures.map((failure) => failure.message).join("; ")}`,
    );
  }
  for (const evidence of result.selected) {
    if (evidence.metricId.includes("tariff_refund")) continue;
    try {
      getMetricDefinitionById(evidence.metricId);
    } catch {
      throw new Error(`Selected evidence has an unknown metric: ${evidence.metricId}`);
    }
  }
  return result;
}
