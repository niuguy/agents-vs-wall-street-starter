import crypto from "node:crypto";

import { getRetrievalProfile } from "../config/retrieval-profiles.mjs";
import { assertContract } from "../domain/contracts.mjs";

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function timestamp(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : new Date(value).toISOString();
}

function validation({ ticker, status, message, checkedAt }) {
  return assertContract("ValidationResult", {
    id: stableId([ticker, "source-freshness", status, message]),
    scopeType: "COMPANY",
    scopeId: ticker,
    check: "source-freshness",
    status,
    severity: status === "FAIL" ? "HIGH" : status === "WARN" ? "MEDIUM" : "INFO",
    message,
    checkedAt: timestamp(checkedAt),
  });
}

function latestOfflineEvent(inventory, ticker, asOf) {
  return inventory
    .find({ ticker, asOf })
    .filter((document) => ["REPORTING_EVENT", "TRADING_UPDATE"].includes(document.eventKind))
    .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))[0];
}

export async function evaluateSourceFreshness({ companies, inventory, asOf, liveEventProvider = null }) {
  const results = [];
  const rerunTickers = [];
  for (const company of companies) {
    const offline = latestOfflineEvent(inventory, company.ticker, asOf);
    const profile = getRetrievalProfile(company.ticker);
    if (!offline || offline.publishedAt < profile.currentSince) {
      results.push(validation({
        ticker: company.ticker,
        status: "FAIL",
        message: `Frozen corpus has no current reporting event on or after ${profile.currentSince}`,
        checkedAt: asOf,
      }));
      rerunTickers.push(company.ticker);
      continue;
    }
    if (!liveEventProvider) {
      results.push(validation({
        ticker: company.ticker,
        status: "WARN",
        message: `Declared offline fallback: latest frozen event is ${offline.publishedAt}; no live freshness provider configured`,
        checkedAt: asOf,
      }));
      continue;
    }
    try {
      const events = await liveEventProvider({
        ticker: company.ticker,
        since: offline.publishedAt,
        asOf: asOf.slice(0, 10),
      });
      const newerMaterial = events
        .filter(
          (event) =>
            event.material === true &&
            event.publishedAt > offline.publishedAt &&
            event.publishedAt <= asOf.slice(0, 10),
        )
        .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))[0];
      if (newerMaterial) {
        results.push(validation({
          ticker: company.ticker,
          status: "FAIL",
          message: `Material ${newerMaterial.kind ?? "company update"} on ${newerMaterial.publishedAt} supersedes frozen event ${offline.publishedAt}; company rerun required`,
          checkedAt: asOf,
        }));
        rerunTickers.push(company.ticker);
      } else {
        results.push(validation({
          ticker: company.ticker,
          status: "PASS",
          message: `No newer material event found after frozen event ${offline.publishedAt}`,
          checkedAt: asOf,
        }));
      }
    } catch (error) {
      results.push(validation({
        ticker: company.ticker,
        status: "WARN",
        message: `Declared offline fallback after live freshness failure: ${error.message}; latest frozen event is ${offline.publishedAt}`,
        checkedAt: asOf,
      }));
    }
  }
  return Object.freeze({
    mode: liveEventProvider ? "LIVE_WITH_OFFLINE_FALLBACK" : "DECLARED_OFFLINE_FALLBACK",
    results: Object.freeze(results),
    rerunTickers: Object.freeze([...new Set(rerunTickers)]),
  });
}
