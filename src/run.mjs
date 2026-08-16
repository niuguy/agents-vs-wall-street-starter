import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { writeAgentArtifacts } from "./agents/agent-report.mjs";
import { createLlmPlanner, llmConfigurationFromEnvironment } from "./agents/llm-planner.mjs";
import {
  buildDeterministicPlanFirstForecasts,
  buildLlmPlanFirstForecasts,
} from "./agents/plan-first-agent.mjs";
import { createRecordedFixturePlanner } from "./agents/recorded-planner.mjs";
import { runBaselineBacktests, summarizeBacktests } from "./backtesting/baselines.mjs";
import { buildHistoricalDataset } from "./backtesting/historical-labels.mjs";
import { writeBacktestArtifacts } from "./backtesting/report.mjs";
import { buildDocumentInventory } from "./data/document-inventory.mjs";
import { DocumentStore } from "./data/document-store.mjs";
import { buildEventBundle, loadChallengeCompanies } from "./data/event-bundle.mjs";
import { assertContract } from "./domain/contracts.mjs";
import { assertEvidenceBundle, extractEvidenceBundle } from "./evidence/extract-evidence.mjs";
import { writeEvidenceArtifacts } from "./evidence/research-report.mjs";
import { writeForecastArtifacts } from "./forecasting/forecast-report.mjs";
import { calculateForecastsFromPlans } from "./forecasting/plan-calculator.mjs";
import { buildChallengeTargetBundle } from "./forecasting/forecast-targets.mjs";
import { createForecastVersion } from "./forecasting/forecast-versions.mjs";
import {
  runCandidateModelBacktests,
  selectForecastMethods,
  selectedBacktestPortfolio,
} from "./forecasting/model-comparison.mjs";
import { assertForecastGates, runForecastGates } from "./validation/forecast-gates.mjs";
import { writeValidationArtifacts } from "./validation/validation-report.mjs";
import { generateForecastWorkbooks } from "./workbooks/workbook-writer.mjs";

const DEFAULT_REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");

function isoTimestamp(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return `${value}T23:59:59.999Z`;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf()) || !/[zZ]|[+-]\d{2}:\d{2}$/.test(value)) {
    throw new TypeError("asOf must be an ISO date or timezone-qualified timestamp");
  }
  return parsed.toISOString();
}

function stableHash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function fileHash(filePath) {
  return stableHash(await fs.readFile(filePath));
}

async function callFaultInjector(faultInjector, stage, context = {}) {
  if (faultInjector) await faultInjector({ stage, ...context });
}

export async function withTimeout(operation, timeoutMs, label = "operation") {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function withRetries(operation, { retries = 1, timeoutMs = 10_000, label = "operation" } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await withTimeout(operation, timeoutMs, `${label} attempt ${attempt + 1}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function currentCommit(repositoryRoot) {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function safeLogName(timestamp, prefix = "run") {
  return `${prefix}-${timestamp.replace(/[:.]/g, "-")}.json`;
}

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    /^(?:input|output|total|cached|reasoning)Tokens$/i.test(key)
      ? redact(item)
      : /secret|token|password|authorization|api.?key/i.test(key) ? "[REDACTED]" : redact(item),
  ]));
}

async function sourceHashes({ inventory, companies, repositoryRoot }) {
  const paths = [
    "challenge/companies.json",
    ...companies.map((company) => `challenge/templates/${company.outputFile}`),
    ...inventory.documents.map((document) => document.relativePath),
  ].sort();
  const hashes = {};
  for (const relativePath of paths) hashes[relativePath] = await fileHash(path.join(repositoryRoot, relativePath));
  return hashes;
}

async function outputHashes({ companies, outputDirectory, repositoryRoot }) {
  const hashes = {};
  for (const company of companies) {
    const filePath = path.join(outputDirectory, company.outputFile);
    hashes[path.relative(repositoryRoot, filePath).split(path.sep).join("/")] = await fileHash(filePath);
  }
  return hashes;
}

export async function runForecastPipeline({
  repositoryRoot = DEFAULT_REPOSITORY_ROOT,
  asOf = new Date().toISOString(),
  outputDirectory = path.join(repositoryRoot, "submission"),
  researchDirectory = path.join(repositoryRoot, "research"),
  logDirectory = path.join(repositoryRoot, "logs"),
  liveEventProvider = null,
  faultInjector = null,
  writeArtifacts = true,
  plannerMode = "deterministic",
  requireLlmPlans = false,
  planner = null,
  plannerModelId = null,
  plannerLimits = undefined,
  plannerDecisionCache = null,
} = {}) {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const normalizedAsOf = isoTimestamp(asOf);
  const commit = currentCommit(repositoryRoot);
  const inventory = await buildDocumentInventory({ repositoryRoot });
  await callFaultInjector(faultInjector, "after-inventory", { inventory });
  const documentStore = new DocumentStore({ inventory, repositoryRoot });
  const companies = await loadChallengeCompanies(repositoryRoot);
  const resilientLiveProvider = liveEventProvider
    ? (request) => withRetries(() => liveEventProvider(request), {
      retries: 1,
      timeoutMs: 10_000,
      label: `${request.ticker} live freshness`,
    })
    : null;

  const historicalPromise = buildHistoricalDataset({ inventory, documentStore, companies });
  const evidenceResults = await Promise.all(companies.map(async (company) => {
    await callFaultInjector(faultInjector, "before-company", { ticker: company.ticker });
    const eventBundle = await buildEventBundle({
      company,
      asOf: normalizedAsOf,
      inventory,
      documentStore,
    });
    const evidence = assertEvidenceBundle(
      await extractEvidenceBundle({ company, bundle: eventBundle, documentStore, inventory }),
    );
    await callFaultInjector(faultInjector, "after-evidence", { ticker: company.ticker, evidence });
    return evidence;
  }));
  const dataset = await historicalPromise;
  const baselineRecords = runBaselineBacktests(dataset);
  const candidateRecords = runCandidateModelBacktests(dataset);
  const selections = selectForecastMethods({ baselineRecords, candidateRecords });
  const portfolio = selectedBacktestPortfolio({ baselineRecords, candidateRecords, selections });
  if (!(portfolio.meanProxyRelativeScore < portfolio.previousActualMeanProxyRelativeScore)) {
    throw new Error("Selected model portfolio did not improve on previous actual");
  }
  const targetBundle = buildChallengeTargetBundle({
    companies,
    evidenceResults,
    dataset,
    selections,
    backtestRecords: [...baselineRecords, ...candidateRecords],
    asOf: normalizedAsOf,
  });
  let resolvedPlanner = planner;
  let resolvedPlannerModelId = plannerModelId;
  if (plannerMode === "recorded") {
    resolvedPlannerModelId ??= "recorded-fixture-llm";
    resolvedPlanner ??= createRecordedFixturePlanner({ modelId: resolvedPlannerModelId });
  } else if (plannerMode === "llm" && !resolvedPlanner) {
    const configuration = llmConfigurationFromEnvironment();
    resolvedPlannerModelId ??= configuration.modelId;
    resolvedPlanner = createLlmPlanner(configuration);
  }
  if (!["deterministic", "llm", "recorded"].includes(plannerMode)) {
    throw new TypeError(`Unknown planner mode: ${plannerMode}`);
  }
  if (requireLlmPlans && plannerMode === "deterministic") {
    throw new Error("--require-llm-plans requires --planner=llm or --planner=recorded");
  }
  const planning = plannerMode === "deterministic"
    ? buildDeterministicPlanFirstForecasts({ targetBundle })
    : await buildLlmPlanFirstForecasts({
      targetBundle,
      planner: resolvedPlanner,
      plannerModelId: resolvedPlannerModelId,
      requireLlmPlans,
      allowDeterministicFallback: !requireLlmPlans,
      limits: plannerLimits,
      decisionCache: plannerDecisionCache,
    });
  const forecastBundle = calculateForecastsFromPlans({
    targetBundle,
    planning,
    asOf: normalizedAsOf,
  });
  const forecastVersion = createForecastVersion({
    asOf: normalizedAsOf,
    forecasts: forecastBundle.forecasts,
    plans: planning.plans,
    agentDecisions: planning.decisions,
    modelVersion: forecastBundle.modelVersion,
  });
  const gates = assertForecastGates(await runForecastGates({
    bundle: forecastBundle,
    companies,
    inventory,
    asOf: normalizedAsOf,
    liveEventProvider: resilientLiveProvider,
  }));
  await callFaultInjector(faultInjector, "before-publication", { forecastBundle, gates });

  if (writeArtifacts) {
    await Promise.all([
      ...evidenceResults.map((result) =>
        writeEvidenceArtifacts(result, path.join(researchDirectory, "evidence"))),
      writeBacktestArtifacts(
        { dataset, records: baselineRecords, summary: summarizeBacktests(baselineRecords) },
        path.join(researchDirectory, "backtests"),
      ),
      writeForecastArtifacts(
        { bundle: forecastBundle, selections, portfolio },
        path.join(researchDirectory, "forecasts"),
      ),
      writeAgentArtifacts(
        { planning, forecastVersion },
        path.join(researchDirectory, "forecast-plans"),
      ),
      writeValidationArtifacts(gates, path.join(researchDirectory, "forecasts")),
    ]);
  }
  const files = await generateForecastWorkbooks({
    companies,
    forecastBundle,
    templateDirectory: path.join(repositoryRoot, "challenge", "templates"),
    outputDirectory,
  });
  const [inputHashes, generatedHashes] = await Promise.all([
    sourceHashes({ inventory, companies, repositoryRoot }),
    outputHashes({ companies, outputDirectory, repositoryRoot }),
  ]);
  const companiesPayload = companies.map((company) => {
    const evidence = evidenceResults.find((item) => item.ticker === company.ticker);
    return Object.freeze({
      ticker: company.ticker,
      status: "PASS",
      evidenceCandidateCount: evidence.candidates.length,
      selectedEvidenceIds: evidence.selected.map((item) => item.id),
      forecasts: forecastBundle.forecasts.filter((forecast) => forecast.ticker === company.ticker),
      forecastPlans: planning.plans.filter((plan) => plan.ticker === company.ticker),
      agentDecisions: planning.decisions.filter((decision) =>
        planning.plans.some((plan) => plan.ticker === company.ticker && plan.id === decision.planId)),
      agentToolCalls: planning.toolCalls.filter((call) => call.ticker === company.ticker),
    });
  });
  const configHash = inputHashes["challenge/companies.json"];
  const manifest = assertContract("RunManifest", {
    runId: stableHash(`${commit}|${normalizedAsOf}|${configHash}`).slice(0, 24),
    startedAt,
    asOf: normalizedAsOf,
    commit,
    configHash,
    status: "PASS",
    companyRuns: companiesPayload,
    sourceHashes: inputHashes,
    outputHashes: generatedHashes,
    completedAt: new Date().toISOString(),
    runtimeMs: Math.round(performance.now() - started),
    modelVersion: forecastBundle.modelVersion,
    validationMode: gates.mode,
    validationResults: gates.validationResults,
    assumptions: forecastBundle.assumptions,
    forecastVersion,
    forecastPlans: planning.plans,
    agentDecisions: planning.decisions,
    agentToolCalls: planning.toolCalls,
    dependencyEdges: planning.dependencyEdges,
    eventRevisions: [],
    modelIdentifiers: Object.freeze([
      Object.freeze({
        role: "planner",
        modelId: planning.plannerModelId,
        promptVersion: "company-plan-first-v1",
        mode: planning.plannerMode,
        required: requireLlmPlans,
      }),
      Object.freeze({ role: "calculator", modelId: forecastBundle.modelVersion, formulaVersion: "forecast-recipes-v1" }),
    ]),
    plannerRuns: planning.plannerRuns,
    calculations: forecastBundle.forecasts.map((forecast) => Object.freeze({
      forecastId: forecast.id,
      metricId: forecast.metricId,
      recipeId: forecast.recipeId,
      recipeInputs: forecast.recipeInputs,
      pointEstimate: forecast.pointEstimate,
      trace: forecast.calculationTrace,
    })),
  });
  let logPath = null;
  if (writeArtifacts) {
    await fs.mkdir(logDirectory, { recursive: true });
    logPath = path.join(logDirectory, safeLogName(startedAt));
    await fs.writeFile(logPath, `${JSON.stringify(redact(manifest), null, 2)}\n`, "utf8");
  }
  return Object.freeze({
    manifest: Object.freeze(manifest),
    forecastBundle,
    evidenceResults,
    planning,
    targetBundle,
    forecastVersion,
    gates,
    files,
    logPath,
  });
}

async function writeFailureLog({ repositoryRoot, logDirectory, asOf, error }) {
  const timestamp = new Date().toISOString();
  await fs.mkdir(logDirectory, { recursive: true });
  const payload = redact({
    status: "FAIL",
    failedAt: timestamp,
    asOf,
    commit: currentCommit(repositoryRoot),
    error: { name: error.name, message: error.message, stack: error.stack },
  });
  const logPath = path.join(logDirectory, safeLogName(timestamp, "failed"));
  await fs.writeFile(logPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return logPath;
}

function cliArgument(prefix) {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const repositoryRoot = DEFAULT_REPOSITORY_ROOT;
  const asOf = cliArgument("--as-of=") ?? new Date().toISOString();
  const plannerMode = cliArgument("--planner=") ?? "deterministic";
  const requireLlmPlans = process.argv.includes("--require-llm-plans");
  const logDirectory = path.join(repositoryRoot, "logs");
  try {
    const result = await runForecastPipeline({
      repositoryRoot,
      asOf,
      logDirectory,
      plannerMode,
      requireLlmPlans,
    });
    for (const forecast of result.forecastBundle.forecasts) {
      console.log(`${forecast.metricId}: ${forecast.pointEstimate} ${forecast.unit}`);
    }
    console.log(`PASS final forecast run ${result.manifest.runId} in ${result.manifest.runtimeMs} ms`);
    console.log(`Manifest: ${path.relative(repositoryRoot, result.logPath)}`);
  } catch (error) {
    const failureLog = await writeFailureLog({ repositoryRoot, logDirectory, asOf, error });
    console.error(`FAIL forecast run: ${error.message}`);
    console.error(`Failure log: ${path.relative(repositoryRoot, failureLog)}`);
    process.exitCode = 1;
  }
}
