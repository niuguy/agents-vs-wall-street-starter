import assert from "node:assert/strict";
import test from "node:test";

import { assertContract, CONTRACTS, validateContract } from "../src/domain/contracts.mjs";

test("all six production contracts declare required fields", () => {
  assert.deepEqual(Object.keys(CONTRACTS), [
    "Document",
    "Evidence",
    "Assumption",
    "Forecast",
    "ValidationResult",
    "RunManifest",
  ]);
  for (const contract of Object.values(CONTRACTS)) assert.ok(contract.required.length > 0);
});

test("contract validation rejects missing, invalid-date and non-finite document values", () => {
  const errors = validateContract("Document", {
    id: "doc",
    company: "Example",
    ticker: "EX",
    isin: "EXAMPLE",
    publishedAt: "2026-02-31",
    documentType: "NEWS",
    period: "Q1 2026",
    sourceUrl: null,
    corpusFrozenAt: "2026-08-14",
    title: "Example",
    relativePath: "example.md",
    eventKey: "EX|2026-02-31|OTHER",
    eventKind: "OTHER",
    authorityRank: Number.NaN,
  });
  assert.ok(errors.some((error) => error.includes("publishedAt")));
  assert.ok(errors.some((error) => error.includes("documentType")));
  assert.ok(errors.some((error) => error.includes("authorityRank")));
  assert.throws(() => assertContract("Document", {}), /Document\.id is required/);
});

test("run timestamps must include a timezone", () => {
  const assumption = {
    id: "assumption-1",
    ticker: "ADI",
    metricId: "revenue",
    asOf: "2026-08-16T17:15:00",
    statement: "Demand remains within guidance.",
    rationale: "Management reiterated the range.",
    sourceEvidenceIds: ["evidence-1"],
    confidence: 0.8,
  };
  assert.ok(validateContract("Assumption", assumption).some((error) => error.includes("asOf")));
  assumption.asOf = "2026-08-16T17:15:00+01:00";
  assert.deepEqual(validateContract("Assumption", assumption), []);
});
