import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

import { getMetricDefinition } from "../src/config/metric-catalog.mjs";
import { loadChallengeCompanies } from "../src/data/event-bundle.mjs";
import { generateForecastWorkbooks, verifyWorkbook } from "../src/workbooks/workbook-writer.mjs";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const templateDirectory = path.join(repositoryRoot, "challenge", "templates");

function fixtureBundle(companies) {
  let value = 10;
  return {
    forecasts: companies.flatMap((company) => company.metrics.map((metric) => {
      const definition = getMetricDefinition(company.ticker, metric.label);
      value += 0.25;
      return {
        ticker: company.ticker,
        period: company.period,
        metricId: definition.id,
        pointEstimate: value,
        unit: metric.units,
      };
    })),
  };
}

async function hash(filePath) {
  return crypto.createHash("sha256").update(await fs.readFile(filePath)).digest("hex");
}

test("workbook generation changes only Summary C7:C9 and preserves numeric presentation units", async () => {
  const companies = await loadChallengeCompanies();
  const forecastBundle = fixtureBundle(companies);
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-workbooks-"));
  const outputDirectory = path.join(temporaryRoot, "submission");
  try {
    const files = await generateForecastWorkbooks({
      companies,
      forecastBundle,
      templateDirectory,
      outputDirectory,
    });
    assert.equal(files.length, 4);
    for (const company of companies) {
      const forecasts = company.metrics.map((metric) => {
        const metricId = getMetricDefinition(company.ticker, metric.label).id;
        return forecastBundle.forecasts.find((forecast) => forecast.metricId === metricId);
      });
      const outputPath = path.join(outputDirectory, company.outputFile);
      assert.equal(verifyWorkbook({
        templatePath: path.join(templateDirectory, company.outputFile),
        outputPath,
        company,
        forecasts,
      }), true);
      const workbook = XLSX.readFile(outputPath, { cellStyles: true, cellNF: true });
      assert.deepEqual([workbook.Sheets.Summary.C7.t, workbook.Sheets.Summary.C8.t, workbook.Sheets.Summary.C9.t], ["n", "n", "n"]);
    }
    const hays = XLSX.readFile(path.join(outputDirectory, "HAS-FY2026.xlsx"));
    const haysForecast = forecastBundle.forecasts.find((forecast) => forecast.metricId === "HAS.pre_exceptional_basic_eps");
    assert.equal(hays.Sheets.Summary.C8.v, haysForecast.pointEstimate);
    const adi = XLSX.readFile(path.join(outputDirectory, "ADI-FY2026Q3.xlsx"));
    const marginForecast = forecastBundle.forecasts.find((forecast) => forecast.metricId === "ADI.adjusted_gross_margin");
    assert.equal(adi.Sheets.Summary.C9.v, marginForecast.pointEstimate);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("an incomplete forecast set leaves an existing four-file submission untouched", async () => {
  const companies = await loadChallengeCompanies();
  const forecastBundle = fixtureBundle(companies);
  forecastBundle.forecasts.pop();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "forecast-rollback-"));
  const outputDirectory = path.join(temporaryRoot, "submission");
  await fs.mkdir(outputDirectory, { recursive: true });
  try {
    for (const company of companies) {
      await fs.copyFile(
        path.join(templateDirectory, company.outputFile),
        path.join(outputDirectory, company.outputFile),
      );
    }
    const before = new Map(await Promise.all(companies.map(async (company) => [
      company.outputFile,
      await hash(path.join(outputDirectory, company.outputFile)),
    ])));
    await assert.rejects(
      generateForecastWorkbooks({ companies, forecastBundle, templateDirectory, outputDirectory }),
      /Missing forecast/,
    );
    for (const company of companies) {
      assert.equal(await hash(path.join(outputDirectory, company.outputFile)), before.get(company.outputFile));
    }
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
});
