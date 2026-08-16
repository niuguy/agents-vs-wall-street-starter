import path from "node:path";

import { buildDocumentInventory } from "../src/data/document-inventory.mjs";
import { DocumentStore } from "../src/data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { assertEvidenceBundle, extractEvidenceBundle } from "../src/evidence/extract-evidence.mjs";
import { writeEvidenceArtifacts } from "../src/evidence/research-report.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const checkOnly = process.argv.includes("--check");
const asOfArgument = process.argv.find((argument) => argument.startsWith("--as-of="));
const asOf = asOfArgument?.slice("--as-of=".length) ?? "2026-08-14";
const inventory = await buildDocumentInventory({ repositoryRoot });
const documentStore = new DocumentStore({ inventory, repositoryRoot });
const companies = await loadChallengeCompanies(repositoryRoot);
const startedAt = performance.now();

const results = await Promise.all(
  companies.map(async (company) => {
    const bundle = await buildEventBundle({ company, asOf, inventory, documentStore });
    const result = assertEvidenceBundle(
      await extractEvidenceBundle({ company, bundle, documentStore, inventory }),
    );
    if (!checkOnly) {
      await writeEvidenceArtifacts(result, path.join(repositoryRoot, "research", "evidence"));
    }
    return result;
  }),
);

for (const result of results) {
  console.log(
    `${result.ticker}: ${result.selected.length} selected facts from ${result.candidates.length} candidates (${result.status})`,
  );
}
console.log(
  `PASS evidence extraction: ${results.length} companies in ${Math.round(performance.now() - startedAt)} ms${checkOnly ? " (check only)" : ""}`,
);
