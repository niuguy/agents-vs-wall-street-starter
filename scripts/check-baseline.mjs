import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

export const EXPECTED_BASELINE = Object.freeze({
  corpusFrozenAt: "2026-08-14",
  documentCount: 1_139,
  documentTypes: Object.freeze({
    "call-transcripts": 538,
    filings: 507,
    slides: 94,
  }),
  outputFiles: Object.freeze([
    "ADI-FY2026Q3.xlsx",
    "DE-FY2026Q3.xlsx",
    "HAS-FY2026.xlsx",
    "HD-FY2026Q2.xlsx",
  ]),
});

async function readPrefix(filePath, length = 1_024) {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function checkBaseline(repositoryRoot = root) {
  const configPath = path.join(repositoryRoot, "challenge", "companies.json");
  const documentRoot = path.join(repositoryRoot, "challenge", "offline-data");
  const templateRoot = path.join(repositoryRoot, "challenge", "templates");
  const config = JSON.parse(await fs.readFile(configPath, "utf8"));

  const outputFiles = config.companies.map((company) => company.outputFile).sort();
  if (JSON.stringify(outputFiles) !== JSON.stringify(EXPECTED_BASELINE.outputFiles)) {
    throw new Error(`Unexpected challenge output files: ${outputFiles.join(", ")}`);
  }

  const entries = await fs.readdir(documentRoot, { recursive: true, withFileTypes: true });
  const documentFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    .filter((filePath) => !["INDEX.md", "README.md"].includes(path.basename(filePath)));

  if (documentFiles.length !== EXPECTED_BASELINE.documentCount) {
    throw new Error(
      `Expected ${EXPECTED_BASELINE.documentCount} corpus documents, found ${documentFiles.length}`,
    );
  }

  const typeCounts = Object.fromEntries(
    Object.keys(EXPECTED_BASELINE.documentTypes).map((documentType) => [documentType, 0]),
  );
  for (const filePath of documentFiles) {
    const documentType = Object.keys(typeCounts).find((name) =>
      filePath.includes(`${path.sep}${name}${path.sep}`),
    );
    if (!documentType) throw new Error(`Unrecognized document directory: ${filePath}`);
    typeCounts[documentType] += 1;

    const prefix = await readPrefix(filePath);
    if (!prefix.includes(`corpus_frozen_at: "${EXPECTED_BASELINE.corpusFrozenAt}"`)) {
      throw new Error(`Unexpected or missing corpus freeze date: ${filePath}`);
    }
  }

  for (const [documentType, expectedCount] of Object.entries(EXPECTED_BASELINE.documentTypes)) {
    if (typeCounts[documentType] !== expectedCount) {
      throw new Error(
        `Expected ${expectedCount} ${documentType} documents, found ${typeCounts[documentType]}`,
      );
    }
  }

  await Promise.all(
    EXPECTED_BASELINE.outputFiles.map((fileName) => fs.access(path.join(templateRoot, fileName))),
  );

  return {
    companies: config.companies.length,
    corpusFrozenAt: EXPECTED_BASELINE.corpusFrozenAt,
    documentCount: documentFiles.length,
    documentTypes: typeCounts,
    outputFiles,
  };
}

async function main() {
  try {
    const result = await checkBaseline();
    console.log(
      `PASS baseline: ${result.companies} companies, ${result.documentCount} documents, frozen ${result.corpusFrozenAt}`,
    );
    console.log(
      `Documents: ${result.documentTypes.filings} filings, ${result.documentTypes["call-transcripts"]} transcript sections, ${result.documentTypes.slides} slides`,
    );
    console.log(`Templates: ${result.outputFiles.join(", ")}`);
  } catch (error) {
    console.error(`FAIL baseline: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
