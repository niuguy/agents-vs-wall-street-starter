import crypto from "node:crypto";

import {
  assertContract,
  validateDependencyGraph,
  validateForecastPlanIntegrity,
} from "../domain/contracts.mjs";
import { FORECAST_RECIPE_IDS, getForecastRecipe } from "../forecasting/recipe-engine.mjs";
import { createAgentTools } from "./agent-tools.mjs";

export const PLAN_FIRST_PROMPT_VERSION = "company-plan-first-v1";
export const PLAN_FIRST_LIMITS = Object.freeze({
  maxIterations: 2,
  maxToolCalls: 24,
  maxWallTimeMs: 90_000,
  maxModelTokens: 20_000,
});

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameValue(left, right) {
  return stableJson(left) === stableJson(right);
}

function planId(target, recipeId, bindings) {
  return stableId([target.id, recipeId, stableJson(bindings), PLAN_FIRST_PROMPT_VERSION]);
}

function evidenceIdsFromBindings(bindings) {
  return [...new Set(Object.values(bindings).flatMap((binding) => binding?.evidenceIds ?? []))];
}

function fallbackPlan(targetContext, status = "FALLBACK", reason = "Predeclared recipe selected by leakage-safe backtesting") {
  const target = targetContext.targetSpec;
  const draft = targetContext.fallbackPlanDraft;
  return Object.freeze(assertContract("ForecastPlan", {
    id: planId(target, draft.recipeId, draft.inputBindings),
    ticker: target.ticker,
    period: target.period,
    metricId: target.metricId,
    asOf: targetContext.asOf,
    recipeId: draft.recipeId,
    formulaVersion: getForecastRecipe(draft.recipeId).formulaVersion,
    evidenceIds: Object.freeze([...draft.evidenceIds]),
    inputBindings: draft.inputBindings,
    assumptions: draft.assumptions,
    sensitivities: draft.sensitivities,
    missingInputs: Object.freeze([]),
    conflicts: Object.freeze([]),
    confidence: draft.confidence,
    decisionTrace: Object.freeze([Object.freeze({
      step: "BACKTESTED_FALLBACK_PLAN",
      reason,
      recipeIdentity: getForecastRecipe(draft.recipeId).financialIdentity,
    })]),
    status,
  }));
}

function normalizeProposal(raw, targetContext) {
  const target = targetContext.targetSpec;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  if (raw.ticker && raw.ticker !== target.ticker) return raw;
  if (raw.metricId && raw.metricId !== target.metricId) return raw;
  if (raw.period && raw.period !== target.period) return raw;
  const recipeId = raw.recipeId;
  const bindings = Array.isArray(raw.inputBindings)
    ? Object.fromEntries(raw.inputBindings.map((binding) => [binding?.name, {
      value: binding?.value,
      evidenceIds: binding?.evidenceIds ?? [],
    }]))
    : raw.inputBindings ?? {};
  const evidenceIds = [...new Set([...(raw.evidenceIds ?? []), ...evidenceIdsFromBindings(bindings)])];
  const assumptions = (raw.assumptions ?? []).map((item, index) => {
    const statement = typeof item === "string" ? item : item?.statement;
    return Object.freeze({
      id: item?.id ?? stableId([target.id, "llm-assumption", String(index), statement ?? "missing"]),
      statement: statement ?? "Planner did not state an assumption.",
      rationale: item?.rationale ?? "LLM planning rationale",
      confidence: item?.confidence ?? raw.confidence ?? 0.5,
    });
  });
  let formulaVersion = raw.formulaVersion;
  try {
    formulaVersion ??= getForecastRecipe(recipeId).formulaVersion;
  } catch {
    formulaVersion ??= "unknown";
  }
  return Object.freeze({
    id: planId(target, recipeId ?? "unknown", bindings),
    ticker: target.ticker,
    period: target.period,
    metricId: target.metricId,
    asOf: targetContext.asOf,
    recipeId,
    formulaVersion,
    evidenceIds: Object.freeze([...evidenceIds]),
    inputBindings: bindings,
    assumptions: Object.freeze(assumptions),
    sensitivities: raw.sensitivities ?? [],
    missingInputs: raw.missingInputs ?? [],
    conflicts: raw.conflicts ?? [],
    confidence: raw.confidence ?? 0.5,
    decisionTrace: raw.decisionTrace ?? [],
    status: "PROPOSED",
  });
}

function supportedNumbers(evidence) {
  return [evidence.value, evidence.rangeLow, evidence.rangeHigh]
    .filter((value) => Number.isFinite(value));
}

export function validatePlanForTarget(plan, targetContext) {
  const target = targetContext.targetSpec;
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    return [`Missing structured plan for ${target.metricId}`];
  }
  const knownEvidence = new Map(targetContext.evidence.map((item) => [item.id, item]));
  const errors = validateForecastPlanIntegrity(plan, {
    evidenceIds: new Set(knownEvidence.keys()),
    recipeIds: FORECAST_RECIPE_IDS,
  });
  if (plan?.ticker !== target.ticker || plan?.metricId !== target.metricId || plan?.period !== target.period) {
    errors.push(`Plan target identity does not match ${target.id}`);
  }
  if (!target.allowedRecipeIds.includes(plan?.recipeId)) {
    errors.push(`Recipe ${plan?.recipeId} is not allowed for ${target.id}`);
  }
  let recipe;
  try {
    recipe = getForecastRecipe(plan?.recipeId);
  } catch {
    return [...new Set(errors)];
  }
  for (const inputName of recipe.requiredInputs) {
    if (!(inputName in (plan.inputBindings ?? {}))) errors.push(`Missing required recipe input ${inputName}`);
  }
  const fallbackBindings = targetContext.fallbackPlanDraft.inputBindings;
  for (const [name, binding] of Object.entries(plan.inputBindings ?? {})) {
    if (!binding || !("value" in binding) || !Array.isArray(binding.evidenceIds)) {
      errors.push(`Input binding ${name} must contain value and evidenceIds`);
      continue;
    }
    const isConfiguration = ["outputDigits", "transformMode"].includes(name);
    if (!isConfiguration && binding.evidenceIds.length === 0) {
      errors.push(`Input binding ${name} is uncited`);
      continue;
    }
    const exactBacktestedBinding = fallbackBindings[name] &&
      sameValue(binding.value, fallbackBindings[name].value) &&
      binding.evidenceIds.every((id) => fallbackBindings[name].evidenceIds.includes(id));
    const directlySupported = binding.evidenceIds.some((id) => {
      const evidence = knownEvidence.get(id);
      return evidence && supportedNumbers(evidence).some((value) => sameValue(value, binding.value));
    });
    if (!isConfiguration && !exactBacktestedBinding && !directlySupported) {
      errors.push(`Input binding ${name} value is not supported by its cited evidence`);
    }
    for (const evidenceId of binding.evidenceIds) {
      const evidence = knownEvidence.get(evidenceId);
      if (evidence?.publishedAt && Date.parse(evidence.publishedAt) > Date.parse(targetContext.asOf)) {
        errors.push(`Input binding ${name} cites evidence after asOf: ${evidenceId}`);
      }
    }
  }
  return [...new Set(errors)];
}

function makeDecision({ plan, action, reason, iteration, toolCallsUsed, modelId, asOf }) {
  return Object.freeze(assertContract("AgentDecision", {
    id: stableId([plan.id, action, reason, String(iteration), modelId]),
    planId: plan.id,
    action,
    reason,
    iteration,
    toolCallsUsed,
    modelId,
    promptVersion: PLAN_FIRST_PROMPT_VERSION,
    createdAt: asOf,
  }));
}

function abstentionPlan(targetContext, reason) {
  const plan = fallbackPlan(targetContext, "ABSTAINED", reason);
  return Object.freeze({
    ...plan,
    missingInputs: Object.freeze(["valid_llm_plan"]),
    confidence: 0,
  });
}

async function within(milliseconds, operation) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`LLM planner timed out after ${milliseconds} ms`)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function aggregatePlanning(outputs, metadata = {}) {
  const plans = outputs.flatMap((output) => output.plans);
  const decisions = outputs.flatMap((output) => output.decisions);
  const dependencyEdges = plans.flatMap((plan) => [
    ...plan.evidenceIds.map((evidenceId) => Object.freeze({ from: evidenceId, to: plan.id, type: "EVIDENCE_INPUT" })),
    ...plan.assumptions.filter((item) => item?.id).map((item) => Object.freeze({ from: item.id, to: plan.id, type: "ASSUMPTION_INPUT" })),
  ]);
  const nodes = new Set(dependencyEdges.flatMap((edge) => [edge.from, edge.to]));
  const graphErrors = validateDependencyGraph(dependencyEdges, { nodeIds: nodes });
  if (graphErrors.length > 0) throw new Error(graphErrors.join("; "));
  return Object.freeze({
    plans: Object.freeze(plans),
    decisions: Object.freeze(decisions),
    toolCalls: Object.freeze(outputs.flatMap((output) => output.toolCalls)),
    dependencyEdges: Object.freeze(dependencyEdges),
    plannerRuns: Object.freeze(outputs.map((output) => output.plannerRun).filter(Boolean)),
    ...metadata,
  });
}

export function buildDeterministicPlanFirstForecasts({ targetBundle }) {
  const outputs = targetBundle.companySpecs.map((companySpec) => {
    const contexts = targetBundle.targets.filter((item) => item.targetSpec.ticker === companySpec.ticker);
    const plans = contexts.map((context) => fallbackPlan(context));
    return {
      plans,
      decisions: plans.map((plan) => makeDecision({
        plan,
        action: "DETERMINISTIC_FALLBACK",
        reason: "No LLM planner requested; accepted predeclared backtested plan before calculation",
        iteration: 0,
        toolCallsUsed: 0,
        modelId: "deterministic-fallback",
        asOf: targetBundle.asOf,
      })),
      toolCalls: [],
      plannerRun: null,
    };
  });
  return aggregatePlanning(outputs, { plannerMode: "deterministic", plannerModelId: "deterministic-fallback" });
}

export async function buildLlmPlanFirstForecasts({
  targetBundle,
  planner,
  plannerModelId,
  requireLlmPlans = false,
  allowDeterministicFallback = !requireLlmPlans,
  limits = PLAN_FIRST_LIMITS,
  decisionCache = null,
}) {
  if (typeof planner !== "function") throw new TypeError("LLM planning mode requires a planner function");
  if (!plannerModelId) throw new TypeError("LLM planning mode requires plannerModelId");
  const appliedLimits = Object.freeze({ ...PLAN_FIRST_LIMITS, ...limits });
  const outputs = await Promise.all(targetBundle.companySpecs.map(async (companySpec) => {
    const contexts = targetBundle.targets.filter((item) => item.targetSpec.ticker === companySpec.ticker);
    const allEvidence = [...new Map(contexts.flatMap((item) => item.evidence).map((item) => [item.id, item])).values()];
    const tools = createAgentTools({ evidence: allEvidence, asOf: targetBundle.asOf, maxToolCalls: appliedLimits.maxToolCalls });
    const cacheKey = stableId([
      companySpec.ticker,
      targetBundle.asOf,
      plannerModelId,
      PLAN_FIRST_PROMPT_VERSION,
      stableJson(companySpec),
      stableJson(allEvidence.map((item) => [item.id, item.publishedAt, item.value, item.rangeLow, item.rangeHigh])),
    ]);
    const cachedDecision = decisionCache?.get(cacheKey) ?? null;
    let plannerResult = cachedDecision ? { ...cachedDecision, cacheHit: true } : null;
    let iteration = 0;
    let failureReason = null;
    let validationByMetric = new Map();
    if (!plannerResult) {
      for (iteration = 1; iteration <= appliedLimits.maxIterations; iteration += 1) {
        try {
          plannerResult = await within(appliedLimits.maxWallTimeMs, () => planner({
            companySpec,
            targetContexts: contexts,
            evidence: allEvidence,
            asOf: targetBundle.asOf,
            iteration,
            validationFeedback: Object.fromEntries(validationByMetric),
            limits: appliedLimits,
            callTool: tools.invoke,
          }));
          const reportedTokens = plannerResult?.usage?.totalTokens;
          if (Number.isFinite(reportedTokens) && reportedTokens > appliedLimits.maxModelTokens) {
            failureReason = `LLM token budget exhausted: ${reportedTokens} > ${appliedLimits.maxModelTokens}`;
            validationByMetric = new Map([["company", [failureReason]]]);
            plannerResult = null;
            break;
          }
          const rawPlans = Array.isArray(plannerResult) ? plannerResult : plannerResult?.plans;
          if (!Array.isArray(rawPlans)) {
            failureReason = "LLM planner response must contain a plans array";
            validationByMetric = new Map([["company", [failureReason]]]);
            continue;
          }
          validationByMetric = new Map();
          for (const context of contexts) {
            const raw = rawPlans.find((item) => item?.metricId === context.targetSpec.metricId);
            const normalized = normalizeProposal(raw, context);
            const errors = validatePlanForTarget(normalized, context);
            if (errors.length > 0) validationByMetric.set(context.targetSpec.metricId, errors);
          }
          if (validationByMetric.size === 0) {
            decisionCache?.set(cacheKey, plannerResult);
            break;
          }
          failureReason = [...validationByMetric.entries()]
            .map(([metricId, errors]) => `${metricId}: ${errors.join("; ")}`).join(" | ");
        } catch (error) {
          failureReason = error.message;
          plannerResult = null;
          break;
        }
      }
    }
    const rawPlans = Array.isArray(plannerResult) ? plannerResult : plannerResult?.plans ?? [];
    const plans = [];
    const decisions = [];
    for (const context of contexts) {
      const raw = rawPlans.find((item) => item?.metricId === context.targetSpec.metricId);
      const proposal = normalizeProposal(raw, context);
      const errors = validatePlanForTarget(proposal, context);
      let plan;
      let action;
      let reason;
      if (errors.length === 0) {
        plan = Object.freeze({ ...proposal, status: "ACCEPTED" });
        action = "FINISH";
        reason = "LLM plan was produced before calculation and passed target, recipe, time and citation validation";
      } else if (allowDeterministicFallback) {
        reason = errors.join("; ") || failureReason || "LLM plan unavailable";
        plan = fallbackPlan(context, "FALLBACK", reason);
        action = "DETERMINISTIC_FALLBACK";
      } else {
        reason = errors.join("; ") || failureReason || "LLM plan unavailable";
        plan = abstentionPlan(context, reason);
        action = "ABSTAIN";
      }
      plans.push(plan);
      decisions.push(makeDecision({
        plan,
        action,
        reason,
        iteration: Math.min(iteration, appliedLimits.maxIterations),
        toolCallsUsed: tools.calls,
        modelId: plannerResult?.modelId ?? plannerModelId,
        asOf: targetBundle.asOf,
      }));
    }
    return {
      plans,
      decisions,
      toolCalls: tools.trace.map((call) => Object.freeze({ ...call, ticker: companySpec.ticker })),
      plannerRun: Object.freeze({
        ticker: companySpec.ticker,
        modelId: plannerResult?.modelId ?? plannerModelId,
        promptVersion: PLAN_FIRST_PROMPT_VERSION,
        responseHash: plannerResult?.responseHash ?? null,
        cacheHit: plannerResult?.cacheHit ?? false,
        latencyMs: plannerResult?.latencyMs ?? null,
        usage: plannerResult?.usage ?? null,
        iterations: Math.min(iteration, appliedLimits.maxIterations),
      }),
    };
  }));
  const planning = aggregatePlanning(outputs, { plannerMode: "llm", plannerModelId });
  if (requireLlmPlans) {
    const failures = planning.decisions.filter((decision) => decision.action !== "FINISH");
    const invalidPlans = planning.plans.filter((plan) => plan.status !== "ACCEPTED");
    if (failures.length > 0 || invalidPlans.length > 0 || planning.plans.length !== targetBundle.targets.length) {
      throw new Error(`Required LLM planning gate failed: ${failures.length} non-FINISH decisions, ${invalidPlans.length} non-ACCEPTED plans`);
    }
  }
  return planning;
}
