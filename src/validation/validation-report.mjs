import fs from "node:fs/promises";
import path from "node:path";

export function renderValidationReport(result) {
  const lines = [
    "# Forecast validation gates",
    "",
    `Status: ${result.status}`,
    `Freshness mode: ${result.mode}`,
    `Companies requiring rerun: ${result.rerunTickers.join(", ") || "none"}`,
    "",
    "## Bias challenges",
    "",
  ];
  for (const item of result.challenges) {
    lines.push(
      `### ${item.metricId}`,
      "",
      `- Bullish: ${item.bullishEvidence}`,
      `- Bearish: ${item.bearishEvidence}`,
      `- Guidance bias: ${item.managementGuidanceBias}`,
      `- Largest uncertainty: ${item.largestUncertainty}`,
      "",
    );
  }
  lines.push("## Checks", "");
  for (const item of result.validationResults) {
    lines.push(`- ${item.status} — ${item.scopeId}/${item.check}: ${item.message}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function writeValidationArtifacts(result, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const jsonPath = path.join(outputDirectory, "validation-gates.json");
  const reportPath = path.join(outputDirectory, "validation-gates.md");
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(result, null, 2)}\n`, "utf8"),
    fs.writeFile(reportPath, renderValidationReport(result), "utf8"),
  ]);
  return { jsonPath, reportPath };
}
