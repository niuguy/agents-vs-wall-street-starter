import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { buildDocumentInventory } from "../src/data/document-inventory.mjs";

const EXPECTED_COMPANIES = Object.freeze({ ADI: 271, DE: 310, HD: 319, "LSE:HAS": 239 });
const EXPECTED_TYPES = Object.freeze({ CALL_TRANSCRIPT: 538, FILING: 507, SLIDE: 94 });

let inventoryPromise;
function inventory() {
  inventoryPromise ??= buildDocumentInventory();
  return inventoryPromise;
}

test("inventory contains every declared corpus document", async () => {
  const result = await inventory();
  const summary = result.summary();
  assert.equal(summary.documentCount, 1_139);
  assert.deepEqual(summary.byCompany, EXPECTED_COMPANIES);
  assert.deepEqual(summary.byType, EXPECTED_TYPES);
  assert.equal(result.byId.size, 1_139);
  assert.ok(summary.eventGroupCount > 0 && summary.eventGroupCount < summary.documentCount);
});

test("every document is typed, dated, citable and tied to its source path", async () => {
  const result = await inventory();
  for (const document of result.documents) {
    assert.match(document.id, /^[a-f0-9]{24}$/);
    assert.match(document.publishedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(document.corpusFrozenAt, "2026-08-14");
    assert.ok(document.relativePath.startsWith("challenge/offline-data/"));
    assert.ok(document.title.length > 0);
    assert.ok(document.authorityRank > 0);
  }
});

test("administrative documents may explicitly have no reporting period", async () => {
  const result = await inventory();
  const withoutPeriod = result.documents.filter((document) => document.period === null);
  assert.equal(withoutPeriod.length, 1);
  assert.equal(withoutPeriod[0].title, "CEO Medical Leave and Interim Leadership");
});

test("asOf filtering excludes later documents and supports conservative exclusive cutoffs", async () => {
  const result = await inventory();
  const inclusive = result.find({ ticker: "ADI", asOf: "2025-08-20" });
  const exclusive = result.find({ ticker: "ADI", asOf: "2025-08-20", exclusive: true });
  assert.ok(inclusive.some((document) => document.publishedAt === "2025-08-20"));
  assert.ok(exclusive.every((document) => document.publishedAt < "2025-08-20"));
  assert.ok(inclusive.every((document) => document.publishedAt <= "2025-08-20"));
  assert.ok(exclusive.length < inclusive.length);
  assert.throws(() => result.find({ asOf: "2026-02-31" }), /valid ISO date/);
  assert.throws(
    () => result.find({ asOf: "2026-08-16T17:15:00" }),
    /timezone-qualified timestamp/,
  );
});

test("known earnings-event variants share an event group but remain individually citable", async () => {
  const result = await inventory();
  const documents = result
    .find({ ticker: "ADI", asOf: "2026-05-20" })
    .filter(
      (document) =>
        document.publishedAt === "2026-05-20" && document.eventKind === "REPORTING_EVENT",
    );
  assert.ok(documents.some((document) => document.documentType === "FILING"));
  assert.ok(documents.some((document) => document.documentType === "CALL_TRANSCRIPT"));
  assert.equal(new Set(documents.map((document) => document.eventKey)).size, 1);
  assert.equal(new Set(documents.map((document) => document.id)).size, documents.length);
});

test("inventory fails closed for unknown tickers and incomplete metadata", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-inventory-test-"));
  const documentDirectory = path.join(
    temporaryRoot,
    "challenge",
    "offline-data",
    "analog-devices",
    "filings",
  );
  try {
    await fs.mkdir(documentDirectory, { recursive: true });
    await fs.writeFile(
      path.join(temporaryRoot, "challenge", "companies.json"),
      JSON.stringify({ companies: [{ company: "Analog Devices", ticker: "ADI" }] }),
    );
    const documentPath = path.join(documentDirectory, "bad.md");
    const document = `---
company: "Unknown Company"
ticker: "BAD"
isin: "UNKNOWN"
published_at: "2026-01-01"
document_type: "FILING"
period: "Q1 2026"
source_url: null
corpus_frozen_at: "2026-08-14"
---

# Bad document
`;
    await fs.writeFile(documentPath, document);
    await assert.rejects(
      buildDocumentInventory({ repositoryRoot: temporaryRoot }),
      /unexpected company\/ticker/,
    );

    await fs.writeFile(documentPath, document.replace('source_url: null\n', ""));
    await assert.rejects(
      buildDocumentInventory({ repositoryRoot: temporaryRoot }),
      /missing frontmatter fields source_url/,
    );
  } finally {
    await fs.rm(temporaryRoot, { recursive: true });
  }
});
