import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createLlmPlanner, llmConfigurationFromEnvironment } from "../src/agents/llm-planner.mjs";
import { buildLlmPlanFirstForecasts, validatePlanForTarget } from "../src/agents/plan-first-agent.mjs";
import { createRecordedFixturePlanner } from "../src/agents/recorded-planner.mjs";
import { calculateForecastsFromPlans } from "../src/forecasting/plan-calculator.mjs";
import { evaluateRecipe } from "../src/forecasting/recipe-engine.mjs";
import { redact, runForecastPipeline } from "../src/run.mjs";

const AS_OF = "2026-08-16T16:15:00.000Z";
const repositoryRoot = path.resolve(import.meta.dirname, "..");

function unseenTargetBundle({ includeMargin = true, futureMargin = false } = {}) {
  const targetSpec = Object.freeze({
    id: "NOVA:FY2027:NOVA.operating_profit",
    ticker: "NOVA",
    period: "FY2027",
    metricId: "NOVA.operating_profit",
    label: "Operating profit",
    unit: "USDm",
    accountingBasis: "GAAP",
    outputFile: "NOVA-FY2027.xlsx",
    workbookCell: "C7",
    allowedRecipeIds: ["revenue-margin-bridge"],
  });
  const companySpec = Object.freeze({
    company: "Nova Systems",
    ticker: "NOVA",
    period: "FY2027",
    outputFile: "NOVA-FY2027.xlsx",
    targets: [targetSpec],
  });
  const evidence = [
    { id: "nova-revenue", metricId: "NOVA.turnover", period: "FY2027", value: 275, unit: "USDm", accountingBasis: "GAAP", publishedAt: "2026-08-15", sourceLocator: "fixture://nova#revenue" },
  ];
  if (includeMargin) evidence.push({
    id: "nova-margin",
    metricId: "NOVA.operating_margin",
    period: "FY2027",
    value: 12,
    unit: "%",
    accountingBasis: "GAAP",
    publishedAt: futureMargin ? "2026-08-17" : "2026-08-15",
    sourceLocator: "fixture://nova#margin",
  });
  const assumption = {
    id: "nova-assumption",
    ticker: "NOVA",
    metricId: targetSpec.metricId,
    asOf: AS_OF,
    statement: "Cited turnover converts at the cited operating margin.",
    rationale: "Held-out fixture",
    sourceEvidenceIds: evidence.map((item) => item.id),
    confidence: 0.7,
  };
  const inputBindings = {
    revenue: { value: 275, evidenceIds: ["nova-revenue"] },
    ...(includeMargin ? { marginPercent: { value: 12, evidenceIds: ["nova-margin"] } } : {}),
    outputDigits: { value: 0, evidenceIds: [] },
  };
  const context = Object.freeze({
    companySpec,
    targetSpec,
    asOf: AS_OF,
    evidence: Object.freeze(evidence),
    backtestRecommendation: { selectedRecipeId: "revenue-margin-bridge", selectedMethodId: "COLD_START", observations: 0, reason: "Financial identity" },
    fallbackPlanDraft: {
      recipeId: "revenue-margin-bridge",
      inputBindings,
      evidenceIds: evidence.map((item) => item.id),
      assumptions: [{ id: assumption.id, statement: assumption.statement, confidence: 0.7 }],
      sensitivities: [{ name: "turnover and operating margin", direction: "TWO_SIDED" }],
      confidence: 0.7,
    },
    forecastMetadata: {
      methodId: "LLM_SELECTED_RECIPE",
      tracePrefix: [],
      explicitInterval: null,
      absoluteErrors: [],
      selectionReason: "Held-out LLM recipe selection",
      sensitivityName: "turnover and operating margin",
      counterargument: "The stated margin may not convert if product mix changes.",
      assumption,
    },
  });
  return Object.freeze({
    asOf: AS_OF,
    modelVersion: "held-out-v1",
    companySpecs: [companySpec],
    targets: [context],
  });
}

function unseenPlanner({ omitMargin = false } = {}) {
  return async ({ targetContexts }) => ({
    modelId: "fixture-unseen-llm",
    responseHash: "fixture-response",
    cacheHit: false,
    latencyMs: 1,
    usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
    plans: targetContexts.map((context) => ({
      metricId: context.targetSpec.metricId,
      recipeId: "revenue-margin-bridge",
      inputBindings: {
        revenue: { value: 275, evidenceIds: ["nova-revenue"] },
        ...(!omitMargin ? { marginPercent: { value: 12, evidenceIds: ["nova-margin"] } } : {}),
        outputDigits: { value: 0, evidenceIds: [] },
      },
      assumptions: [{ statement: "Cited turnover converts at the cited operating margin." }],
      sensitivities: [{ name: "turnover and operating margin" }],
      missingInputs: omitMargin ? ["marginPercent"] : [],
      conflicts: [],
      confidence: 0.7,
      decisionTrace: [{ step: "ONTOLOGY", mappings: ["turnover=REVENUE", "operating margin=MARGIN"] }],
    })),
  });
}

test("held-out company is planned before calculation without a precomputed forecast", async () => {
  const targetBundle = unseenTargetBundle();
  const planning = await buildLlmPlanFirstForecasts({
    targetBundle,
    planner: unseenPlanner(),
    plannerModelId: "fixture-unseen-llm",
    requireLlmPlans: true,
  });
  let acceptedBeforeEvaluation = false;
  const bundle = calculateForecastsFromPlans({
    targetBundle,
    planning,
    beforeEvaluate: ({ plan, decision }) => {
      acceptedBeforeEvaluation = plan.status === "ACCEPTED" && decision.action === "FINISH";
    },
    recipeEvaluator: (...args) => {
      assert.equal(acceptedBeforeEvaluation, true);
      return evaluateRecipe(...args);
    },
  });
  assert.equal(bundle.forecasts[0].pointEstimate, 33);
  assert.equal(bundle.forecasts[0].planId, planning.plans[0].id);
});

test("missing, future, invented and unsupported unseen-company inputs fail closed", async () => {
  await assert.rejects(() => buildLlmPlanFirstForecasts({
    targetBundle: unseenTargetBundle({ includeMargin: false }),
    planner: unseenPlanner({ omitMargin: true }),
    plannerModelId: "fixture-unseen-llm",
    requireLlmPlans: true,
  }), /Required LLM planning gate failed/);
  const futureBundle = unseenTargetBundle({ futureMargin: true });
  const result = await buildLlmPlanFirstForecasts({
    targetBundle: futureBundle,
    planner: unseenPlanner(),
    plannerModelId: "fixture-unseen-llm",
    allowDeterministicFallback: false,
  });
  assert.equal(result.decisions[0].action, "ABSTAIN");
  const invented = { ...result.plans[0], status: "PROPOSED", evidenceIds: ["invented"], inputBindings: {
    revenue: { value: 275, evidenceIds: ["invented"] },
    marginPercent: { value: 12, evidenceIds: ["nova-margin"] },
    outputDigits: { value: 0, evidenceIds: [] },
  } };
  assert.ok(validatePlanForTarget(invented, futureBundle.targets[0]).some((error) => /unknown evidence|after asOf/.test(error)));
});

test("strict recorded planning accepts all 12 plans and preserves forecast values", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "strict-llm-run-"));
  try {
    const result = await runForecastPipeline({
      repositoryRoot,
      asOf: AS_OF,
      outputDirectory: path.join(temporaryRoot, "submission"),
      writeArtifacts: false,
      plannerMode: "recorded",
      requireLlmPlans: true,
    });
    assert.equal(result.planning.plans.length, 12);
    assert.ok(result.planning.plans.every((plan) => plan.status === "ACCEPTED"));
    assert.ok(result.planning.decisions.every((decision) => decision.action === "FINISH"));
    assert.deepEqual(result.forecastBundle.forecasts.map((item) => item.pointEstimate), [
      45300, 4.68, 1, 3900, 3.3, 72.5, 900.2, 1.31, 46, 12589, 5.22, 580,
    ]);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("strict planner failure leaves a previous valid submission untouched", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "strict-llm-failure-"));
  const outputDirectory = path.join(temporaryRoot, "submission");
  try {
    await runForecastPipeline({ repositoryRoot, asOf: AS_OF, outputDirectory, writeArtifacts: false });
    const before = Object.fromEntries(await Promise.all((await fs.readdir(outputDirectory)).map(async (name) => [
      name,
      crypto.createHash("sha256").update(await fs.readFile(path.join(outputDirectory, name))).digest("hex"),
    ])));
    await assert.rejects(() => runForecastPipeline({
      repositoryRoot,
      asOf: AS_OF,
      outputDirectory,
      writeArtifacts: false,
      plannerMode: "llm",
      plannerModelId: "broken-llm",
      planner: async () => { throw new Error("provider unavailable"); },
      requireLlmPlans: true,
    }), /Required LLM planning gate failed/);
    const after = Object.fromEntries(await Promise.all((await fs.readdir(outputDirectory)).map(async (name) => [
      name,
      crypto.createHash("sha256").update(await fs.readFile(path.join(outputDirectory, name))).digest("hex"),
    ])));
    assert.deepEqual(after, before);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("LLM adapter executes bounded tools, caches responses and never persists its key", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "llm-adapter-"));
  const requests = [];
  const responses = [
    { choices: [{ message: { content: null, tool_calls: [{ id: "call-1", function: { name: "listForecastRecipes", arguments: "{}" } }] } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
    { choices: [{ message: { content: JSON.stringify({ plans: [{ metricId: "NOVA.operating_profit" }] }) } }], usage: { prompt_tokens: 11, completion_tokens: 6, total_tokens: 17 } },
  ];
  const fetchImpl = async (_url, options) => {
    requests.push(options);
    const payload = responses.shift();
    return { ok: true, json: async () => payload };
  };
  try {
    const planner = createLlmPlanner({
      apiUrl: "https://provider.invalid/chat/completions",
      apiKey: "super-secret-test-key",
      modelId: "test-model",
      fetchImpl,
      cacheDirectory: temporaryRoot,
    });
    const targetBundle = unseenTargetBundle();
    const args = {
      companySpec: targetBundle.companySpecs[0],
      targetContexts: targetBundle.targets,
      evidence: targetBundle.targets[0].evidence,
      asOf: AS_OF,
      validationFeedback: {},
      callTool: async (name) => name === "listForecastRecipes" ? [{ id: "revenue-margin-bridge" }] : null,
    };
    const first = await planner(args);
    const second = await planner(args);
    assert.equal(requests.length, 2);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(first.usage.totalTokens, 32);
    const cacheText = await fs.readFile(path.join(temporaryRoot, `${first.requestHash}.json`), "utf8");
    assert.doesNotMatch(cacheText, /super-secret-test-key/);
    assert.match(requests[0].headers.authorization, /super-secret-test-key/);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("OpenAI Responses adapter uses structured plans, continues tool calls and never persists its key", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "openai-responses-adapter-"));
  const requests = [];
  const responses = [
    {
      id: "resp-1",
      status: "completed",
      output: [{ type: "function_call", call_id: "call-1", name: "listForecastRecipes", arguments: "{}" }],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    },
    {
      id: "resp-2",
      status: "completed",
      output: [{
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify({
          plans: [{
            metricId: "NOVA.operating_profit",
            recipeId: "revenue-margin-bridge",
            inputBindings: [
              { name: "revenue", value: 275, evidenceIds: ["nova-revenue"] },
              { name: "marginPercent", value: 12, evidenceIds: ["nova-margin"] },
              { name: "outputDigits", value: 0, evidenceIds: [] },
            ],
            assumptions: [],
            sensitivities: [],
            missingInputs: [],
            conflicts: [],
            confidence: 0.7,
            decisionTrace: [],
          }],
        }) }],
      }],
      usage: { input_tokens: 11, output_tokens: 6, total_tokens: 17 },
    },
  ];
  const fetchImpl = async (_url, options) => {
    requests.push(options);
    return { ok: true, json: async () => responses.shift() };
  };
  try {
    const planner = createLlmPlanner({
      apiUrl: "https://api.openai.invalid/v1/responses",
      apiKey: "super-secret-openai-test-key",
      modelId: "gpt-test",
      protocol: "responses",
      fetchImpl,
      cacheDirectory: temporaryRoot,
    });
    const targetBundle = unseenTargetBundle();
    const args = {
      companySpec: targetBundle.companySpecs[0],
      targetContexts: targetBundle.targets,
      evidence: targetBundle.targets[0].evidence,
      asOf: AS_OF,
      validationFeedback: {},
      callTool: async (name) => name === "listForecastRecipes" ? [{ id: "revenue-margin-bridge" }] : null,
    };
    const first = await planner(args);
    const second = await planner(args);
    assert.equal(requests.length, 2);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(first.usage.totalTokens, 32);
    assert.equal(JSON.parse(requests[0].body).text.format.type, "json_schema");
    const continuation = JSON.parse(requests[1].body).input;
    assert.ok(continuation.some((item) => item.type === "function_call_output" && item.call_id === "call-1"));
    const cacheText = await fs.readFile(path.join(temporaryRoot, `${first.requestHash}.json`), "utf8");
    assert.doesNotMatch(cacheText, /super-secret-openai-test-key/);
    assert.match(requests[0].headers.authorization, /super-secret-openai-test-key/);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("live LLM mode fails clearly when provider configuration is absent", () => {
  assert.throws(() => llmConfigurationFromEnvironment({}), /LLM_API_URL, LLM_API_KEY, LLM_MODEL/);
  const openai = llmConfigurationFromEnvironment({ OPENAI_API_KEY: "test-key" });
  assert.equal(openai.apiUrl, "https://api.openai.com/v1/responses");
  assert.equal(openai.modelId, "gpt-5.6-luna");
  assert.equal(openai.protocol, "responses");
  assert.equal(openai.reasoningEffort, "low");
  assert.equal(typeof createRecordedFixturePlanner(), "function");
});

test("run-log redaction preserves usage counts while removing credentials", () => {
  assert.deepEqual(redact({
    apiKey: "secret-key",
    authorization: "Bearer secret-key",
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  }), {
    apiKey: "[REDACTED]",
    authorization: "[REDACTED]",
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  });
});
