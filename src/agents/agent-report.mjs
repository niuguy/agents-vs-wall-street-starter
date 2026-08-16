import fs from "node:fs/promises";
import path from "node:path";

export function renderAgentReport({ planning, forecastVersion }) {
  const decisions = new Map(planning.decisions.map((decision) => [decision.planId, decision]));
  const lines = [
    "# Forecast plans and agent decisions",
    "",
    `Forecast version: \`${forecastVersion.id}\``,
    `As of: ${forecastVersion.asOf}`,
    "",
    "| Metric | Recipe | Plan status | Agent action | Confidence | Evidence |",
    "| --- | --- | --- | --- | ---: | ---: |",
  ];
  for (const plan of planning.plans) {
    const decision = decisions.get(plan.id);
    lines.push(`| ${plan.metricId} | ${plan.recipeId} | ${plan.status} | ${decision.action} | ${plan.confidence.toFixed(2)} | ${plan.evidenceIds.length} |`);
  }
  lines.push(
    "",
    `Permitted tool calls recorded: ${planning.toolCalls.length}.`,
    "Arithmetic is performed by the deterministic recipe engine; the planner only selects recipes and binds cited inputs.",
    "",
  );
  return `${lines.join("\n")}\n`;
}

export async function writeAgentArtifacts({ planning, forecastVersion }, outputDirectory) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const jsonPath = path.join(outputDirectory, "forecast-plans.json");
  const reportPath = path.join(outputDirectory, "forecast-plans.md");
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify({ planning, forecastVersion }, null, 2)}\n`, "utf8"),
    fs.writeFile(reportPath, renderAgentReport({ planning, forecastVersion }), "utf8"),
  ]);
  return { jsonPath, reportPath };
}
