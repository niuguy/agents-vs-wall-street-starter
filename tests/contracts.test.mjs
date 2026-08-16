import assert from "node:assert/strict";
import test from "node:test";

import {
  assertContract,
  CONTRACTS,
  validateContract,
  validateDependencyGraph,
  validateForecastPlanIntegrity,
  validateForecastRevisionIntegrity,
} from "../src/domain/contracts.mjs";

test("all production contracts declare required fields", () => {
  assert.deepEqual(Object.keys(CONTRACTS), [
    "CompanySpec",
    "TargetSpec",
    "Document",
    "Evidence",
    "Assumption",
    "Event",
    "ForecastPlan",
    "AgentDecision",
    "Forecast",
    "ForecastVersion",
    "ForecastRevision",
    "ValidationResult",
    "RunManifest",
  ]);
  for (const contract of Object.values(CONTRACTS)) assert.ok(contract.required.length > 0);
});

test("company and target specifications are typed before planning", () => {
  const target = {
    id: "NEW:FY2027:NEW.profit",
    ticker: "NEW",
    period: "FY2027",
    metricId: "NEW.profit",
    label: "Operating profit",
    unit: "USDm",
    accountingBasis: "GAAP",
    outputFile: "NEW-FY2027.xlsx",
    workbookCell: "C7",
    allowedRecipeIds: ["revenue-margin-bridge"],
  };
  assert.deepEqual(validateContract("TargetSpec", target), []);
  assert.deepEqual(validateContract("CompanySpec", {
    company: "New Company",
    ticker: "NEW",
    period: "FY2027",
    outputFile: "NEW-FY2027.xlsx",
    targets: [target],
  }), []);
});

function validPlan() {
  return {
    id: "plan-1",
    ticker: "ADI",
    period: "FY2026Q3",
    metricId: "ADI.revenue",
    asOf: "2026-08-16T17:15:00+01:00",
    recipeId: "guidance-midpoint",
    formulaVersion: "1",
    evidenceIds: ["evidence-1"],
    inputBindings: { guidance: { evidenceId: "evidence-1", value: 3900 } },
    assumptions: [],
    sensitivities: [],
    missingInputs: [],
    conflicts: [],
    confidence: 0.8,
    decisionTrace: ["Selected cited management range."],
    status: "ACCEPTED",
  };
}

test("forecast plans fail closed on dangling evidence and unknown recipes", () => {
  const plan = validPlan();
  assert.deepEqual(validateForecastPlanIntegrity(plan, {
    evidenceIds: new Set(["evidence-1"]),
    recipeIds: new Set(["guidance-midpoint"]),
  }), []);
  const errors = validateForecastPlanIntegrity(plan, {
    evidenceIds: new Set(),
    recipeIds: new Set(["previous-actual"]),
  });
  assert.ok(errors.some((error) => /unknown evidence/.test(error)));
  assert.ok(errors.some((error) => /unknown recipe/.test(error)));
});

test("dependency graphs reject dangling nodes and cycles", () => {
  assert.deepEqual(validateDependencyGraph([
    { from: "evidence-1", to: "plan-1" },
    { from: "plan-1", to: "forecast-1" },
  ], { nodeIds: new Set(["evidence-1", "plan-1", "forecast-1"]) }), []);
  const errors = validateDependencyGraph([
    { from: "plan-1", to: "forecast-1" },
    { from: "forecast-1", to: "plan-1" },
    { from: "missing", to: "plan-1" },
  ], { nodeIds: new Set(["plan-1", "forecast-1"]) });
  assert.ok(errors.some((error) => /cycle/.test(error)));
  assert.ok(errors.some((error) => /dangling/.test(error)));
});

test("forecast revisions require an existing distinct parent and event", () => {
  const revision = {
    id: "revision-1",
    parentVersionId: "version-0",
    childVersionId: "version-1",
    eventId: "event-1",
    createdAt: "2026-08-17T08:00:00Z",
    affectedMetricIds: ["ADI.revenue"],
    unchangedMetricIds: ["ADI.adjusted_gross_margin"],
    supersededEvidenceIds: ["old-guide"],
    beforeAfter: { "ADI.revenue": { before: 3900, after: 4000 } },
    calculationDeltas: [{ metricId: "ADI.revenue", delta: 100 }],
    citations: ["new-guide"],
    confidence: 0.9,
    decision: "CHANGE",
    explanation: "A newer authoritative range superseded the old range.",
  };
  assert.deepEqual(validateForecastRevisionIntegrity(revision, {
    versionIds: new Set(["version-0"]),
    eventIds: new Set(["event-1"]),
  }), []);
  const errors = validateForecastRevisionIntegrity(
    { ...revision, parentVersionId: "missing", childVersionId: "missing", eventId: "missing-event" },
    { versionIds: new Set(["version-0"]), eventIds: new Set(["event-1"]) },
  );
  assert.ok(errors.some((error) => /differ/.test(error)));
  assert.ok(errors.some((error) => /unknown parent/.test(error)));
  assert.ok(errors.some((error) => /unknown event/.test(error)));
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
