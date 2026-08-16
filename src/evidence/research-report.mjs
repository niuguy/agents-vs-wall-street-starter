import fs from "node:fs/promises";
import path from "node:path";

function markdownCell(value) {
  return String(value).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function displayValue(evidence) {
  const point = `${evidence.value} ${evidence.unit}`;
  if (evidence.rangeLow === undefined) return point;
  return `${point} (range ${evidence.rangeLow}–${evidence.rangeHigh})`;
}

export function renderEvidenceReport(result) {
  const lines = [
    `# ${result.company} evidence report`,
    "",
    `- Ticker: ${result.ticker}`,
    `- Target period: ${result.targetPeriod}`,
    `- Information cutoff: ${result.asOf}`,
    `- Validation status: ${result.status}`,
    "",
    "## Selected evidence",
    "",
    "| Metric | Period | Classification | Basis | Value | Citation |",
    "| --- | --- | --- | --- | ---: | --- |",
  ];
  for (const evidence of result.selected) {
    lines.push(
      `| ${markdownCell(evidence.metricId)} | ${evidence.period} | ${evidence.evidenceType} | ${evidence.accountingBasis} | ${markdownCell(displayValue(evidence))} | ${markdownCell(evidence.sourceLocator)} |`,
    );
  }
  lines.push("", "## Conflict resolutions", "");
  for (const resolution of result.resolutions.filter((item) => item.candidateEvidenceIds.length > 1)) {
    lines.push(`- ${resolution.key}: ${resolution.reason}.`);
  }
  if (!result.resolutions.some((item) => item.candidateEvidenceIds.length > 1)) {
    lines.push("No duplicate or conflicting candidate groups were found.");
  }
  lines.push("", "## Validation", "");
  for (const validationResult of result.validationResults) {
    lines.push(
      `- ${validationResult.status} — ${validationResult.check} (${validationResult.scopeId}): ${validationResult.message}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export async function writeEvidenceArtifacts(result, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const safeTicker = result.ticker.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  const jsonPath = path.join(outputDirectory, `${safeTicker}.json`);
  const reportPath = path.join(outputDirectory, `${safeTicker}.md`);
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(result, null, 2)}\n`, "utf8"),
    fs.writeFile(reportPath, renderEvidenceReport(result), "utf8"),
  ]);
  return { jsonPath, reportPath };
}
