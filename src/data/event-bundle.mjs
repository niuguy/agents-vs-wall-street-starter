import fs from "node:fs/promises";
import path from "node:path";

import { getRetrievalProfile } from "../config/retrieval-profiles.mjs";

const DEFAULT_REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..");
const SEARCH_STOP_WORDS = new Set([
  "adjusted",
  "and",
  "company",
  "diluted",
  "per",
  "share",
  "the",
  "total",
]);

function documentRole(document) {
  const value = document.relativePath.toLowerCase();
  if (document.documentType === "SLIDE") return "slides";
  if (document.documentType === "CALL_TRANSCRIPT") {
    if (value.includes("qna")) return "call-qna";
    if (value.includes("pres")) return "call-pres";
    return "call";
  }
  if (/10q|10-q|10k|10-k/.test(value)) return "regulatory-report";
  if (/8k|8-k/.test(value)) return "results-release";
  return "filing";
}

function documentScore(document) {
  const title = document.title.toLowerCase();
  let score = document.authorityRank;
  if (/financial results|fiscal results|quarterly results|preliminary results|earnings release/.test(title)) {
    score += 35;
  }
  if (/outlook|guidance/.test(title)) score += 20;
  if (/quarterly report/.test(title)) score += 15;
  if (/annual report/.test(title)) score += 8;
  if (document.sourceUrl) score += 3;
  if (documentRole(document) === "results-release") score += 12;
  return score;
}

function selectRepresentatives(documents, maximum = 5) {
  const byRole = new Map();
  for (const document of [...documents].sort((a, b) => documentScore(b) - documentScore(a))) {
    const role = documentRole(document);
    if (!byRole.has(role)) byRole.set(role, document);
  }
  return [...byRole.values()]
    .sort((a, b) => documentScore(b) - documentScore(a) || a.relativePath.localeCompare(b.relativePath))
    .slice(0, maximum);
}

function groupBy(items, keyFunction) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFunction(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return groups;
}

function selectCurrentDocuments(inventory, ticker, asOf, profile) {
  const eligible = inventory
    .find({ ticker, asOf })
    .filter(
      (document) =>
        document.publishedAt >= profile.currentSince &&
        ["REPORTING_EVENT", "TRADING_UPDATE"].includes(document.eventKind),
    );
  const groups = [...groupBy(eligible, (document) => document.eventKey).values()]
    .sort((left, right) => {
      const leftDate = left[0].publishedAt;
      const rightDate = right[0].publishedAt;
      return rightDate.localeCompare(leftDate) || documentScore(right[0]) - documentScore(left[0]);
    })
    .slice(0, profile.currentEventLimit);
  return groups.flatMap((group) => selectRepresentatives(group));
}

function periodMatches(document, periodKind, year) {
  if (typeof document.period !== "string") return false;
  const period = document.period.toUpperCase();
  if (!period.includes(String(year))) return false;
  if (periodKind === "FY") return /\bFY\b/.test(period);
  return new RegExp(`\\b${periodKind}\\b`).test(period);
}

function historicalGroupScore(documents) {
  return Math.max(...documents.map(documentScore));
}

function selectHistoricalDocuments(inventory, ticker, asOf, profile) {
  const eligible = inventory
    .find({ ticker, asOf, exclusive: true })
    .filter((document) => ["REPORTING_EVENT", "TRADING_UPDATE"].includes(document.eventKind));
  const selected = [];
  for (const year of profile.historicalYears) {
    const matching = eligible.filter((document) =>
      periodMatches(document, profile.historicalPeriod, year),
    );
    const groups = [...groupBy(matching, (document) => document.eventKey).values()].sort(
      (left, right) =>
        historicalGroupScore(right) - historicalGroupScore(left) ||
        left[0].publishedAt.localeCompare(right[0].publishedAt),
    );
    if (groups[0]) selected.push(...selectRepresentatives(groups[0], 4));
  }
  return selected;
}

function normalizedText(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9£$%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function queryTokens(queries) {
  return new Set(
    queries
      .flatMap((query) => normalizedText(query).split(" "))
      .filter((token) => token.length >= 3 && !SEARCH_STOP_WORDS.has(token)),
  );
}

function passageScore(text, queries, document, isCurrent) {
  const normalized = normalizedText(text);
  const tokens = queryTokens(queries);
  const matchedTokens = [...tokens].filter((token) => normalized.includes(token));
  const hasExactMatch = queries.some((query) => normalized.includes(normalizedText(query)));
  if (!hasExactMatch && matchedTokens.length < Math.min(2, tokens.size)) return null;

  let score = documentScore(document) + (isCurrent ? 60 : 0);
  // Queries are aliases and often overlap (for example, "gross margin" and "gross margins").
  // Treat exact phrase coverage as one signal so alias count cannot distort relevance.
  score += (hasExactMatch ? 45 : 0) + matchedTokens.length * 9;
  if (/guidance|outlook|expect|forecast/.test(normalized)) score += 18;
  if (/\d/.test(normalized)) score += 8;
  if (/basis point|\bbps\b/.test(normalized)) score += 18;
  if (/q[1-4]|first quarter|second quarter|third quarter|fourth quarter/.test(normalized)) {
    score += 12;
  }
  if (/decline|increase|midpoint|range/.test(normalized)) score += 8;
  if (/is defined as|non gaap financial measures referenced/.test(normalized)) score -= 35;
  if (text.length > 1_800) score -= 5;
  return score;
}

async function passagesForMetric({ documents, currentIds, documentStore, queries, maximum = 10 }) {
  const candidates = [];
  for (const document of documents) {
    const loaded = await documentStore.load(document);
    for (const passage of loaded.passages) {
      const score = passageScore(passage.text, queries, document, currentIds.has(document.id));
      if (score !== null) candidates.push({ ...passage, score, document });
    }
  }

  candidates.sort(
    (left, right) =>
      right.score - left.score ||
      right.document.publishedAt.localeCompare(left.document.publishedAt) ||
      left.id.localeCompare(right.id),
  );
  const selected = [];
  const seenText = new Set();
  const perDocument = new Map();
  for (const candidate of candidates) {
    const fingerprint = normalizedText(candidate.text);
    if (seenText.has(fingerprint)) continue;
    if ((perDocument.get(candidate.documentId) ?? 0) >= 2) continue;
    selected.push({
      id: candidate.id,
      documentId: candidate.documentId,
      publishedAt: candidate.document.publishedAt,
      documentType: candidate.document.documentType,
      title: candidate.document.title,
      sourceLocator: candidate.sourceLocator,
      score: candidate.score,
      text: candidate.text,
    });
    seenText.add(fingerprint);
    perDocument.set(candidate.documentId, (perDocument.get(candidate.documentId) ?? 0) + 1);
    if (selected.length === maximum) break;
  }
  return selected;
}

export async function buildEventBundle({
  company,
  asOf,
  inventory,
  documentStore,
}) {
  const profile = getRetrievalProfile(company.ticker);
  const currentDocuments = selectCurrentDocuments(inventory, company.ticker, asOf, profile);
  const historicalDocuments = selectHistoricalDocuments(inventory, company.ticker, asOf, profile);
  const documents = [...new Map(
    [...currentDocuments, ...historicalDocuments].map((document) => [document.id, document]),
  ).values()];
  const currentIds = new Set(currentDocuments.map((document) => document.id));
  const passagesByMetric = {};
  for (const metric of company.metrics) {
    const queries = profile.metricQueries[metric.label] ?? [metric.label];
    passagesByMetric[metric.label] = await passagesForMetric({
      documents,
      currentIds,
      documentStore,
      queries,
    });
  }

  return {
    company: company.company,
    ticker: company.ticker,
    targetPeriod: company.period,
    asOf,
    currentDocuments,
    historicalDocuments,
    passagesByMetric,
    sourceDocumentCount: documents.length,
  };
}

export async function loadChallengeCompanies(repositoryRoot = DEFAULT_REPOSITORY_ROOT) {
  const payload = JSON.parse(
    await fs.readFile(path.join(repositoryRoot, "challenge", "companies.json"), "utf8"),
  );
  return payload.companies;
}
