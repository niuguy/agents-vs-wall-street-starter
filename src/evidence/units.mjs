const CONVERSIONS = new Map([
  ["USDbn>USDm", 1_000],
  ["USDm>USDm", 1],
  ["GBPbn>GBPm", 1_000],
  ["GBPm>GBPm", 1],
  ["USD / share>USD / share", 1],
  ["GBp>GBp", 1],
  ["GBP / share>GBp", 100],
  ["%>%", 1],
  ["decimal ratio>%", 100],
  ["bps>bps", 1],
  ["bps>%", 0.01],
]);

export function parseFinancialNumber(rawValue) {
  if (typeof rawValue === "number") {
    if (!Number.isFinite(rawValue)) throw new TypeError("Financial value must be finite");
    return rawValue;
  }
  if (typeof rawValue !== "string" || rawValue.trim() === "") {
    throw new TypeError("Financial value must be a number or non-empty string");
  }
  const trimmed = rawValue.trim();
  const parenthesized = /^\(.*\)$/.test(trimmed);
  const cleaned = trimmed
    .replace(/[,$£%p]/gi, "")
    .replace(/[()]/g, "")
    .replace(/\s+/g, "");
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) throw new TypeError(`Cannot parse financial value: ${rawValue}`);
  return parenthesized ? -parsed : parsed;
}

export function normalizeFinancialValue({ rawValue, sourceUnit, targetUnit }) {
  const factor = CONVERSIONS.get(`${sourceUnit}>${targetUnit}`);
  if (factor === undefined) {
    throw new TypeError(`Unsupported unit conversion: ${sourceUnit} to ${targetUnit}`);
  }
  const normalized = parseFinancialNumber(rawValue) * factor;
  if (!Number.isFinite(normalized)) throw new TypeError("Normalized financial value must be finite");
  return Number(normalized.toFixed(8));
}

export function currencyScaleUnit(currency, scale) {
  const normalizedCurrency = currency === "$" ? "USD" : currency === "£" ? "GBP" : currency;
  const normalizedScale = scale.toLowerCase();
  if (normalizedScale.startsWith("b")) return `${normalizedCurrency}bn`;
  if (normalizedScale.startsWith("m")) return `${normalizedCurrency}m`;
  throw new TypeError(`Unknown financial scale: ${scale}`);
}
