import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import XLSX from "xlsx";

import { createLlmPlanner, llmConfigurationFromEnvironment } from "../src/agents/llm-planner.mjs";
import { buildLlmPlanFirstForecasts } from "../src/agents/plan-first-agent.mjs";
import { assertContract } from "../src/domain/contracts.mjs";
import { calculateForecastsFromPlans } from "../src/forecasting/plan-calculator.mjs";
import { createForecastVersion } from "../src/forecasting/forecast-versions.mjs";
import { generateForecastWorkbooks } from "../src/workbooks/workbook-writer.mjs";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");
export const SYNTHETIC_COMPANY_FIXTURE_PATH = path.join(
  REPOSITORY_ROOT,
  "tests",
  "fixtures",
  "synthetic-company",
  "nova-fy2027.json",
);

export async function loadSyntheticCompanyFixture(fixturePath = SYNTHETIC_COMPANY_FIXTURE_PATH) {
  return JSON.parse(await fs.readFile(fixturePath, "utf8"));
}

async function createWorkbookTemplate({ company, templateDirectory }) {
  await fs.mkdir(templateDirectory, { recursive: true });
  const rows = [
    ["Synthetic company forecast fixture"],
    ["Company", company.company],
    ["Ticker", company.ticker],
    ["Period", company.period],
    [],
    ["Metric", "Units", company.period],
    ...company.metrics.map((metric) => [metric.label, metric.units, 0]),
  ];
  const workbook = XLSX.utils.book_new();
  const summary = XLSX.utils.aoa_to_sheet(rows);
  summary["!cols"] = [{ wch: 28 }, { wch: 18 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(workbook, summary, "Summary");
  const templatePath = path.join(templateDirectory, company.outputFile);
  XLSX.writeFile(workbook, templatePath);
  return templatePath;
}

function targetBundleFromFixture(fixture) {
  const targetSpecs = fixture.targets.map((target) => assertContract("TargetSpec", target.targetSpec));
  const companySpec = Object.freeze(assertContract("CompanySpec", {
    company: fixture.company.company,
    ticker: fixture.company.ticker,
    period: fixture.company.period,
    outputFile: fixture.company.outputFile,
    targets: Object.freeze(targetSpecs),
  }));
  const evidence = Object.freeze(fixture.evidence.map((item) => assertContract("Evidence", item)));
  return Object.freeze({
    asOf: fixture.asOf,
    modelVersion: fixture.modelVersion,
    companySpecs: Object.freeze([companySpec]),
    targets: Object.freeze(fixture.targets.map((target) => Object.freeze({
      ...target,
      companySpec,
      asOf: fixture.asOf,
      evidence,
    }))),
  });
}

function recordedResponsesFetch(fixture, requests) {
  return async (_url, options) => {
    requests.push(JSON.parse(options.body));
    const text = JSON.stringify({ plans: fixture.recordedPlans });
    return {
      ok: true,
      json: async () => ({
        id: "resp-synthetic-company-fixture",
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
        usage: { input_tokens: 1_200, output_tokens: 600, total_tokens: 1_800 },
      }),
    };
  };
}

function assertExpectedForecasts(fixture, forecastBundle) {
  const actual = Object.fromEntries(
    forecastBundle.forecasts.map((forecast) => [forecast.metricId, forecast.pointEstimate]),
  );
  for (const [metricId, expected] of Object.entries(fixture.expectedForecasts)) {
    if (actual[metricId] !== expected) {
      throw new Error(`Synthetic fixture ${metricId}: expected ${expected}, received ${actual[metricId]}`);
    }
  }
  if (Object.keys(actual).length !== Object.keys(fixture.expectedForecasts).length) {
    throw new Error("Synthetic fixture produced an unexpected forecast count");
  }
}

export async function runSyntheticCompanyFixture({
  live = false,
  workingDirectory = path.join(REPOSITORY_ROOT, "research", `synthetic-company-${live ? "live" : "recorded"}`),
} = {}) {
  const fixture = await loadSyntheticCompanyFixture();
  const templateDirectory = path.join(workingDirectory, "templates");
  const outputDirectory = path.join(workingDirectory, "submission");
  const cacheDirectory = path.join(workingDirectory, "model-cache");
  await createWorkbookTemplate({ company: fixture.company, templateDirectory });
  const requests = [];
  const configuration = live
    ? { ...llmConfigurationFromEnvironment(), cacheDirectory }
    : {
      apiUrl: "https://api.openai.invalid/v1/responses",
      apiKey: "synthetic-fixture-key",
      modelId: "synthetic-recorded-openai-response",
      protocol: "responses",
      reasoningEffort: "low",
      maxOutputTokens: 6_000,
      cacheDirectory,
      fetchImpl: recordedResponsesFetch(fixture, requests),
    };
  const planner = createLlmPlanner(configuration);
  const targetBundle = targetBundleFromFixture(fixture);
  const planning = await buildLlmPlanFirstForecasts({
    targetBundle,
    planner,
    plannerModelId: configuration.modelId,
    requireLlmPlans: true,
  });
  const forecastBundle = calculateForecastsFromPlans({ targetBundle, planning });
  assertExpectedForecasts(fixture, forecastBundle);
  const forecastVersion = createForecastVersion({
    asOf: fixture.asOf,
    forecasts: forecastBundle.forecasts,
    plans: planning.plans,
    agentDecisions: planning.decisions,
    modelVersion: fixture.modelVersion,
  });
  const files = await generateForecastWorkbooks({
    companies: [fixture.company],
    forecastBundle,
    templateDirectory,
    outputDirectory,
  });
  const result = {
    fixtureVersion: fixture.fixtureVersion,
    live,
    modelId: configuration.modelId,
    requestCount: requests.length,
    plans: planning.plans.map((plan) => ({
      metricId: plan.metricId,
      recipeId: plan.recipeId,
      status: plan.status,
      evidenceIds: plan.evidenceIds,
    })),
    decisions: planning.decisions.map((decision) => ({
      planId: decision.planId,
      action: decision.action,
    })),
    plannerRuns: planning.plannerRuns,
    forecasts: forecastBundle.forecasts.map((forecast) => ({
      metricId: forecast.metricId,
      pointEstimate: forecast.pointEstimate,
      unit: forecast.unit,
      calculationTrace: forecast.calculationTrace,
    })),
    forecastVersionId: forecastVersion.id,
    workbook: files[0],
  };
  await fs.mkdir(workingDirectory, { recursive: true });
  await fs.writeFile(
    path.join(workingDirectory, "result.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
  );
  return Object.freeze({ fixture, targetBundle, planning, forecastBundle, forecastVersion, files, requests, result });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const live = process.argv.includes("--live");
  const outputArgument = process.argv.find((argument) => argument.startsWith("--output="));
  const workingDirectory = outputArgument
    ? path.resolve(outputArgument.slice("--output=".length))
    : undefined;
  try {
    const run = await runSyntheticCompanyFixture({ live, workingDirectory });
    for (const forecast of run.forecastBundle.forecasts) {
      console.log(`${forecast.metricId}: ${forecast.pointEstimate} ${forecast.unit}`);
    }
    console.log(`PASS synthetic company end-to-end fixture with ${run.planning.plans.length} accepted plans`);
    console.log(`Workbook: ${path.relative(REPOSITORY_ROOT, run.files[0])}`);
  } catch (error) {
    console.error(`FAIL synthetic company fixture: ${error.message}`);
    process.exitCode = 1;
  }
}
