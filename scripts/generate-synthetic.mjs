import fs from "node:fs/promises";
import path from "node:path";

import { generateSyntheticDataset } from "../src/synthetic/generator.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const seeds = JSON.parse(await fs.readFile(
  path.join(repositoryRoot, "backtests", "fixtures", "synthetic-seeds.json"),
  "utf8",
));
const dataset = generateSyntheticDataset(seeds);
const outputDirectory = path.join(repositoryRoot, "synthetic", "generated");
await fs.mkdir(outputDirectory, { recursive: true });
const outputPath = path.join(outputDirectory, "robustness-fixtures.json");
await fs.writeFile(outputPath, `${JSON.stringify(dataset, null, 2)}\n`, "utf8");
console.log(`PASS synthetic generation: ${dataset.examples.length} provenance-safe fixtures`);
console.log(path.relative(repositoryRoot, outputPath));
