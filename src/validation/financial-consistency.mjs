function finite(...values) {
  return values.every((value) => typeof value === "number" && Number.isFinite(value));
}

export function checkRevenueMarginProfit({ revenue, marginPercent, profit, tolerance = 0.01 }) {
  if (!finite(revenue, marginPercent, profit) || revenue === 0) {
    return Object.freeze({ pass: false, expected: null, relativeError: null, message: "Inputs must be finite and revenue must be non-zero" });
  }
  const expected = revenue * marginPercent / 100;
  const relativeError = Math.abs(profit - expected) / Math.max(Math.abs(expected), 1e-9);
  return Object.freeze({
    pass: relativeError <= tolerance,
    expected,
    relativeError,
    message: `Expected profit ${expected} from revenue ${revenue} at ${marginPercent}% margin`,
  });
}

export function checkProfitTaxSharesEps({ preTaxProfit, taxRatePercent, dilutedShares, eps, epsUnit, tolerance = 0.01 }) {
  if (!finite(preTaxProfit, taxRatePercent, dilutedShares, eps) || dilutedShares === 0) {
    return Object.freeze({ pass: false, expected: null, relativeError: null, message: "Inputs must be finite and diluted shares must be non-zero" });
  }
  const unitMultiplier = epsUnit === "GBp" ? 100 : 1;
  const expected = preTaxProfit * (1 - taxRatePercent / 100) / dilutedShares * unitMultiplier;
  const relativeError = Math.abs(eps - expected) / Math.max(Math.abs(expected), 1e-9);
  return Object.freeze({
    pass: relativeError <= tolerance,
    expected,
    relativeError,
    message: `Expected EPS ${expected} ${epsUnit} from profit, tax, and diluted shares`,
  });
}

export function checkYtdReconciliation({ fullYear, yearToDate, remaining, tolerance = 1e-9 }) {
  if (!finite(fullYear, yearToDate, remaining)) {
    return Object.freeze({ pass: false, expected: null, difference: null, message: "Inputs must be finite" });
  }
  const expected = yearToDate + remaining;
  const difference = fullYear - expected;
  return Object.freeze({
    pass: Math.abs(difference) <= tolerance,
    expected,
    difference,
    message: `Full year ${fullYear} must equal YTD ${yearToDate} plus remaining ${remaining}`,
  });
}

export function checkSegmentsToEnterprise({ enterprise, segments, reconcilingItems = 0, tolerance = 1e-9 }) {
  if (!finite(enterprise, reconcilingItems, ...segments)) {
    return Object.freeze({ pass: false, expected: null, difference: null, message: "Inputs must be finite" });
  }
  const expected = segments.reduce((sum, value) => sum + value, 0) + reconcilingItems;
  const difference = enterprise - expected;
  return Object.freeze({
    pass: Math.abs(difference) <= tolerance,
    expected,
    difference,
    message: `Enterprise ${enterprise} must equal segments plus reconciling items (${expected})`,
  });
}
