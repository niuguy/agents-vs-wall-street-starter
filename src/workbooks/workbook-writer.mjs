import fs from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";

import { getMetricDefinition } from "../config/metric-catalog.mjs";

const VALUE_CELLS = Object.freeze(["C7", "C8", "C9"]);

function comparableCell(cell, allowValueChange) {
  if (!cell) return null;
  const comparable = {};
  for (const key of ["v", "t", "f", "z", "s", "l", "c"]) {
    if (key in cell && !(allowValueChange && ["v", "t"].includes(key))) comparable[key] = cell[key];
  }
  return comparable;
}

function comparableSheet(sheet, sheetName) {
  const cells = {};
  for (const address of Object.keys(sheet).filter((key) => !key.startsWith("!")).sort()) {
    cells[address] = comparableCell(
      sheet[address],
      sheetName === "Summary" && VALUE_CELLS.includes(address),
    );
  }
  return {
    ref: sheet["!ref"] ?? null,
    merges: sheet["!merges"] ?? [],
    cols: sheet["!cols"] ?? [],
    rows: sheet["!rows"] ?? [],
    cells,
  };
}

export function workbookSemantics(workbook) {
  return {
    sheetNames: workbook.SheetNames,
    sheets: Object.fromEntries(
      workbook.SheetNames.map((sheetName) => [
        sheetName,
        comparableSheet(workbook.Sheets[sheetName], sheetName),
      ]),
    ),
  };
}

function readWorkbook(filePath) {
  return XLSX.readFile(filePath, {
    cellFormula: true,
    cellNF: true,
    cellStyles: true,
  });
}

function expectedForecasts(company, forecastBundle) {
  const byMetric = new Map(forecastBundle.forecasts.map((forecast) => [forecast.metricId, forecast]));
  return company.metrics.map((metric) => {
    const metricId = metric.metricId ?? getMetricDefinition(company.ticker, metric.label).id;
    const forecast = byMetric.get(metricId);
    if (!forecast) throw new Error(`Missing forecast ${metricId}`);
    if (
      forecast.ticker !== company.ticker ||
      forecast.period !== company.period ||
      forecast.unit !== metric.units ||
      !Number.isFinite(forecast.pointEstimate)
    ) {
      throw new Error(`Forecast ${metricId} does not match workbook configuration`);
    }
    return forecast;
  });
}

export function verifyWorkbook({ templatePath, outputPath, company, forecasts }) {
  const template = readWorkbook(templatePath);
  const output = readWorkbook(outputPath);
  const before = workbookSemantics(template);
  const after = workbookSemantics(output);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error(`${company.outputFile} changed workbook semantics outside Summary!C7:C9`);
  }
  const summary = output.Sheets.Summary;
  if (!summary) throw new Error(`${company.outputFile} has no Summary sheet`);
  for (let index = 0; index < VALUE_CELLS.length; index += 1) {
    const address = VALUE_CELLS[index];
    const cell = summary[address];
    if (cell?.t !== "n" || cell.v !== forecasts[index].pointEstimate || !Number.isFinite(cell.v)) {
      throw new Error(`${company.outputFile} ${address} does not contain the expected numeric forecast`);
    }
    if (cell.f !== undefined) throw new Error(`${company.outputFile} ${address} must not contain a formula`);
  }
  return true;
}

async function writeStagedWorkbook({ templatePath, stagedPath, company, forecasts }) {
  const packageBuffer = await fs.readFile(templatePath);
  const container = XLSX.CFB.read(packageBuffer, { type: "buffer" });
  const entryText = (suffix) => {
    const index = container.FullPaths.findIndex((fullPath) => fullPath.endsWith(suffix));
    if (index < 0) throw new Error(`${company.outputFile} is missing ${suffix}`);
    return { index, text: Buffer.from(container.FileIndex[index].content).toString("utf8") };
  };
  const workbookXml = entryText("/xl/workbook.xml").text;
  const summaryTag = workbookXml.match(/<[^>]*sheet\b[^>]*\bname="Summary"[^>]*>/)?.[0];
  const relationshipId = summaryTag?.match(/\br:id="([^"]+)"/)?.[1];
  if (!relationshipId) throw new Error(`${company.outputFile} template has no Summary sheet relationship`);
  const relationships = entryText("/xl/_rels/workbook.xml.rels").text;
  const relationshipTag = relationships.match(
    new RegExp(`<[^>]*Relationship\\b[^>]*\\bId="${relationshipId}"[^>]*>`),
  )?.[0];
  const target = relationshipTag?.match(/\bTarget="([^"]+)"/)?.[1];
  if (!target) throw new Error(`${company.outputFile} cannot resolve its Summary worksheet`);
  const normalizedTarget = target.replace(/^\//, "").replace(/^xl\//, "");
  const worksheetEntry = entryText(`/xl/${normalizedTarget}`);
  const prefix = worksheetEntry.text.match(/<([A-Za-z_][\w.-]*:)?worksheet\b/)?.[1] ?? "";
  let worksheetXml = worksheetEntry.text;
  forecasts.forEach((forecast, index) => {
    const address = VALUE_CELLS[index];
    const pattern = new RegExp(
      `<${prefix}c\\b([^>]*?\\br="${address}"[^>]*?)(?:\\s*\\/>|>[\\s\\S]*?<\\/${prefix}c>)`,
    );
    let replacements = 0;
    worksheetXml = worksheetXml.replace(pattern, (_match, rawAttributes) => {
      replacements += 1;
      const attributes = rawAttributes
        .replace(/\s+t="[^"]*"/g, "")
        .replace(/\s*\/\s*$/, "");
      return `<${prefix}c${attributes} t="n"><${prefix}v>${forecast.pointEstimate}</${prefix}v></${prefix}c>`;
    });
    if (replacements !== 1) throw new Error(`${company.outputFile} cannot uniquely patch Summary!${address}`);
  });
  const worksheetContent = Buffer.from(worksheetXml, "utf8");
  container.FileIndex[worksheetEntry.index].content = worksheetContent;
  container.FileIndex[worksheetEntry.index].size = worksheetContent.length;
  const outputBuffer = XLSX.CFB.write(container, {
    type: "buffer",
    fileType: "zip",
    compression: true,
  });
  await fs.writeFile(stagedPath, outputBuffer);
  verifyWorkbook({ templatePath, outputPath: stagedPath, company, forecasts });
}

async function promoteAtomically({ stagedFiles, outputDirectory, stagingDirectory }) {
  const backups = [];
  const promoted = [];
  try {
    await fs.mkdir(outputDirectory, { recursive: true });
    for (const { outputFile } of stagedFiles) {
      const destination = path.join(outputDirectory, outputFile);
      const backup = path.join(stagingDirectory, `backup-${outputFile}`);
      try {
        await fs.rename(destination, backup);
        backups.push({ destination, backup });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    for (const { outputFile, stagedPath } of stagedFiles) {
      const destination = path.join(outputDirectory, outputFile);
      await fs.rename(stagedPath, destination);
      promoted.push(destination);
    }
  } catch (error) {
    for (const destination of promoted.reverse()) {
      try { await fs.unlink(destination); } catch {}
    }
    for (const { destination, backup } of backups.reverse()) {
      await fs.rename(backup, destination);
    }
    throw error;
  }
}

export async function generateForecastWorkbooks({
  companies,
  forecastBundle,
  templateDirectory,
  outputDirectory,
}) {
  const prepared = companies.map((company) => ({
    company,
    forecasts: expectedForecasts(company, forecastBundle),
    templatePath: path.join(templateDirectory, company.outputFile),
  }));
  const outputParent = path.dirname(outputDirectory);
  await fs.mkdir(outputParent, { recursive: true });
  const stagingDirectory = await fs.mkdtemp(path.join(outputParent, ".forecast-stage-"));
  try {
    const stagedFiles = [];
    for (const item of prepared) {
      const stagedPath = path.join(stagingDirectory, item.company.outputFile);
      await writeStagedWorkbook({ ...item, stagedPath });
      stagedFiles.push({ outputFile: item.company.outputFile, stagedPath });
    }
    await promoteAtomically({ stagedFiles, outputDirectory, stagingDirectory });
    for (const item of prepared) {
      verifyWorkbook({
        templatePath: item.templatePath,
        outputPath: path.join(outputDirectory, item.company.outputFile),
        company: item.company,
        forecasts: item.forecasts,
      });
    }
    return Object.freeze(prepared.map((item) => path.join(outputDirectory, item.company.outputFile)));
  } finally {
    await fs.rm(stagingDirectory, { recursive: true, force: true });
  }
}
