import fs from "node:fs/promises";
import path from "node:path";

import { evaluateAugmentation } from "../src/synthetic/evaluation.mjs";
import { generateSyntheticDataset } from "../src/synthetic/generator.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const seeds = JSON.parse(await fs.readFile(
  path.join(repositoryRoot, "backtests", "fixtures", "synthetic-seeds.json"),
  "utf8",
));
const dataset = generateSyntheticDataset(seeds);
const evaluation = evaluateAugmentation(dataset);
if (!evaluation.categories.every((category) => category.retained)) {
  throw new Error(`Synthetic categories failed ablation: ${evaluation.categories.filter((item) => !item.retained).map((item) => item.category).join(", ")}`);
}
const outputDirectory = path.join(repositoryRoot, "synthetic", "generated");
await fs.mkdir(outputDirectory, { recursive: true });
const jsonPath = path.join(outputDirectory, "augmentation-report.json");
const markdownPath = path.join(outputDirectory, "augmentation-report.md");
const markdown = [
  "# Synthetic augmentation ablation",
  "",
  "Synthetic cases test extraction, citation, accounting-scope, and abstention guards. They are never historical labels and forecast error is intentionally not measured against invented outcomes.",
  "",
  "| Condition | Extraction accuracy | Citation accuracy | Period/basis accuracy | Unnecessary update rate | Abstention quality | Forecast error | Latency ms | Token cost |",
  "| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |",
  ...Object.entries({ realOnly: evaluation.realOnly, realPlusSyntheticGuards: evaluation.realPlusSyntheticGuards }).map(([name, item]) =>
    `| ${name} | ${item.extractionAccuracy.toFixed(3)} | ${item.citationAccuracy.toFixed(3)} | ${item.accountingPeriodBasisAccuracy.toFixed(3)} | ${item.unnecessaryUpdateRate.toFixed(3)} | ${item.abstentionQuality?.toFixed(3) ?? "n/a"} | not authoritative | ${item.latencyMs.toFixed(3)} | ${item.tokenCost} |`),
  "",
  "## Category retention",
  "",
  ...evaluation.categories.map((item) => `- ${item.category}: ${item.baselineAccuracy.toFixed(3)} → ${item.guardedAccuracy.toFixed(3)} (${item.retained ? "retained" : "rejected"})`),
  "",
].join("\n");
await Promise.all([
  fs.writeFile(jsonPath, `${JSON.stringify(evaluation, null, 2)}\n`, "utf8"),
  fs.writeFile(markdownPath, markdown, "utf8"),
]);
console.log(
  `PASS augmentation ablation: ${evaluation.realOnly.extractionAccuracy.toFixed(3)} -> ${evaluation.realPlusSyntheticGuards.extractionAccuracy.toFixed(3)} across ${dataset.examples.length} fixtures`,
);
