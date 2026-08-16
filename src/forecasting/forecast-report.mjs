import fs from "node:fs/promises";
import path from "node:path";

function fmt(value, digits = 3) {
  return value === null ? "n/a" : Number(value).toFixed(digits);
}

export function renderModelComparison({ selections, portfolio }) {
  const lines = [
    "# Forecast-model comparison",
    "",
    "Methods are selected on matched walk-forward periods only. A candidate needs at least two observations and must beat the previous-target-period actual; otherwise the simpler baseline remains selected.",
    "",
    "| Metric | Selected method | Observations | Selected proxy score | Matched previous score | Reason |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  ];
  for (const item of selections) {
    lines.push(`| ${item.metricId} | ${item.selectedMethodId} | ${item.observations} | ${fmt(item.selectedProxyScore)} | ${fmt(item.matchedPreviousProxyScore)} | ${item.reason} |`);
  }
  lines.push(
    "",
    `Selected portfolio proxy score: ${fmt(portfolio.meanProxyRelativeScore)}.`,
    `Previous-actual portfolio proxy score: ${fmt(portfolio.previousActualMeanProxyRelativeScore)}.`,
  );
  return `${lines.join("\n")}\n`;
}

export function renderForecastReport(bundle) {
  const assumptions = new Map(bundle.assumptions.map((item) => [item.id, item]));
  const lines = [
    "# Challenge forecasts",
    "",
    `As of: ${bundle.asOf}`,
    `Model version: ${bundle.modelVersion}`,
    "",
  ];
  for (const forecast of bundle.forecasts) {
    const assumption = assumptions.get(forecast.assumptionIds[0]);
    lines.push(
      `## ${forecast.metricId}`,
      "",
      `- Point: ${forecast.pointEstimate} ${forecast.unit}`,
      `- Interval: ${forecast.interval.low}–${forecast.interval.high} ${forecast.unit}`,
      `- Method: ${forecast.methodId}`,
      `- Assumption: ${assumption.statement}`,
      `- Selection: ${forecast.selectionReason}`,
      `- Counterargument: ${forecast.counterargument}`,
      `- Evidence IDs: ${forecast.evidenceIds.join(", ")}`,
      "- Calculation:",
      ...forecast.calculationTrace.map((step) => `  - ${step}`),
      "- Sensitivity:",
      ...forecast.sensitivityDrivers.map(
        (driver) => `  - ${driver.name}: ${driver.downsideEstimate} / ${driver.baseEstimate} / ${driver.upsideEstimate}`,
      ),
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function writeForecastArtifacts({ bundle, selections, portfolio }, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const payload = { bundle, selections, portfolio };
  const jsonPath = path.join(outputDirectory, "forecast-models.json");
  const reportPath = path.join(outputDirectory, "forecast-models.md");
  const comparisonPath = path.join(outputDirectory, "model-comparison.md");
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8"),
    fs.writeFile(reportPath, renderForecastReport(bundle), "utf8"),
    fs.writeFile(comparisonPath, renderModelComparison({ selections, portfolio }), "utf8"),
  ]);
  return { jsonPath, reportPath, comparisonPath };
}

export async function writeModelComparison({ selections, portfolio }, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const reportPath = path.join(outputDirectory, "model-comparison.md");
  const jsonPath = path.join(outputDirectory, "model-comparison.json");
  await Promise.all([
    fs.writeFile(reportPath, renderModelComparison({ selections, portfolio }), "utf8"),
    fs.writeFile(jsonPath, `${JSON.stringify({ selections, portfolio }, null, 2)}\n`, "utf8"),
  ]);
  return { reportPath, jsonPath };
}
