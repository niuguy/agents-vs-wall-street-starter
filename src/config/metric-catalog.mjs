const METRICS = [
  ["HD", "Net sales", "HD.net_sales", "USDm", "REPORTED"],
  ["HD", "Adjusted diluted EPS", "HD.adjusted_diluted_eps", "USD / share", "ADJUSTED"],
  ["HD", "Comparable sales, total company", "HD.comparable_sales", "%", "REPORTED"],
  ["ADI", "Revenue", "ADI.revenue", "USDm", "REPORTED"],
  ["ADI", "Adjusted diluted EPS", "ADI.adjusted_diluted_eps", "USD / share", "ADJUSTED"],
  ["ADI", "Adjusted gross margin", "ADI.adjusted_gross_margin", "%", "ADJUSTED"],
  ["LSE:HAS", "Net fees", "HAS.net_fees", "GBPm", "REPORTED"],
  ["LSE:HAS", "Pre-exceptional basic EPS", "HAS.pre_exceptional_basic_eps", "GBp", "PRE_EXCEPTIONAL"],
  ["LSE:HAS", "Pre-exceptional operating profit", "HAS.pre_exceptional_operating_profit", "GBPm", "PRE_EXCEPTIONAL"],
  ["DE", "Worldwide net sales and revenues", "DE.net_sales_and_revenues", "USDm", "GAAP"],
  ["DE", "Diluted EPS (GAAP)", "DE.diluted_eps", "USD / share", "GAAP"],
  ["DE", "Production & Precision Ag operating profit", "DE.ppa_operating_profit", "USDm", "GAAP"],
];

export const METRIC_CATALOG = Object.freeze(
  METRICS.map(([ticker, label, id, unit, accountingBasis]) =>
    Object.freeze({ ticker, label, id, unit, accountingBasis }),
  ),
);

export const DRIVER_METRIC_IDS = Object.freeze(new Set([
  "DE.tariff_refund",
  "DE.ppa_tariff_refund_share",
  "DE.pretax_income",
  "DE.income_tax_provision",
  "DE.diluted_shares",
]));

export function isKnownEvidenceMetric(metricId) {
  return BY_ID.has(metricId) || DRIVER_METRIC_IDS.has(metricId);
}

const BY_KEY = new Map(METRIC_CATALOG.map((metric) => [`${metric.ticker}|${metric.label}`, metric]));
const BY_ID = new Map(METRIC_CATALOG.map((metric) => [metric.id, metric]));

export function getMetricDefinition(ticker, label) {
  const metric = BY_KEY.get(`${ticker}|${label}`);
  if (!metric) throw new Error(`Unknown challenge metric: ${ticker}/${label}`);
  return metric;
}

export function getMetricDefinitionById(metricId) {
  const metric = BY_ID.get(metricId);
  if (!metric) throw new Error(`Unknown challenge metric id: ${metricId}`);
  return metric;
}

export function metricsForTicker(ticker) {
  return METRIC_CATALOG.filter((metric) => metric.ticker === ticker);
}
