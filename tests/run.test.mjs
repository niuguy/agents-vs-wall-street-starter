import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runForecastPipeline, withRetries, withTimeout } from "../src/run.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const AS_OF = "2026-08-16T17:15:00+01:00";

async function hashFiles(directory) {
  const output = {};
  for (const name of (await fs.readdir(directory)).sort()) {
    output[name] = crypto.createHash("sha256").update(await fs.readFile(path.join(directory, name))).digest("hex");
  }
  return output;
}

function stableManifest(manifest) {
  const { startedAt: _startedAt, completedAt: _completedAt, runtimeMs: _runtimeMs, ...stable } = manifest;
  return stable;
}

test("two fixture runs are equivalent and a single-company failure preserves the valid submission", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-run-"));
  const outputDirectory = path.join(temporaryRoot, "submission");
  try {
    const options = {
      repositoryRoot,
      asOf: AS_OF,
      outputDirectory,
      researchDirectory: path.join(temporaryRoot, "research"),
      logDirectory: path.join(temporaryRoot, "logs"),
      writeArtifacts: false,
    };
    const first = await runForecastPipeline(options);
    const firstHashes = await hashFiles(outputDirectory);
    const second = await runForecastPipeline(options);
    assert.deepEqual(stableManifest(second.manifest), stableManifest(first.manifest));
    assert.deepEqual(await hashFiles(outputDirectory), firstHashes);
    assert.equal(first.forecastBundle.forecasts.length, 12);
    assert.equal(first.planning.plans.length, 12);
    assert.equal(first.planning.decisions.length, 12);
    assert.equal(first.manifest.forecastPlans.length, 12);
    assert.equal(first.manifest.agentDecisions.length, 12);
    assert.equal(first.manifest.forecastVersion.forecasts.length, 12);
    assert.equal(first.manifest.eventRevisions.length, 0);
    assert.ok(first.manifest.calculations.every((item) => item.recipeId));
    assert.ok(first.manifest.runtimeMs < 30 * 60 * 1_000);

    await assert.rejects(
      runForecastPipeline({
        ...options,
        faultInjector: ({ stage, ticker }) => {
          if (stage === "after-evidence" && ticker === "ADI") {
            throw new Error("simulated malformed company result");
          }
        },
      }),
      /simulated malformed company result/,
    );
    assert.deepEqual(await hashFiles(outputDirectory), firstHashes);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("timeouts and bounded retries fail with structured errors", async () => {
  await assert.rejects(
    withTimeout(() => new Promise(() => {}), 10, "simulated model"),
    /simulated model timed out after 10 ms/,
  );
  let attempts = 0;
  const result = await withRetries(async () => {
    attempts += 1;
    if (attempts < 2) throw new Error("transient failure");
    return "recovered";
  }, { retries: 1, timeoutMs: 100, label: "fixture" });
  assert.equal(result, "recovered");
  assert.equal(attempts, 2);
});

test("a missing-source fault stops before workbook publication", async () => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-missing-source-"));
  const outputDirectory = path.join(temporaryRoot, "submission");
  try {
    await assert.rejects(
      runForecastPipeline({
        repositoryRoot,
        asOf: AS_OF,
        outputDirectory,
        writeArtifacts: false,
        faultInjector: ({ stage }) => {
          if (stage === "after-inventory") throw new Error("simulated missing source");
        },
      }),
      /simulated missing source/,
    );
    await assert.rejects(fs.access(outputDirectory));
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});
