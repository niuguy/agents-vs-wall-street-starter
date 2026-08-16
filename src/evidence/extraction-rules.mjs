import crypto from "node:crypto";

import { assertContract } from "../domain/contracts.mjs";
import { normalizeFinancialValue } from "./units.mjs";

const QUARTERS = Object.freeze({ first: "Q1", second: "Q2", third: "Q3", fourth: "Q4" });

export function normalizeReportingPeriod(period) {
  if (typeof period !== "string") throw new TypeError("A reporting period is required");
  const compact = period.toUpperCase().replace(/\s+/g, "");
  let match = compact.match(/^Q([1-4])(20\d{2})$/);
  if (match) return `FY${match[2]}Q${match[1]}`;
  match = compact.match(/^H([12])(20\d{2})$/);
  if (match) return `FY${match[2]}H${match[1]}`;
  match = compact.match(/^H([12])FY(20\d{2})$/);
  if (match) return `FY${match[2]}H${match[1]}`;
  match = compact.match(/^FY(20\d{2})H([12])$/);
  if (match) return `FY${match[1]}H${match[2]}`;
  match = compact.match(/^FY(20\d{2})$/);
  if (match) return `FY${match[1]}`;
  match = compact.match(/^FY(20\d{2})Q([1-4])$/);
  if (match) return `FY${match[1]}Q${match[2]}`;
  throw new TypeError(`Unsupported reporting period: ${period}`);
}

function quarterPeriod(quarter, year) {
  const normalizedQuarter = QUARTERS[quarter.toLowerCase()] ?? quarter.toUpperCase();
  if (!/^Q[1-4]$/.test(normalizedQuarter)) throw new TypeError(`Unknown quarter: ${quarter}`);
  return `FY${year}${normalizedQuarter}`;
}

function rowValue(row) {
  const match = row.match(/\(?-?\d[\d,]*(?:\.\d+)?\)?/);
  if (!match) throw new TypeError(`No numeric value in table row: ${row}`);
  return match[0];
}

function scaledAmount(rawValue, currency, scale, targetUnit) {
  const sourceUnit = `${currency === "$" ? "USD" : "GBP"}${scale.toLowerCase().startsWith("b") ? "bn" : "m"}`;
  return normalizeFinancialValue({ rawValue, sourceUnit, targetUnit });
}

function excerpt(value) {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 600 ? compact : `${compact.slice(0, 597)}...`;
}

function precise(value) {
  return Number(value.toFixed(8));
}

function lineAtOffset(body, bodyStartLine, offset) {
  return bodyStartLine + body.slice(0, offset).split("\n").length - 1;
}

function evidenceId(candidate) {
  return crypto
    .createHash("sha256")
    .update(
      [
        candidate.documentId,
        candidate.metricId,
        candidate.period,
        candidate.evidenceType,
        candidate.value,
        candidate.sourceLocator,
      ].join("|"),
    )
    .digest("hex")
    .slice(0, 24);
}

function actual({ rawValue, value, period, unit, accountingBasis, ...extra }) {
  return {
    rawValue: String(rawValue),
    value,
    period,
    unit,
    accountingBasis,
    evidenceType: "REPORTED_ACTUAL",
    qualifier: "POINT",
    ...extra,
  };
}

function guidance({ rawValue, value, period, unit, accountingBasis, ...extra }) {
  return {
    rawValue: String(rawValue),
    value,
    period,
    unit,
    accountingBasis,
    evidenceType: "MANAGEMENT_GUIDANCE",
    qualifier: "MIDPOINT",
    ...extra,
  };
}

function historicalComparison({ rawValue, value, period, unit, accountingBasis, ...extra }) {
  return {
    rawValue: String(rawValue),
    value,
    period,
    unit,
    accountingBasis,
    evidenceType: "HISTORICAL_COMPARISON",
    qualifier: "POINT",
    ...extra,
  };
}

function managementCommentary({ rawValue, value, period, unit, accountingBasis, ...extra }) {
  return {
    rawValue: String(rawValue),
    value,
    period,
    unit,
    accountingBasis,
    evidenceType: "MANAGEMENT_COMMENTARY",
    qualifier: "DRIVER",
    ...extra,
  };
}

function filingRelease(document) {
  return document.documentType === "FILING" && /q[1-4]-8k|h[12]-8k/.test(document.relativePath);
}

const RULES = [
  {
    id: "hd-reported-sales",
    ticker: "HD",
    metricId: "HD.net_sales",
    applies: filingRelease,
    pattern: /reported sales of \$(?<value>[\d,.]+)\s*(?<scale>billion|million) for the (?<quarter>first|second|third|fourth) quarter of fiscal (?<year>20\d{2})/gi,
    build: ({ groups }) =>
      actual({
        rawValue: groups.value,
        value: scaledAmount(groups.value, "$", groups.scale, "USDm"),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USDm",
        accountingBasis: "REPORTED",
      }),
  },
  {
    id: "hd-adjusted-eps",
    ticker: "HD",
    metricId: "HD.adjusted_diluted_eps",
    applies: filingRelease,
    pattern: /Adjusted diluted earnings per share for the (?<quarter>first|second|third|fourth) quarter of fiscal (?<year>20\d{2}) were \$(?<value>\d+(?:\.\d+)?)/gi,
    build: ({ groups }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({
          rawValue: groups.value,
          sourceUnit: "USD / share",
          targetUnit: "USD / share",
        }),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USD / share",
        accountingBasis: "ADJUSTED",
      }),
  },
  {
    id: "hd-adjusted-eps-prior-comparison",
    ticker: "HD",
    metricId: "HD.adjusted_diluted_eps",
    applies: filingRelease,
    pattern: /Adjusted diluted earnings per share for the (?<quarter>first|second|third|fourth) quarter of fiscal (?<year>20\d{2}) were \$\d+(?:\.\d+)?, compared with adjusted diluted earnings per share of \$(?<value>\d+(?:\.\d+)?) in the same period of fiscal (?<priorYear>20\d{2})/gi,
    build: ({ groups }) =>
      historicalComparison({
        rawValue: groups.value,
        value: normalizeFinancialValue({
          rawValue: groups.value,
          sourceUnit: "USD / share",
          targetUnit: "USD / share",
        }),
        period: quarterPeriod(groups.quarter, groups.priorYear),
        unit: "USD / share",
        accountingBasis: "ADJUSTED",
      }),
  },
  {
    id: "hd-comparable-sales",
    ticker: "HD",
    metricId: "HD.comparable_sales",
    applies: filingRelease,
    pattern: /Comparable sales for the (?<quarter>first|second|third|fourth) quarter of fiscal (?<year>20\d{2}) (?<direction>increased|decreased) (?<value>\d+(?:\.\d+)?)(?:%| percent)/gi,
    build: ({ groups }) => {
      const magnitude = normalizeFinancialValue({
        rawValue: groups.value,
        sourceUnit: "%",
        targetUnit: "%",
      });
      return actual({
        rawValue: groups.value,
        value: groups.direction.toLowerCase() === "decreased" ? -magnitude : magnitude,
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "%",
        accountingBasis: "REPORTED",
      });
    },
  },
  {
    id: "adi-reported-revenue",
    ticker: "ADI",
    metricId: "ADI.revenue",
    applies: filingRelease,
    citationToken: "| Revenue",
    pattern: /Performance for the (?<quarter>First|Second|Third|Fourth) Quarter of Fiscal (?<year>20\d{2})[\s\S]{0,2200}?\|\s*Revenue\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({
          rawValue: rowValue(groups.row),
          sourceUnit: "USDm",
          targetUnit: "USDm",
        }),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USDm",
        accountingBasis: "REPORTED",
      }),
  },
  {
    id: "adi-reported-adjusted-eps",
    ticker: "ADI",
    metricId: "ADI.adjusted_diluted_eps",
    applies: filingRelease,
    citationToken: "| Adjusted diluted earnings per share",
    pattern: /Performance for the (?<quarter>First|Second|Third|Fourth) Quarter of Fiscal (?<year>20\d{2})[\s\S]{0,2600}?\|\s*Adjusted diluted earnings per share\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({
          rawValue: rowValue(groups.row),
          sourceUnit: "USD / share",
          targetUnit: "USD / share",
        }),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USD / share",
        accountingBasis: "ADJUSTED",
      }),
  },
  {
    id: "adi-reported-adjusted-gross-margin",
    ticker: "ADI",
    metricId: "ADI.adjusted_gross_margin",
    applies: filingRelease,
    citationToken: "| Adjusted gross margin percentage",
    pattern: /Performance for the (?<quarter>First|Second|Third|Fourth) Quarter of Fiscal (?<year>20\d{2})[\s\S]{0,2500}?\|\s*Adjusted gross margin percentage\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({
          rawValue: rowValue(groups.row),
          sourceUnit: "%",
          targetUnit: "%",
        }),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "%",
        accountingBasis: "ADJUSTED",
      }),
  },
  {
    id: "adi-revenue-guidance",
    ticker: "ADI",
    metricId: "ADI.revenue",
    applies: filingRelease,
    pattern: /For the (?<quarter>first|second|third|fourth) quarter of fiscal (?:(?:year)\s*)?(?<year>20\d{2}), we are forecasting revenue of \$(?<midpoint>\d+(?:\.\d+)?)\s*(?<midScale>billion|million),\s*\+\/-\s*\$(?<tolerance>\d+(?:\.\d+)?)\s*(?<toleranceScale>billion|million)/gi,
    build: ({ groups }) => {
      const midpoint = scaledAmount(groups.midpoint, "$", groups.midScale, "USDm");
      const tolerance = scaledAmount(groups.tolerance, "$", groups.toleranceScale, "USDm");
      return guidance({
        rawValue: groups.midpoint,
        value: midpoint,
        rangeLow: precise(midpoint - tolerance),
        rangeHigh: precise(midpoint + tolerance),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USDm",
        accountingBasis: "REPORTED",
      });
    },
  },
  {
    id: "adi-adjusted-eps-guidance",
    ticker: "ADI",
    metricId: "ADI.adjusted_diluted_eps",
    applies: filingRelease,
    pattern: /For the (?<quarter>first|second|third|fourth) quarter of fiscal (?:(?:year)\s*)?(?<year>20\d{2})[\s\S]{0,900}?adjusted EPS to be \$(?<midpoint>\d+(?:\.\d+)?),?\s*\+\/-\s*\$(?<tolerance>\d+(?:\.\d+)?)/gi,
    build: ({ groups }) => {
      const midpoint = normalizeFinancialValue({
        rawValue: groups.midpoint,
        sourceUnit: "USD / share",
        targetUnit: "USD / share",
      });
      const tolerance = normalizeFinancialValue({
        rawValue: groups.tolerance,
        sourceUnit: "USD / share",
        targetUnit: "USD / share",
      });
      return guidance({
        rawValue: groups.midpoint,
        value: midpoint,
        rangeLow: precise(midpoint - tolerance),
        rangeHigh: precise(midpoint + tolerance),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USD / share",
        accountingBasis: "ADJUSTED",
      });
    },
  },
  {
    id: "adi-gross-margin-sequential-guide",
    ticker: "ADI",
    metricId: "ADI.adjusted_gross_margin",
    applies: (document) => document.documentType === "CALL_TRANSCRIPT" && document.relativePath.includes("call-qna"),
    pattern: /For Q(?<quarter>[1-4]), we are assuming about a (?<value>\d+(?:\.\d+)?) basis points (?<direction>decline|increase) in gross margin/gi,
    build: ({ groups, document }) => {
      const year = document.period.match(/20\d{2}/)?.[0];
      const magnitude = normalizeFinancialValue({
        rawValue: groups.value,
        sourceUnit: "bps",
        targetUnit: "bps",
      });
      return guidance({
        rawValue: groups.value,
        value: groups.direction.toLowerCase() === "decline" ? -magnitude : magnitude,
        period: quarterPeriod(`Q${groups.quarter}`, year),
        unit: "bps",
        accountingBasis: "ADJUSTED",
        qualifier: "SEQUENTIAL_CHANGE",
      });
    },
  },
  {
    id: "hays-net-fees",
    ticker: "LSE:HAS",
    metricId: "HAS.net_fees",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /\|\s*Net fees(?:\s*\(\d+\))?\s*\|\s*(?<value>[\d,.]+)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "GBPm", targetUnit: "GBPm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "GBPm",
        accountingBasis: "REPORTED",
      }),
  },
  {
    id: "hays-pre-exceptional-basic-eps",
    ticker: "LSE:HAS",
    metricId: "HAS.pre_exceptional_basic_eps",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /\|\s*Basic earnings per share \(before exceptional items\)(?:\s*\(\d+\))?\s*\|\s*(?<value>\(?[\d.]+\)?p)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "GBp", targetUnit: "GBp" }),
        period: normalizeReportingPeriod(document.period),
        unit: "GBp",
        accountingBasis: "PRE_EXCEPTIONAL",
      }),
  },
  {
    id: "hays-pre-exceptional-operating-profit",
    ticker: "LSE:HAS",
    metricId: "HAS.pre_exceptional_operating_profit",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /\|\s*Operating profit \(before exceptional items\)(?:\s*\(\d+\))?\s*\|\s*(?<value>\(?[\d,.]+\)?)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "GBPm", targetUnit: "GBPm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "GBPm",
        accountingBasis: "PRE_EXCEPTIONAL",
      }),
  },
  {
    id: "hays-operating-profit-guidance",
    ticker: "LSE:HAS",
    metricId: "HAS.pre_exceptional_operating_profit",
    applies: (document) => document.documentType === "FILING" && document.relativePath.includes("q4-8k"),
    pattern: /expect FY(?<year>\d{2,4}) pre\s*-\s*exceptional operating profit will be at the top of the £\s*(?<low>\d+(?:\.\d+)?)\s*-\s*(?<high>\d+(?:\.\d+)?)\s*m consensus range/gi,
    build: ({ groups }) => {
      const year = groups.year.length === 2 ? `20${groups.year}` : groups.year;
      const low = normalizeFinancialValue({ rawValue: groups.low, sourceUnit: "GBPm", targetUnit: "GBPm" });
      const high = normalizeFinancialValue({ rawValue: groups.high, sourceUnit: "GBPm", targetUnit: "GBPm" });
      return guidance({
        rawValue: groups.high,
        value: high,
        rangeLow: low,
        rangeHigh: high,
        period: `FY${year}`,
        unit: "GBPm",
        accountingBasis: "PRE_EXCEPTIONAL",
        qualifier: "TOP_OF_RANGE",
      });
    },
  },
  {
    id: "de-net-sales-and-revenues",
    ticker: "DE",
    metricId: "DE.net_sales_and_revenues",
    applies: filingRelease,
    pattern: /(?:Worldwide )?net sales and revenues (?:increased|decreased|rose|declined) \d+(?:\.\d+)? percent, to \$(?<value>\d+(?:\.\d+)?)\s*(?<scale>billion|million), for the (?<quarter>first|second|third|fourth) quarter of (?<year>20\d{2})/gi,
    build: ({ groups }) =>
      actual({
        rawValue: groups.value,
        value: scaledAmount(groups.value, "$", groups.scale, "USDm"),
        period: quarterPeriod(groups.quarter, groups.year),
        unit: "USDm",
        accountingBasis: "GAAP",
      }),
  },
  {
    id: "de-diluted-eps",
    ticker: "DE",
    metricId: "DE.diluted_eps",
    applies: filingRelease,
    pattern: /reported net income of \$\d+(?:\.\d+)?\s*(?:billion|million) for the (?<quarter>first|second|third|fourth) quarter ended[\s\S]{0,100}?or \$(?<value>\d+(?:\.\d+)?) per share/gi,
    build: ({ groups, document }) => {
      const year = document.period.match(/20\d{2}/)?.[0];
      return actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({
          rawValue: groups.value,
          sourceUnit: "USD / share",
          targetUnit: "USD / share",
        }),
        period: quarterPeriod(groups.quarter, year),
        unit: "USD / share",
        accountingBasis: "GAAP",
      });
    },
  },
  {
    id: "de-ppa-operating-profit",
    ticker: "DE",
    metricId: "DE.ppa_operating_profit",
    applies: filingRelease,
    citationToken: "| Operating profit",
    pattern: /\|\s*Production & Precision Agriculture\s*\|[\s\S]{0,700}?\|\s*Operating profit\s*\|\s*\$?\s*(?<value>[\d,]+)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "USDm", targetUnit: "USDm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "USDm",
        accountingBasis: "GAAP",
      }),
  },
  {
    id: "de-tariff-refund",
    ticker: "DE",
    metricId: "DE.tariff_refund",
    applies: filingRelease,
    pattern: /recorded a recovery of \$(?<value>[\d,.]+) million for refund claims related to IEEPA tariffs/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "USDm", targetUnit: "USDm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "USDm",
        accountingBasis: "GAAP",
        qualifier: "NON_RECURRING_DRIVER",
      }),
  },
  {
    id: "de-pretax-income",
    ticker: "DE",
    metricId: "DE.pretax_income",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /\|\s*Income of Consolidated Group before Income\s*\|[^\n]*\n\|\s*Taxes\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({ rawValue: rowValue(groups.row), sourceUnit: "USDm", targetUnit: "USDm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "USDm",
        accountingBasis: "GAAP",
        qualifier: "REFUND_TAX_DRIVER",
      }),
  },
  {
    id: "de-income-tax-provision",
    ticker: "DE",
    metricId: "DE.income_tax_provision",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /\|\s*Provision for income taxes\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({ rawValue: rowValue(groups.row), sourceUnit: "USDm", targetUnit: "USDm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "USDm",
        accountingBasis: "GAAP",
        qualifier: "REFUND_TAX_DRIVER",
      }),
  },
  {
    id: "de-diluted-shares",
    ticker: "DE",
    metricId: "DE.diluted_shares",
    applies: filingRelease,
    maximumMatches: 1,
    pattern: /Average Shares Outstanding[\s\S]{0,500}?\|\s*Diluted\s*\|(?<row>[^\n]+)/gi,
    build: ({ groups, document }) =>
      actual({
        rawValue: rowValue(groups.row),
        value: normalizeFinancialValue({ rawValue: rowValue(groups.row), sourceUnit: "USDm", targetUnit: "USDm" }),
        period: normalizeReportingPeriod(document.period),
        unit: "m shares",
        accountingBasis: "GAAP",
        qualifier: "REFUND_PER_SHARE_DRIVER",
      }),
  },
  {
    id: "de-ppa-tariff-refund-share",
    ticker: "DE",
    metricId: "DE.ppa_tariff_refund_share",
    applies: (document) =>
      document.documentType === "CALL_TRANSCRIPT" && document.relativePath.includes("call-qna"),
    pattern: /remaining (?<value>\d+(?:\.\d+)?)% went to the large ag business/gi,
    build: ({ groups, document }) =>
      managementCommentary({
        rawValue: groups.value,
        value: normalizeFinancialValue({ rawValue: groups.value, sourceUnit: "%", targetUnit: "%" }),
        period: normalizeReportingPeriod(document.period),
        unit: "%",
        accountingBasis: "GAAP",
        qualifier: "NON_RECURRING_ALLOCATION",
      }),
  },
];

export function rulesForTicker(ticker) {
  return RULES.filter((rule) => rule.ticker === ticker);
}

export function applyExtractionRule(rule, document, loaded) {
  if (document.ticker !== rule.ticker || !rule.applies(document)) return [];
  const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
  const candidates = [];
  for (const match of loaded.body.matchAll(pattern)) {
    const extracted = rule.build({ groups: match.groups ?? {}, document, match });
    const tokenOffset = rule.citationToken ? match[0].lastIndexOf(rule.citationToken) : 0;
    const bodyOffset = match.index + Math.max(0, tokenOffset);
    const sourceLine = lineAtOffset(loaded.body, loaded.bodyStartLine, bodyOffset);
    const candidate = {
      documentId: document.id,
      ticker: document.ticker,
      metricId: rule.metricId,
      publishedAt: document.publishedAt,
      sourceLocator: `${document.relativePath}#L${sourceLine}`,
      confidence: document.documentType === "FILING" ? 0.99 : 0.9,
      extractionRuleId: rule.id,
      sourceAuthority: document.authorityRank,
      sourceDocumentTitle: document.title,
      rawText: excerpt(match[0]),
      ...extracted,
    };
    candidate.id = evidenceId(candidate);
    assertContract("Evidence", candidate);
    candidates.push(Object.freeze(candidate));
    if (candidates.length >= (rule.maximumMatches ?? Number.POSITIVE_INFINITY)) break;
  }
  return candidates;
}
