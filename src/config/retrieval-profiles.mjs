const YEARS = Object.freeze([2021, 2022, 2023, 2024, 2025]);

export const RETRIEVAL_PROFILES = Object.freeze({
  HD: Object.freeze({
    currentSince: "2026-05-19",
    currentEventLimit: 2,
    historicalPeriod: "Q2",
    historicalYears: YEARS,
    metricQueries: Object.freeze({
      "Net sales": Object.freeze(["net sales", "reported sales", "total sales"]),
      "Adjusted diluted EPS": Object.freeze([
        "adjusted diluted eps",
        "adjusted diluted earnings per share",
      ]),
      "Comparable sales, total company": Object.freeze([
        "comparable sales",
        "total company comparable sales",
        "comp sales",
      ]),
    }),
  }),
  ADI: Object.freeze({
    currentSince: "2026-05-20",
    currentEventLimit: 2,
    historicalPeriod: "Q3",
    historicalYears: YEARS,
    metricQueries: Object.freeze({
      Revenue: Object.freeze(["revenue", "revenue outlook"]),
      "Adjusted diluted EPS": Object.freeze([
        "adjusted eps",
        "adjusted diluted eps",
        "adjusted diluted earnings per share",
      ]),
      "Adjusted gross margin": Object.freeze([
        "adjusted gross margin",
        "gross margin",
        "gross margins",
      ]),
    }),
  }),
  "LSE:HAS": Object.freeze({
    currentSince: "2026-02-27",
    currentEventLimit: 3,
    historicalPeriod: "FY",
    historicalYears: YEARS,
    metricQueries: Object.freeze({
      "Net fees": Object.freeze(["net fees", "group net fees"]),
      "Pre-exceptional basic EPS": Object.freeze([
        "pre-exceptional basic eps",
        "basic earnings per share before exceptional items",
        "earnings per share before exceptional items",
      ]),
      "Pre-exceptional operating profit": Object.freeze([
        "pre-exceptional operating profit",
        "operating profit before exceptional items",
      ]),
    }),
  }),
  DE: Object.freeze({
    currentSince: "2026-05-21",
    currentEventLimit: 2,
    historicalPeriod: "Q3",
    historicalYears: YEARS,
    metricQueries: Object.freeze({
      "Worldwide net sales and revenues": Object.freeze([
        "worldwide net sales and revenues",
        "net sales and revenues",
      ]),
      "Diluted EPS (GAAP)": Object.freeze([
        "diluted eps",
        "fully diluted eps",
        "per share",
      ]),
      "Production & Precision Ag operating profit": Object.freeze([
        "production & precision agriculture operating profit",
        "production and precision agriculture operating profit",
        "production & precision ag",
        "ppa operating profit",
      ]),
    }),
  }),
});

export function getRetrievalProfile(ticker) {
  const profile = RETRIEVAL_PROFILES[ticker];
  if (!profile) throw new Error(`No retrieval profile configured for ${ticker}`);
  return profile;
}
