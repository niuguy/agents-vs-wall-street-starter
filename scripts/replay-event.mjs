import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { buildForecastPlans } from "../src/agents/company-analysis-agent.mjs";
import { applyForecastEvent } from "../src/events/forecast-revisions.mjs";
import { createForecastVersion } from "../src/forecasting/forecast-versions.mjs";
import { runForecastPipeline } from "../src/run.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const fixtureArgument = process.argv.find((argument) => argument.startsWith("--fixture="));
const spacedFixture = process.argv[process.argv.indexOf("--fixture") + 1];
const fixture = fixtureArgument?.slice("--fixture=".length) ?? spacedFixture ?? "guidance-update";
if (!/^[a-z0-9-]+$/.test(fixture)) throw new TypeError("Fixture name may contain only lowercase letters, numbers and hyphens");
const initialAsOf = process.argv.find((argument) => argument.startsWith("--as-of="))?.slice("--as-of=".length)
  ?? "2026-08-16T16:15:00.000Z";
const eventPath = path.join(repositoryRoot, "backtests", "fixtures", "events", `${fixture}.json`);
const event = JSON.parse(await fs.readFile(eventPath, "utf8"));
const temporaryOutput = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-event-replay-"));

try {
  const initial = await runForecastPipeline({
    repositoryRoot,
    asOf: initialAsOf,
    outputDirectory: temporaryOutput,
    writeArtifacts: false,
  });
  const planning = await buildForecastPlans({
    bundle: initial.forecastBundle,
    evidenceResults: initial.evidenceResults,
    asOf: initial.forecastBundle.asOf,
  });
  const f0 = createForecastVersion({
    asOf: initial.forecastBundle.asOf,
    forecasts: initial.forecastBundle.forecasts,
    plans: planning.plans,
    agentDecisions: planning.decisions,
    modelVersion: initial.forecastBundle.modelVersion,
  });
  const { childVersion: f1, revision } = applyForecastEvent({
    parentVersion: f0,
    event,
    asOf: event.observedAt,
  });
  const payload = { fixture, event, f0, f1, revision };
  const outputDirectory = path.join(repositoryRoot, "research", "revisions");
  await fs.mkdir(outputDirectory, { recursive: true });
  const jsonPath = path.join(outputDirectory, `${fixture}.json`);
  const markdownPath = path.join(outputDirectory, `${fixture}.md`);
  const deltaLines = revision.calculationDeltas.length > 0
    ? revision.calculationDeltas.map((item) => `| ${item.metricId} | ${item.before} | ${item.after} | ${item.delta} |`)
    : ["| _None_ | — | — | — |"]; 
  const markdown = [
    `# Event replay: ${fixture}`,
    "",
    `- F0: \`${f0.id}\` as of ${f0.asOf}`,
    `- Event: \`${event.id}\` at ${event.publishedAt}`,
    `- F1: \`${f1.id}\` as of ${f1.asOf}`,
    `- Decision: **${revision.decision}**`,
    `- Citation: ${event.sourceLocator}`,
    `- Explanation: ${revision.explanation}`,
    "",
    "| Metric | Before | After | Delta |",
    "| --- | ---: | ---: | ---: |",
    ...deltaLines,
    "",
  ].join("\n");
  await Promise.all([
    fs.writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8"),
    fs.writeFile(markdownPath, markdown, "utf8"),
  ]);
  console.log(`PASS event replay ${fixture}: ${f0.id} -> ${event.id} -> ${f1.id} (${revision.decision})`);
  for (const delta of revision.calculationDeltas) {
    console.log(`${delta.metricId}: ${delta.before} -> ${delta.after} (${delta.delta >= 0 ? "+" : ""}${delta.delta})`);
  }
} finally {
  await fs.rm(temporaryOutput, { recursive: true, force: true });
}
