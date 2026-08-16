import fs from "node:fs/promises";
import path from "node:path";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const logDirectory = path.join(repositoryRoot, "logs");
const explicitPath = process.argv.find((argument) => argument.startsWith("--manifest="))?.slice("--manifest=".length);
let manifestPath = explicitPath ? path.resolve(repositoryRoot, explicitPath) : null;
if (!manifestPath) {
  const names = (await fs.readdir(logDirectory))
    .filter((name) => /^run-.*\.json$/.test(name))
    .sort();
  if (names.length === 0) throw new Error("No successful run manifest exists in logs/");
  manifestPath = path.join(logDirectory, names.at(-1));
}
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
const planner = manifest.modelIdentifiers?.find((item) => item.role === "planner");
const plans = manifest.forecastPlans ?? [];
const decisions = manifest.agentDecisions ?? [];
const failures = [];
if (manifest.status !== "PASS") failures.push("manifest status is not PASS");
if (planner?.mode !== "llm" || planner?.required !== true) failures.push("planner was not run in required LLM mode");
if (!planner?.modelId || /deterministic|recorded-fixture/i.test(planner.modelId)) failures.push("planner model is not a live configured LLM");
if (plans.length !== 12 || plans.some((plan) => plan.status !== "ACCEPTED")) failures.push("exactly 12 ACCEPTED plans are required");
if (decisions.length !== 12 || decisions.some((decision) => decision.action !== "FINISH")) failures.push("exactly 12 FINISH decisions are required");
if ((manifest.plannerRuns ?? []).length !== 4) failures.push("exactly four company planner runs are required");
if (failures.length > 0) {
  console.error(`FAIL LLM run: ${failures.join("; ")}`);
  process.exitCode = 1;
} else {
  console.log(`PASS required LLM run: ${planner.modelId}, 12 accepted plans across four companies`);
}
