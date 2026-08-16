import { listForecastRecipes } from "../../forecasting/recipe-engine.mjs";

export const COMPANY_PLAN_SYSTEM_PROMPT = `You are a financial forecast planning agent. Produce plans, not final forecast numbers.

For each assigned target:
1. Select one allowed deterministic recipe.
2. Bind every recipe input to cited evidence IDs. Configuration-only inputs such as outputDigits and transformMode may have no citation.
3. Keep the assigned ticker, metric and period unchanged.
4. State assumptions, sensitivities, missing inputs, conflicts and confidence.
5. Prefer the leakage-safe backtest recommendation unless newer cited evidence justifies another recipe.
6. Abstain by listing missingInputs when the evidence cannot support a valid recipe. Never invent evidence or values.

Return one JSON object with a plans array. Each plan must contain metricId, recipeId, inputBindings, assumptions, sensitivities, missingInputs, conflicts, confidence and decisionTrace. Do not include prose outside JSON.`;

function publicEvidence(item) {
  return {
    id: item.id,
    metricId: item.metricId,
    period: item.period,
    value: item.value,
    rangeLow: item.rangeLow,
    rangeHigh: item.rangeHigh,
    unit: item.unit,
    accountingBasis: item.accountingBasis,
    evidenceType: item.evidenceType,
    qualifier: item.qualifier,
    publishedAt: item.publishedAt,
    sourceLocator: item.sourceLocator,
  };
}

export function buildCompanyPlanPrompt({
  companySpec,
  targetContexts,
  evidence,
  asOf,
  validationFeedback,
}) {
  return JSON.stringify({
    task: "Create one cited ForecastPlan for every target before any forecast calculation",
    asOf,
    company: companySpec,
    recipes: listForecastRecipes(),
    targets: targetContexts.map((context) => ({
      targetSpec: context.targetSpec,
      backtestRecommendation: context.backtestRecommendation,
      candidateBindings: context.fallbackPlanDraft.inputBindings,
      candidateAssumption: context.fallbackPlanDraft.assumptions,
      candidateSensitivity: context.fallbackPlanDraft.sensitivities,
    })),
    evidence: evidence.map(publicEvidence),
    validationFeedback,
  }, null, 2);
}

export function buildCompanyPlanOutputSchema(targetContexts) {
  const recipes = new Map(listForecastRecipes().map((recipe) => [recipe.id, recipe]));
  const metricIds = targetContexts.map((context) => context.targetSpec.metricId);
  const recipeIds = [...new Set(targetContexts.flatMap((context) => context.targetSpec.allowedRecipeIds))];
  const inputNames = [...new Set(targetContexts.flatMap((context) => [
    ...Object.keys(context.fallbackPlanDraft.inputBindings),
    ...context.targetSpec.allowedRecipeIds.flatMap((recipeId) => [
      ...(recipes.get(recipeId)?.requiredInputs ?? []),
      ...(recipes.get(recipeId)?.optionalInputs ?? []),
    ]),
  ]))];
  return {
    type: "object",
    properties: {
      plans: {
        type: "array",
        items: {
          type: "object",
          properties: {
            metricId: { type: "string", enum: metricIds },
            recipeId: { type: "string", enum: recipeIds },
            inputBindings: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string", enum: inputNames },
                  value: {
                    anyOf: [
                      { type: "number" },
                      { type: "string" },
                      { type: "array", items: { type: "number" } },
                    ],
                  },
                  evidenceIds: { type: "array", items: { type: "string" } },
                },
                required: ["name", "value", "evidenceIds"],
                additionalProperties: false,
              },
            },
            assumptions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  statement: { type: "string" },
                  rationale: { type: "string" },
                  confidence: { type: "number", minimum: 0, maximum: 1 },
                },
                required: ["statement", "rationale", "confidence"],
                additionalProperties: false,
              },
            },
            sensitivities: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  direction: { type: "string" },
                },
                required: ["name", "direction"],
                additionalProperties: false,
              },
            },
            missingInputs: { type: "array", items: { type: "string" } },
            conflicts: { type: "array", items: { type: "string" } },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            decisionTrace: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  step: { type: "string" },
                  reason: { type: "string" },
                },
                required: ["step", "reason"],
                additionalProperties: false,
              },
            },
          },
          required: [
            "metricId",
            "recipeId",
            "inputBindings",
            "assumptions",
            "sensitivities",
            "missingInputs",
            "conflicts",
            "confidence",
            "decisionTrace",
          ],
          additionalProperties: false,
        },
      },
    },
    required: ["plans"],
    additionalProperties: false,
  };
}

export const COMPANY_PLAN_TOOL_DEFINITIONS = Object.freeze([
  {
    type: "function",
    function: {
      name: "searchEvidence",
      description: "Search the time-safe evidence bundle for a narrow term.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "listForecastRecipes",
      description: "List deterministic recipe metadata and required inputs.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "evaluateRecipe",
      description: "Evaluate a candidate recipe deterministically for validation only.",
      parameters: {
        type: "object",
        properties: {
          recipeId: { type: "string" },
          inputs: { type: "object" },
        },
        required: ["recipeId", "inputs"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "validateForecastPlan",
      description: "Validate a draft plan against the generic plan schema, known recipe IDs and evidence IDs.",
      parameters: {
        type: "object",
        properties: { plan: { type: "object" } },
        required: ["plan"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "getForecastDependencies",
      description: "Inspect declared forecast dependencies.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
]);
