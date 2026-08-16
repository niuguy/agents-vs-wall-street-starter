import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";

const asOf = process.argv.find((argument) => argument.startsWith("--as-of="))?.split("=")[1] ??
  "2026-08-16T17:15:00+01:00";
const startedAt = performance.now();
const inventory = await buildDocumentInventory();
const documentStore = new DocumentStore({ inventory });
const companies = await loadChallengeCompanies();
const bundles = await Promise.all(
  companies.map((company) => buildEventBundle({ company, asOf, inventory, documentStore })),
);
const elapsedMilliseconds = Math.round(performance.now() - startedAt);
const selectedDocumentIds = new Set(
  bundles.flatMap((bundle) =>
    [...bundle.currentDocuments, ...bundle.historicalDocuments].map((document) => document.id),
  ),
);

if (documentStore.readCount !== selectedDocumentIds.size) {
  throw new Error(
    `Document cache mismatch: ${documentStore.readCount} reads for ${selectedDocumentIds.size} selected documents`,
  );
}
if (elapsedMilliseconds > 5_000) {
  throw new Error(`Retrieval benchmark exceeded 5,000 ms: ${elapsedMilliseconds} ms`);
}

for (const bundle of bundles) {
  const passageCount = Object.values(bundle.passagesByMetric).reduce(
    (total, passages) => total + passages.length,
    0,
  );
  console.log(
    `${bundle.ticker}: ${bundle.currentDocuments.length} current docs, ${bundle.historicalDocuments.length} historical docs, ${passageCount} passages`,
  );
}
console.log(
  `PASS retrieval benchmark: ${bundles.length} companies, ${documentStore.readCount} unique document reads, ${elapsedMilliseconds} ms`,
);
