import assert from "node:assert/strict";
import test from "node:test";

import { getMetricDefinitionById, METRIC_CATALOG } from "../src/config/metric-catalog.mjs";
import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { validateContract } from "../src/domain/contracts.mjs";
import {
  evidenceMatchesMetric,
  extractEvidenceBundle,
  resolveEvidenceCandidates,
} from "../src/evidence/extract-evidence.mjs";
import { renderEvidenceReport } from "../src/evidence/research-report.mjs";

const AS_OF = "2026-08-14";
let contextPromise;

async function context() {
  contextPromise ??= (async () => {
    const inventory = await buildDocumentInventory();
    const documentStore = new DocumentStore({ inventory });
    const companies = await loadChallengeCompanies();
    const results = new Map(
      await Promise.all(
        companies.map(async (company) => {
          const bundle = await buildEventBundle({ company, asOf: AS_OF, inventory, documentStore });
          return [
            company.ticker,
            await extractEvidenceBundle({ company, bundle, documentStore, inventory }),
          ];
        }),
      ),
    );
    return { inventory, results };
  })();
  return contextPromise;
}

function fact(result, metricId, period, evidenceType = "REPORTED_ACTUAL") {
  return result.selected.find(
    (evidence) =>
      evidence.metricId === metricId &&
      evidence.period === period &&
      evidence.evidenceType === evidenceType &&
      evidence.qualifier !== "SEQUENTIAL_CHANGE",
  );
}

test("latest and prior target-period releases reproduce audited challenge values", async () => {
  const { results } = await context();
  const expected = [
    ["HD", "HD.net_sales", "FY2025Q2", 45_300],
    ["HD", "HD.adjusted_diluted_eps", "FY2025Q2", 4.68],
    ["HD", "HD.comparable_sales", "FY2025Q2", 1],
    ["ADI", "ADI.revenue", "FY2025Q3", 2_880],
    ["ADI", "ADI.adjusted_diluted_eps", "FY2025Q3", 2.05],
    ["ADI", "ADI.adjusted_gross_margin", "FY2025Q3", 69.2],
    ["LSE:HAS", "HAS.net_fees", "FY2025", 972.4],
    ["LSE:HAS", "HAS.pre_exceptional_basic_eps", "FY2025", 1.31],
    ["LSE:HAS", "HAS.pre_exceptional_operating_profit", "FY2025", 45.6],
    ["DE", "DE.net_sales_and_revenues", "FY2025Q3", 12_018],
    ["DE", "DE.diluted_eps", "FY2025Q3", 4.75],
    ["DE", "DE.ppa_operating_profit", "FY2025Q3", 580],
  ];
  for (const [ticker, metricId, period, value] of expected) {
    assert.equal(fact(results.get(ticker), metricId, period)?.value, value, `${metricId}/${period}`);
  }
});

test("current actuals and management ranges retain basis, period and arithmetic", async () => {
  const { results } = await context();
  assert.equal(fact(results.get("HD"), "HD.net_sales", "FY2026Q1").value, 41_800);
  assert.equal(fact(results.get("ADI"), "ADI.adjusted_gross_margin", "FY2026Q2").value, 73);
  assert.equal(fact(results.get("LSE:HAS"), "HAS.net_fees", "FY2026H1").value, 453.3);
  assert.equal(fact(results.get("LSE:HAS"), "HAS.pre_exceptional_basic_eps", "FY2026H1").value, 0.46);
  assert.equal(
    fact(results.get("LSE:HAS"), "HAS.pre_exceptional_operating_profit", "FY2026H1").value,
    20.1,
  );
  assert.equal(fact(results.get("DE"), "DE.ppa_operating_profit", "FY2026Q2").value, 706);

  const revenueGuide = fact(results.get("ADI"), "ADI.revenue", "FY2026Q3", "MANAGEMENT_GUIDANCE");
  assert.deepEqual(
    [revenueGuide.value, revenueGuide.rangeLow, revenueGuide.rangeHigh],
    [3_900, 3_800, 4_000],
  );
  const epsGuide = fact(
    results.get("ADI"),
    "ADI.adjusted_diluted_eps",
    "FY2026Q3",
    "MANAGEMENT_GUIDANCE",
  );
  assert.deepEqual([epsGuide.value, epsGuide.rangeLow, epsGuide.rangeHigh], [3.3, 3.15, 3.45]);
  const haysGuide = fact(
    results.get("LSE:HAS"),
    "HAS.pre_exceptional_operating_profit",
    "FY2026",
    "MANAGEMENT_GUIDANCE",
  );
  assert.deepEqual([haysGuide.value, haysGuide.rangeLow, haysGuide.rangeHigh], [46, 37, 46]);
});

test("key non-recurring and sequential drivers are structured rather than buried in prose", async () => {
  const { results } = await context();
  const marginBridge = results.get("ADI").selected.find(
    (evidence) => evidence.metricId === "ADI.adjusted_gross_margin" && evidence.qualifier === "SEQUENTIAL_CHANGE",
  );
  assert.equal(marginBridge.value, -50);
  assert.equal(marginBridge.unit, "bps");
  assert.match(marginBridge.sourceLocator, /#L61$/);
  const tariffRefund = results.get("DE").selected.find(
    (evidence) => evidence.metricId === "DE.tariff_refund",
  );
  assert.equal(tariffRefund.value, 272);
  assert.equal(tariffRefund.qualifier, "NON_RECURRING_DRIVER");
});

test("all 12 metrics have compatible cited evidence before forecasting", async () => {
  const { inventory, results } = await context();
  for (const metric of METRIC_CATALOG) {
    const result = results.get(metric.ticker);
    assert.ok(result.selected.some((evidence) => evidenceMatchesMetric(evidence, metric)), metric.id);
  }
  for (const result of results.values()) {
    assert.equal(result.status, "PASS");
    for (const evidence of result.selected) {
      assert.deepEqual(validateContract("Evidence", evidence), []);
      assert.ok(inventory.byId.has(evidence.documentId));
      assert.ok(evidence.sourceLocator.startsWith("challenge/offline-data/"));
      assert.ok(evidence.publishedAt <= AS_OF);
    }
    assert.match(renderEvidenceReport(result), /## Selected evidence/);
  }
});

test("accounting basis is part of metric compatibility", async () => {
  const { results } = await context();
  const deEps = fact(results.get("DE"), "DE.diluted_eps", "FY2025Q3");
  assert.equal(evidenceMatchesMetric(deEps, getMetricDefinitionById("DE.diluted_eps")), true);
  assert.equal(
    evidenceMatchesMetric(
      { ...deEps, accountingBasis: "ADJUSTED" },
      getMetricDefinitionById("DE.diluted_eps"),
    ),
    false,
  );
  const adiEps = fact(results.get("ADI"), "ADI.adjusted_diluted_eps", "FY2025Q3");
  assert.equal(
    evidenceMatchesMetric(
      { ...adiEps, accountingBasis: "GAAP" },
      getMetricDefinitionById("ADI.adjusted_diluted_eps"),
    ),
    false,
  );
  const hdEps = fact(results.get("HD"), "HD.adjusted_diluted_eps", "FY2025Q2");
  assert.equal(
    evidenceMatchesMetric(
      { ...hdEps, accountingBasis: "GAAP" },
      getMetricDefinitionById("HD.adjusted_diluted_eps"),
    ),
    false,
  );
});

test("ambiguous candidates fail visibly while higher authority resolves with a warning", async () => {
  const { results } = await context();
  const source = fact(results.get("HD"), "HD.net_sales", "FY2025Q2");
  const conflict = { ...source, id: "conflict", value: source.value + 100, sourceLocator: "other.md#L1" };
  const ambiguous = resolveEvidenceCandidates([source, conflict], {
    checkedAt: "2026-08-14T23:59:59.999Z",
  });
  assert.equal(ambiguous.selected.length, 0);
  assert.equal(ambiguous.validationResults[0].status, "FAIL");

  const lowerAuthority = { ...conflict, sourceAuthority: source.sourceAuthority - 1 };
  const resolved = resolveEvidenceCandidates([source, lowerAuthority], {
    checkedAt: "2026-08-14T23:59:59.999Z",
  });
  assert.equal(resolved.selected[0].id, source.id);
  assert.equal(resolved.validationResults[0].status, "WARN");
});
