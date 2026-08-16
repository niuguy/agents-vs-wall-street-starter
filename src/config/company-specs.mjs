import { assertContract } from "../domain/contracts.mjs";
import { getMetricDefinition } from "./metric-catalog.mjs";
import { FORECAST_RECIPE_IDS } from "../forecasting/recipe-engine.mjs";

export function buildCompanySpecs(companies) {
  return Object.freeze(companies.map((company) => {
    const targets = company.metrics.map((declaredMetric, index) => {
      const metric = getMetricDefinition(company.ticker, declaredMetric.label);
      return Object.freeze(assertContract("TargetSpec", {
        id: `${company.ticker}:${company.period}:${metric.id}`,
        ticker: company.ticker,
        period: company.period,
        metricId: metric.id,
        label: metric.label,
        unit: metric.unit,
        accountingBasis: metric.accountingBasis,
        outputFile: company.outputFile,
        workbookCell: `C${7 + index}`,
        allowedRecipeIds: FORECAST_RECIPE_IDS,
      }));
    });
    return Object.freeze(assertContract("CompanySpec", {
      company: company.company,
      ticker: company.ticker,
      period: company.period,
      outputFile: company.outputFile,
      targets: Object.freeze(targets),
    }));
  }));
}
