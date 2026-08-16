import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import XLSX from "xlsx";

import { runSyntheticCompanyFixture } from "../scripts/run-synthetic-company-fixture.mjs";

test("synthetic unseen company runs from cited fixture data through plan-first workbook publication", async () => {
  const workingDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "nova-company-e2e-"));
  try {
    const run = await runSyntheticCompanyFixture({ workingDirectory });
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].model, "synthetic-recorded-openai-response");
    assert.equal(run.requests[0].text.format.type, "json_schema");
    assert.equal(run.requests[0].text.format.strict, true);
    assert.equal(run.planning.plans.length, 3);
    assert.ok(run.planning.plans.every((plan) => plan.ticker === "NOVA" && plan.status === "ACCEPTED"));
    assert.ok(run.planning.decisions.every((decision) => decision.action === "FINISH"));
    assert.deepEqual(
      run.forecastBundle.forecasts.map((forecast) => [forecast.metricId, forecast.pointEstimate]),
      [
        ["NOVA.revenue", 310],
        ["NOVA.operating_profit", 37],
        ["NOVA.diluted_eps", 3],
      ],
    );
    assert.equal(run.forecastVersion.forecasts.length, 3);
    assert.ok(run.forecastVersion.dependencyEdges.some((edge) => edge.type === "PLAN_OUTPUT"));
    const workbook = XLSX.readFile(run.files[0]);
    assert.deepEqual(
      [workbook.Sheets.Summary.C7.v, workbook.Sheets.Summary.C8.v, workbook.Sheets.Summary.C9.v],
      [310, 37, 3],
    );
    assert.deepEqual(
      [workbook.Sheets.Summary.A7.v, workbook.Sheets.Summary.A8.v, workbook.Sheets.Summary.A9.v],
      ["Revenue", "Operating profit", "Diluted EPS"],
    );
  } finally {
    await fs.rm(workingDirectory, { recursive: true, force: true });
  }
});
