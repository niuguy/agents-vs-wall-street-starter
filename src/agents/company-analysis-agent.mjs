import crypto from "node:crypto";

import {
  assertContract,
  validateDependencyGraph,
  validateForecastPlanIntegrity,
} from "../domain/contracts.mjs";
import { FORECAST_RECIPE_IDS, getForecastRecipe } from "../forecasting/recipe-engine.mjs";
import { createAgentTools } from "./agent-tools.mjs";

export const AGENT_PROMPT_VERSION = "company-analysis-v1";
export const DEFAULT_AGENT_LIMITS = Object.freeze({
  maxIterations: 2,
  maxToolCalls: 12,
  maxWallTimeMs: 5_000,
  maxModelTokens: 4_000,
});

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function iso(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : new Date(value).toISOString();
}

function estimateTokens(value) {
  return Math.ceil(JSON.stringify(value).length / 4);
}

function makeBindings(forecast) {
  return Object.freeze(Object.fromEntries(
    Object.entries(forecast.recipeInputs).map(([name, value]) => [name, Object.freeze({
      value,
      evidenceIds: Object.freeze(forecast.recipeInputEvidence[name] ?? []),
    })]),
  ));
}

function deterministicPlan({ forecast, assumption, asOf, status, reason }) {
  return assertContract("ForecastPlan", {
    id: stableId([forecast.id, forecast.recipeId, AGENT_PROMPT_VERSION]),
    ticker: forecast.ticker,
    period: forecast.period,
    metricId: forecast.metricId,
    asOf: iso(asOf),
    recipeId: forecast.recipeId,
    formulaVersion: forecast.formulaVersion,
    evidenceIds: Object.freeze([...forecast.evidenceIds]),
    inputBindings: makeBindings(forecast),
    assumptions: Object.freeze(assumption ? [Object.freeze({
      id: assumption.id,
      statement: assumption.statement,
      confidence: assumption.confidence,
    })] : []),
    sensitivities: Object.freeze([...(forecast.sensitivityDrivers ?? [])]),
    missingInputs: Object.freeze([]),
    conflicts: Object.freeze([]),
    confidence: assumption?.confidence ?? 0.5,
    decisionTrace: Object.freeze([Object.freeze({
      step: "DETERMINISTIC_CONFIGURATION",
      reason,
      recipeIdentity: getForecastRecipe(forecast.recipeId).financialIdentity,
    })]),
    status,
  });
}

function makeAbstentionPlan({ forecast, asOf, reason }) {
  const plan = deterministicPlan({ forecast, assumption: null, asOf, status: "ABSTAINED", reason });
  return Object.freeze({
    ...plan,
    missingInputs: Object.freeze(["valid_agent_plan"]),
    confidence: 0,
  });
}

function makeDecision({ plan, action, reason, iteration, toolCallsUsed, modelId, asOf }) {
  return Object.freeze(assertContract("AgentDecision", {
    id: stableId([plan.id, action, reason, String(iteration)]),
    planId: plan.id,
    action,
    reason,
    iteration,
    toolCallsUsed,
    modelId,
    promptVersion: AGENT_PROMPT_VERSION,
    createdAt: iso(asOf),
  }));
}

async function within(milliseconds, operation) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Agent wall-time budget exhausted at ${milliseconds} ms`)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runCompanyAnalysisAgent({
  ticker,
  forecasts,
  assumptions = [],
  evidence = [],
  eventBundle = null,
  dependencyEdges = [],
  asOf,
  planner = null,
  plannerModelId = "deterministic-fallback",
  limits = DEFAULT_AGENT_LIMITS,
  allowDeterministicFallback = true,
  decisionCache = null,
}) {
  const appliedLimits = Object.freeze({ ...DEFAULT_AGENT_LIMITS, ...limits });
  const evidenceIds = new Set([
    ...evidence.map((item) => item.id),
    ...forecasts.flatMap((forecast) => forecast.evidenceIds),
  ]);
  const assumptionById = new Map(assumptions.map((item) => [item.id, item]));
  const tools = createAgentTools({
    evidence,
    eventBundle,
    dependencyEdges,
    asOf,
    maxToolCalls: appliedLimits.maxToolCalls,
  });
  const plans = [];
  const decisions = [];

  for (const forecast of forecasts) {
    if (forecast.ticker !== ticker) throw new Error(`Agent ${ticker} received forecast for ${forecast.ticker}`);
    const fallback = () => deterministicPlan({
      forecast,
      assumption: assumptionById.get(forecast.assumptionIds[0]),
      asOf,
      status: "FALLBACK",
      reason: "Predeclared recipe selected by leakage-safe backtesting",
    });
    const cacheKey = stableId([
      ticker,
      forecast.metricId,
      iso(asOf),
      plannerModelId,
      AGENT_PROMPT_VERSION,
      ...forecast.evidenceIds,
    ]);
    const cached = decisionCache?.get(cacheKey);
    if (cached) {
      plans.push(cached.plan);
      decisions.push(cached.decision);
      continue;
    }

    let acceptedPlan = null;
    let finalReason = planner ? "Planner did not return a valid plan" : "No external planner configured";
    let iteration = 0;
    let tokensUsed = 0;
    const callsBefore = tools.calls;
    if (planner) {
      for (iteration = 1; iteration <= appliedLimits.maxIterations; iteration += 1) {
        try {
          const proposal = await within(appliedLimits.maxWallTimeMs, () => planner({
            ticker,
            forecast,
            asOf: iso(asOf),
            iteration,
            limits: appliedLimits,
            callTool: tools.invoke,
          }));
          tokensUsed += estimateTokens(proposal);
          if (tokensUsed > appliedLimits.maxModelTokens) {
            finalReason = `Model-token budget exhausted at ${appliedLimits.maxModelTokens}`;
            break;
          }
          const errors = validateForecastPlanIntegrity(proposal, {
            evidenceIds,
            recipeIds: FORECAST_RECIPE_IDS,
          });
          if (errors.length === 0 && proposal.ticker === ticker && proposal.metricId === forecast.metricId) {
            acceptedPlan = Object.freeze({ ...proposal, status: "ACCEPTED" });
            break;
          }
          finalReason = errors.length > 0 ? errors.join("; ") : "Planner changed the assigned company or metric";
        } catch (error) {
          finalReason = error.message;
          break;
        }
      }
    }

    let plan;
    let decision;
    if (acceptedPlan) {
      plan = acceptedPlan;
      decision = makeDecision({
        plan,
        action: "FINISH",
        reason: "Planner proposal passed schema, citation, company and metric validation",
        iteration,
        toolCallsUsed: tools.calls - callsBefore,
        modelId: plannerModelId,
        asOf,
      });
    } else if (allowDeterministicFallback) {
      plan = Object.freeze(fallback());
      decision = makeDecision({
        plan,
        action: "DETERMINISTIC_FALLBACK",
        reason: finalReason,
        iteration: Math.min(iteration, appliedLimits.maxIterations),
        toolCallsUsed: tools.calls - callsBefore,
        modelId: plannerModelId,
        asOf,
      });
    } else {
      plan = makeAbstentionPlan({ forecast, asOf, reason: finalReason });
      decision = makeDecision({
        plan,
        action: "ABSTAIN",
        reason: finalReason,
        iteration: Math.min(iteration, appliedLimits.maxIterations),
        toolCallsUsed: tools.calls - callsBefore,
        modelId: plannerModelId,
        asOf,
      });
    }
    plans.push(plan);
    decisions.push(decision);
    decisionCache?.set(cacheKey, Object.freeze({ plan, decision }));
  }

  const outputEdges = plans.flatMap((plan, index) => {
    const forecast = forecasts[index];
    return [
      ...plan.evidenceIds.map((evidenceId) => Object.freeze({ from: evidenceId, to: plan.id, type: "EVIDENCE_INPUT" })),
      ...forecast.assumptionIds.map((assumptionId) => Object.freeze({ from: assumptionId, to: plan.id, type: "ASSUMPTION_INPUT" })),
      Object.freeze({ from: plan.id, to: forecast.id, type: "PLAN_OUTPUT" }),
    ];
  });
  const nodeIds = new Set(outputEdges.flatMap((edge) => [edge.from, edge.to]));
  const graphErrors = validateDependencyGraph(outputEdges, { nodeIds });
  if (graphErrors.length > 0) throw new Error(graphErrors.join("; "));
  return Object.freeze({
    ticker,
    asOf: iso(asOf),
    limits: appliedLimits,
    plans: Object.freeze(plans),
    decisions: Object.freeze(decisions),
    toolCalls: tools.trace,
    dependencyEdges: Object.freeze(outputEdges),
  });
}

export async function buildForecastPlans({ bundle, evidenceResults, asOf, ...agentOptions }) {
  const outputs = [];
  for (const ticker of [...new Set(bundle.forecasts.map((forecast) => forecast.ticker))]) {
    const forecasts = bundle.forecasts.filter((forecast) => forecast.ticker === ticker);
    const result = evidenceResults?.find((item) => item.ticker === ticker);
    outputs.push(await runCompanyAnalysisAgent({
      ticker,
      forecasts,
      assumptions: bundle.assumptions.filter((assumption) => assumption.ticker === ticker),
      evidence: result?.selected ?? [],
      asOf,
      ...agentOptions,
    }));
  }
  return Object.freeze({
    plans: Object.freeze(outputs.flatMap((output) => output.plans)),
    decisions: Object.freeze(outputs.flatMap((output) => output.decisions)),
    toolCalls: Object.freeze(outputs.flatMap((output) =>
      output.toolCalls.map((call) => Object.freeze({ ...call, ticker: output.ticker })))),
    dependencyEdges: Object.freeze(outputs.flatMap((output) => output.dependencyEdges)),
  });
}
