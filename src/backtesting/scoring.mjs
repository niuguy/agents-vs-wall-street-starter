export function denominatorFloor(actual, unit) {
  if (!Number.isFinite(actual)) throw new TypeError("Actual must be finite");
  if (unit === "%") return 0.5;
  if (actual !== 0) return Math.abs(actual) * 0.005;
  return unit.includes("share") || unit === "GBp" ? 0.01 : 1;
}

export function competitionRelativeScore({ forecast, actual, benchmark, unit }) {
  for (const [name, value] of Object.entries({ forecast, actual, benchmark })) {
    if (!Number.isFinite(value)) throw new TypeError(`${name} must be finite`);
  }
  const numerator = Math.abs(forecast - actual);
  const denominator = Math.max(Math.abs(benchmark - actual), denominatorFloor(actual, unit));
  return Math.min(5, numerator / denominator);
}

export function evaluateForecast({ forecast, actual, benchmark, unit, previousActual, interval }) {
  const absoluteError = Math.abs(forecast - actual);
  const percentageError = actual === 0 ? null : absoluteError / Math.abs(actual);
  let directionalAccuracy = null;
  if (Number.isFinite(previousActual)) {
    directionalAccuracy = Math.sign(forecast - previousActual) === Math.sign(actual - previousActual);
  }
  const intervalCoverage = interval
    ? actual >= interval.low && actual <= interval.high
    : null;
  return Object.freeze({
    absoluteError,
    percentageError,
    proxyRelativeScore: competitionRelativeScore({ forecast, actual, benchmark, unit }),
    directionalAccuracy,
    intervalCoverage,
  });
}
