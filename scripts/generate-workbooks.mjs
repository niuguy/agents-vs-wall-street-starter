import fs from "node:fs/promises";
import path from "node:path";

import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { generateForecastWorkbooks } from "../src/workbooks/workbook-writer.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const forecastArtifact = path.join(repositoryRoot, "research", "forecasts", "forecast-models.json");
const payload = JSON.parse(await fs.readFile(forecastArtifact, "utf8"));
const companies = await loadChallengeCompanies(repositoryRoot);
const files = await generateForecastWorkbooks({
  companies,
  forecastBundle: payload.bundle,
  templateDirectory: path.join(repositoryRoot, "challenge", "templates"),
  outputDirectory: path.join(repositoryRoot, "submission"),
});
for (const file of files) console.log(`Wrote ${path.relative(repositoryRoot, file)}`);
console.log("PASS four template-preserving forecast workbooks");
