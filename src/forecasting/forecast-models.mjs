import { buildDeterministicPlanFirstForecasts } from "../agents/plan-first-agent.mjs";
import { calculateForecastsFromPlans } from "./plan-calculator.mjs";
import { buildChallengeTargetBundle } from "./forecast-targets.mjs";

// Compatibility entry point for deterministic scripts and tests. Even this path now
// creates its typed fallback plans before the recipe engine calculates a forecast.
export function buildChallengeForecasts(args) {
  const targetBundle = buildChallengeTargetBundle(args);
  const planning = buildDeterministicPlanFirstForecasts({ targetBundle });
  return calculateForecastsFromPlans({ targetBundle, planning, asOf: args.asOf });
}
