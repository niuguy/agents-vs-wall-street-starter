import fs from "node:fs/promises";
import path from "node:path";

function format(value, digits = 4) {
  return value === null ? "n/a" : Number(value).toFixed(digits);
}

export function renderBacktestReport({ dataset, records, summary }) {
  const lines = [
    "# Leakage-safe baseline backtests",
    "",
    `Historical years: ${dataset.years.join(", ")}`,
    "",
    "The relative score is a development proxy using previous-year actual as the comparison benchmark. The competition's frozen Wall Street forecasts are not available.",
    "Raw-unit MAE is shown for debugging only and must not be compared across metrics with different units.",
    "",
    "## Historical-label coverage",
    "",
    "| Metric | Labels | Status |",
    "| --- | ---: | --- |",
  ];
  for (const item of dataset.coverage) {
    lines.push(`| ${item.metricId} | ${item.count} | ${item.status} |`);
  }
  lines.push(
    "",
    "## Aggregate baseline results",
    "",
    "| Method | Observations | Raw-unit MAE | MAPE | Proxy relative score | Directional accuracy | Interval coverage |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const item of summary) {
    lines.push(
      `| ${item.methodId} | ${item.observations} | ${format(item.meanAbsoluteError)} | ${format(item.meanAbsolutePercentageError)} | ${format(item.meanProxyRelativeScore)} | ${format(item.directionalAccuracy)} | ${format(item.intervalCoverage)} |`,
    );
  }
  lines.push(
    "",
    "## Walk-forward observations",
    "",
    "| Metric | Period | Cutoff | Method | Forecast | Actual | Absolute error | Citation count |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: |",
  );
  for (const record of records) {
    lines.push(
      `| ${record.metricId} | ${record.targetPeriod} | ${record.cutoff} | ${record.methodId} | ${record.forecast} | ${record.actual} | ${record.evaluation.absoluteError} | ${record.inputEvidence.length} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function writeBacktestArtifacts({ dataset, records, summary }, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const payload = { dataset, records, summary };
  const jsonPath = path.join(outputDirectory, "baseline-backtests.json");
  const reportPath = path.join(outputDirectory, "baseline-backtests.md");
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8"),
    fs.writeFile(reportPath, renderBacktestReport(payload), "utf8"),
  ]);
  return { jsonPath, reportPath };
}
