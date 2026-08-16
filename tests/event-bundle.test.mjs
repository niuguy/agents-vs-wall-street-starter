import assert from "node:assert/strict";
import test from "node:test";

import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";

const AS_OF = "2026-08-16T17:15:00+01:00";
let contextPromise;

async function context() {
  contextPromise ??= (async () => {
    const inventory = await buildDocumentInventory();
    const documentStore = new DocumentStore({ inventory });
    const companies = await loadChallengeCompanies();
    const bundles = new Map(
      await Promise.all(
        companies.map(async (company) => [
          company.ticker,
          await buildEventBundle({ company, asOf: AS_OF, inventory, documentStore }),
        ]),
      ),
    );
    return { inventory, documentStore, bundles };
  })();
  return contextPromise;
}

function paths(bundle, scope = "currentDocuments") {
  return bundle[scope].map((document) => document.relativePath);
}

test("current event bundles contain the authoritative forecast anchors", async () => {
  const { bundles } = await context();
  assert.ok(paths(bundles.get("HD")).some((value) => value.includes("2026-05-19__hd-us")));
  assert.ok(paths(bundles.get("ADI")).some((value) => value.includes("2026-05-20__adi-us")));
  assert.ok(paths(bundles.get("LSE:HAS")).some((value) => value.includes("2026-07-10__has-ln")));
  assert.ok(
    paths(bundles.get("LSE:HAS")).some((value) =>
      value.includes("2026-02-27__has-ln-20260227-h1-8k"),
    ),
  );
  assert.ok(paths(bundles.get("DE")).some((value) => value.includes("2026-05-21__de-us")));
});

test("historical bundles include prior matching periods without future years", async () => {
  const { bundles } = await context();
  assert.ok(
    paths(bundles.get("HD"), "historicalDocuments").some((value) =>
      value.includes("2025-08-19__hd-us-20250819-q2-8k"),
    ),
  );
  assert.ok(
    paths(bundles.get("ADI"), "historicalDocuments").some((value) =>
      value.includes("2025-08-20__adi-us-20250820-q3-8k"),
    ),
  );
  assert.ok(
    paths(bundles.get("LSE:HAS"), "historicalDocuments").some((value) =>
      value.includes("2025-08-21__has-ln-20250821-h2-8k"),
    ),
  );
  assert.ok(
    paths(bundles.get("DE"), "historicalDocuments").some((value) =>
      value.includes("2025-08-15__de-us-20250815-q3-8k"),
    ),
  );
  for (const bundle of bundles.values()) {
    assert.ok(bundle.historicalDocuments.every((document) => document.publishedAt < "2026-01-01"));
  }
});

test("ADI gross-margin retrieval surfaces management's 50 basis-point Q3 bridge", async () => {
  const { bundles } = await context();
  const passages = bundles.get("ADI").passagesByMetric["Adjusted gross margin"];
  const bridge = passages.find((passage) => /50 basis points decline in gross margin/i.test(passage.text));
  assert.ok(bridge);
  assert.match(bridge.sourceLocator, /#L61$/);
  assert.ok(
    passages.some((passage) => passage.sourceLocator.includes("2026-05-20__adi-us-20260520-call-qna")),
  );
});

test("Deere current GAAP EPS retrieval excludes irrelevant 2018 results", async () => {
  const { bundles } = await context();
  const passages = bundles.get("DE").passagesByMetric["Diluted EPS (GAAP)"];
  assert.ok(passages.length > 0);
  assert.ok(passages.every((passage) => passage.publishedAt >= "2021-01-01"));
  assert.ok(passages.every((passage) => !passage.sourceLocator.includes("2018")));
});

test("display passages are deduplicated and source-diverse", async () => {
  const { bundles } = await context();
  for (const bundle of bundles.values()) {
    for (const passages of Object.values(bundle.passagesByMetric)) {
      assert.equal(new Set(passages.map((passage) => passage.text)).size, passages.length);
      const counts = new Map();
      for (const passage of passages) {
        counts.set(passage.documentId, (counts.get(passage.documentId) ?? 0) + 1);
      }
      assert.ok([...counts.values()].every((count) => count <= 2));
    }
  }
});
