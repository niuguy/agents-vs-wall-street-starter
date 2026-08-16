import crypto from "node:crypto";

function hash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function createRecordedFixturePlanner({ modelId = "recorded-fixture-llm" } = {}) {
  return async function recordedPlanner({ targetContexts }) {
    const plans = targetContexts.map((context) => ({
      ticker: context.targetSpec.ticker,
      period: context.targetSpec.period,
      metricId: context.targetSpec.metricId,
      recipeId: context.backtestRecommendation.selectedRecipeId,
      inputBindings: context.fallbackPlanDraft.inputBindings,
      assumptions: context.fallbackPlanDraft.assumptions,
      sensitivities: context.fallbackPlanDraft.sensitivities,
      missingInputs: [],
      conflicts: [],
      confidence: context.fallbackPlanDraft.confidence,
      decisionTrace: [{
        step: "RECORDED_LLM_PLAN",
        reason: "Fixture response selected the cited leakage-safe backtest recommendation before calculation",
      }],
    }));
    return Object.freeze({
      plans: Object.freeze(plans),
      modelId,
      responseHash: hash(plans),
      cacheHit: true,
      latencyMs: 0,
      usage: Object.freeze({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
    });
  };
}
