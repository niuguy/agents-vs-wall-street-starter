const FORMULA_VERSION = "forecast-recipes-v1";

function finite(value, name) {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be a finite number`);
  return value;
}

function finiteList(value, name) {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => !Number.isFinite(item))) {
    throw new TypeError(`${name} must be a non-empty array of finite numbers`);
  }
  return value;
}

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0
    ? (ordered[middle - 1] + ordered[middle]) / 2
    : ordered[middle];
}

const RECIPES = [
  {
    id: "previous-actual",
    requiredInputs: ["previousActual"],
    outputSemantics: "Same unit as previousActual",
    financialIdentity: "forecast = previousActual",
    sensitivityDirections: { previousActual: 1 },
    calculate: ({ previousActual }) => ({
      value: finite(previousActual, "previousActual"),
      trace: `previousActual ${previousActual}`,
    }),
  },
  {
    id: "seasonal-trend",
    requiredInputs: ["baseValue", "growthRatePercent"],
    outputSemantics: "Same unit as baseValue",
    financialIdentity: "forecast = baseValue * (1 + growthRatePercent / 100)",
    sensitivityDirections: { baseValue: 1, growthRatePercent: 1 },
    calculate: ({ baseValue, growthRatePercent }) => ({
      value: finite(baseValue, "baseValue") * (1 + finite(growthRatePercent, "growthRatePercent") / 100),
      trace: `${baseValue} × (1 + ${growthRatePercent}% / 100)`,
    }),
  },
  {
    id: "guidance-midpoint",
    requiredInputs: ["rangeLow", "rangeHigh"],
    outputSemantics: "Same unit as the guidance range",
    financialIdentity: "forecast = (rangeLow + rangeHigh) / 2",
    sensitivityDirections: { rangeLow: 1, rangeHigh: 1 },
    calculate: ({ rangeLow, rangeHigh }) => ({
      value: (finite(rangeLow, "rangeLow") + finite(rangeHigh, "rangeHigh")) / 2,
      trace: `(${rangeLow} + ${rangeHigh}) / 2`,
    }),
  },
  {
    id: "guidance-point",
    requiredInputs: ["guidancePoint"],
    outputSemantics: "Same unit as guidancePoint",
    financialIdentity: "forecast = guidancePoint",
    sensitivityDirections: { guidancePoint: 1 },
    calculate: ({ guidancePoint }) => ({
      value: finite(guidancePoint, "guidancePoint"),
      trace: `guidancePoint ${guidancePoint}`,
    }),
  },
  {
    id: "sequential-change",
    requiredInputs: ["currentActual", "changeBps"],
    outputSemantics: "Percentage points",
    financialIdentity: "forecast = currentActual + changeBps / 100",
    sensitivityDirections: { currentActual: 1, changeBps: 1 },
    calculate: ({ currentActual, changeBps }) => ({
      value: finite(currentActual, "currentActual") + finite(changeBps, "changeBps") / 100,
      trace: `${currentActual} + (${changeBps} bps / 100)`,
    }),
  },
  {
    id: "in-period-cadence",
    requiredInputs: ["driverValue", "historicalTransforms", "transformMode"],
    outputSemantics: "Same unit as driverValue",
    financialIdentity: "forecast = driverValue adjusted by median historical cadence",
    sensitivityDirections: { driverValue: 1, historicalTransforms: 1 },
    calculate: ({ driverValue, historicalTransforms, transformMode }) => {
      finite(driverValue, "driverValue");
      const central = median(finiteList(historicalTransforms, "historicalTransforms"));
      if (!["ADDITIVE", "MULTIPLICATIVE"].includes(transformMode)) {
        throw new TypeError("transformMode must be ADDITIVE or MULTIPLICATIVE");
      }
      return {
        value: transformMode === "ADDITIVE" ? driverValue + central : driverValue * central,
        trace: transformMode === "ADDITIVE"
          ? `${driverValue} + median(${historicalTransforms.join(", ")})`
          : `${driverValue} × median(${historicalTransforms.join(", ")})`,
      };
    },
  },
  {
    id: "revenue-margin-bridge",
    requiredInputs: ["revenue", "marginPercent"],
    outputSemantics: "Profit in the revenue unit",
    financialIdentity: "profit = revenue * marginPercent / 100",
    sensitivityDirections: { revenue: 1, marginPercent: 1 },
    calculate: ({ revenue, marginPercent }) => ({
      value: finite(revenue, "revenue") * finite(marginPercent, "marginPercent") / 100,
      trace: `${revenue} × ${marginPercent}% / 100`,
    }),
  },
  {
    id: "eps-bridge",
    requiredInputs: ["preTaxProfit", "taxRatePercent", "dilutedShares"],
    outputSemantics: "Profit unit per diluted share unit",
    financialIdentity: "EPS = preTaxProfit * (1 - taxRatePercent / 100) / dilutedShares",
    sensitivityDirections: { preTaxProfit: 1, taxRatePercent: -1, dilutedShares: -1 },
    calculate: ({ preTaxProfit, taxRatePercent, dilutedShares }) => {
      finite(preTaxProfit, "preTaxProfit");
      finite(taxRatePercent, "taxRatePercent");
      finite(dilutedShares, "dilutedShares");
      if (dilutedShares === 0) throw new RangeError("dilutedShares must not be zero");
      return {
        value: preTaxProfit * (1 - taxRatePercent / 100) / dilutedShares,
        trace: `${preTaxProfit} × (1 - ${taxRatePercent}% / 100) / ${dilutedShares}`,
      };
    },
  },
  {
    id: "h1-plus-h2",
    requiredInputs: ["h1Actual", "h2Estimate"],
    outputSemantics: "Same unit as both half-year inputs",
    financialIdentity: "fullYear = h1Actual + h2Estimate",
    sensitivityDirections: { h1Actual: 1, h2Estimate: 1 },
    calculate: ({ h1Actual, h2Estimate }) => ({
      value: finite(h1Actual, "h1Actual") + finite(h2Estimate, "h2Estimate"),
      trace: `${h1Actual} + ${h2Estimate}`,
    }),
  },
  {
    id: "segment-enterprise",
    requiredInputs: ["segmentValues", "reconcilingItems"],
    outputSemantics: "Enterprise total in the segment input unit",
    financialIdentity: "enterprise = sum(segments) + sum(reconcilingItems)",
    sensitivityDirections: { segmentValues: 1, reconcilingItems: 1 },
    calculate: ({ segmentValues, reconcilingItems }) => {
      const segments = finiteList(segmentValues, "segmentValues");
      const reconciliation = finiteList(reconcilingItems, "reconcilingItems");
      return {
        value: [...segments, ...reconciliation].reduce((sum, value) => sum + value, 0),
        trace: `sum(${segments.join(", ")}) + sum(${reconciliation.join(", ")})`,
      };
    },
  },
].map((recipe) => Object.freeze({
  ...recipe,
  formulaVersion: FORMULA_VERSION,
  optionalInputs: Object.freeze(["outputDigits"]),
  requiredInputs: Object.freeze(recipe.requiredInputs),
  sensitivityDirections: Object.freeze(recipe.sensitivityDirections),
}));

const BY_ID = new Map(RECIPES.map((recipe) => [recipe.id, recipe]));

export const FORECAST_RECIPE_IDS = Object.freeze(RECIPES.map((recipe) => recipe.id));

export function listForecastRecipes() {
  return Object.freeze(RECIPES.map(({ calculate: _calculate, ...metadata }) => Object.freeze(metadata)));
}

export function getForecastRecipe(recipeId) {
  const recipe = BY_ID.get(recipeId);
  if (!recipe) throw new Error(`Unknown forecast recipe: ${recipeId}`);
  return recipe;
}

export function evaluateRecipe(recipeId, inputs) {
  const recipe = getForecastRecipe(recipeId);
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) {
    throw new TypeError("Recipe inputs must be an object");
  }
  const missingInputs = recipe.requiredInputs.filter((name) => !(name in inputs));
  if (missingInputs.length > 0) {
    throw new TypeError(`${recipeId} missing required inputs: ${missingInputs.join(", ")}`);
  }
  const result = recipe.calculate(inputs);
  if (!Number.isFinite(result.value)) throw new TypeError(`${recipeId} produced a non-finite value`);
  const outputDigits = inputs.outputDigits ?? 8;
  if (!Number.isInteger(outputDigits) || outputDigits < 0 || outputDigits > 8) {
    throw new TypeError("outputDigits must be an integer from 0 through 8");
  }
  return Object.freeze({
    recipeId,
    formulaVersion: recipe.formulaVersion,
    pointEstimate: Number(result.value.toFixed(outputDigits)),
    calculationTrace: Object.freeze([result.trace]),
  });
}
