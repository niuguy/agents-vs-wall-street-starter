import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { assertContract, DOCUMENT_TYPES } from "../domain/contracts.mjs";
import {
  EXPECTED_FRONTMATTER_FIELDS,
  extractTitle,
  parseFrontmatter,
} from "./frontmatter.mjs";

const DEFAULT_REPOSITORY_ROOT = path.resolve(import.meta.dirname, "../..");
const COMPANY_DIRECTORY_BY_TICKER = Object.freeze({
  ADI: "analog-devices",
  DE: "deere",
  HD: "home-depot",
  "LSE:HAS": "hays",
});

async function walkMarkdownFiles(directory) {
  const output = [];
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      output.push(...(await walkMarkdownFiles(entryPath)));
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".md") &&
      !["INDEX.md", "README.md"].includes(entry.name)
    ) {
      output.push(entryPath);
    }
  }
  return output;
}

function normalizePath(filePath) {
  return filePath.split(path.sep).join("/");
}

function classifyEventKind(title, relativePath) {
  const value = `${title} ${relativePath}`.toLowerCase();
  if (
    /earnings|financial results|fiscal results|quarterly results|full.?year results|half.?year(?: report| results)?|interim results|preliminary results|quarterly report|annual report|10q|10-q|10k|10-k/.test(
      value,
    )
  ) {
    return "REPORTING_EVENT";
  }
  if (/trading update|trading statement/.test(value)) return "TRADING_UPDATE";
  if (/investor day|investor conference|analyst conference/.test(value)) return "INVESTOR_EVENT";
  if (/proxy|annual meeting|shareholder/.test(value)) return "GOVERNANCE";
  if (/voting rights|transaction in own shares|major holdings|pd[mm]r|director/.test(value)) {
    return "ADMINISTRATIVE";
  }
  return "OTHER";
}

function authorityRank(documentType, eventKind, relativePath) {
  if (documentType === "FILING" && eventKind === "REPORTING_EVENT") return 100;
  if (documentType === "FILING" && eventKind === "TRADING_UPDATE") return 100;
  if (documentType === "CALL_TRANSCRIPT" && relativePath.includes("call-pres")) return 85;
  if (documentType === "CALL_TRANSCRIPT" && relativePath.includes("call-qna")) return 80;
  if (documentType === "SLIDE") return 75;
  if (documentType === "FILING" && eventKind === "ADMINISTRATIVE") return 25;
  if (documentType === "FILING") return 60;
  return 50;
}

function stableDocumentId(relativePath) {
  return crypto.createHash("sha256").update(relativePath).digest("hex").slice(0, 24);
}

function validateMetadata(metadata, filePath, expectedCompanies) {
  const missing = EXPECTED_FRONTMATTER_FIELDS.filter((field) => !(field in metadata));
  if (missing.length > 0) {
    throw new Error(`${filePath}: missing frontmatter fields ${missing.join(", ")}`);
  }
  if (!DOCUMENT_TYPES.includes(metadata.document_type)) {
    throw new Error(`${filePath}: unknown document type ${metadata.document_type}`);
  }
  const company = expectedCompanies.get(metadata.ticker);
  if (!company || company.company !== metadata.company) {
    throw new Error(`${filePath}: unexpected company/ticker ${metadata.company}/${metadata.ticker}`);
  }
  const expectedDirectory = COMPANY_DIRECTORY_BY_TICKER[metadata.ticker];
  if (!filePath.split(path.sep).includes(expectedDirectory)) {
    throw new Error(`${filePath}: ticker ${metadata.ticker} is in the wrong company directory`);
  }
}

function buildDocument({ metadata, title, relativePath }) {
  const eventKind = classifyEventKind(title, relativePath);
  const eventGroupKind = ["REPORTING_EVENT", "TRADING_UPDATE"].includes(eventKind)
    ? "FINANCIAL_UPDATE"
    : eventKind;
  const document = {
    id: stableDocumentId(relativePath),
    company: metadata.company,
    ticker: metadata.ticker,
    isin: metadata.isin,
    publishedAt: metadata.published_at,
    documentType: metadata.document_type,
    period: metadata.period,
    sourceUrl: metadata.source_url,
    corpusFrozenAt: metadata.corpus_frozen_at,
    title,
    relativePath,
    eventKey: `${metadata.ticker}|${metadata.published_at}|${eventGroupKind}`,
    eventKind,
    authorityRank: authorityRank(metadata.document_type, eventKind, relativePath),
  };
  return assertContract("Document", document);
}

function asOfDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) throw new Error("asOf must be a valid date");
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== "string") throw new Error("asOf must be an ISO date or timestamp");
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString().startsWith(value)) return value;
    throw new Error("asOf must be a valid ISO date");
  }
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
    !Number.isNaN(Date.parse(value))
  ) {
    // Corpus metadata is date-only, so preserve the caller's stated calendar date instead of
    // shifting it through UTC. Backtests should use exclusive=true on the result publication date.
    return value.slice(0, 10);
  }
  throw new Error("asOf must be an ISO date or timezone-qualified timestamp");
}

export class DocumentInventory {
  constructor(documents) {
    this.documents = Object.freeze(
      [...documents].sort(
        (left, right) =>
          right.publishedAt.localeCompare(left.publishedAt) ||
          right.authorityRank - left.authorityRank ||
          left.relativePath.localeCompare(right.relativePath),
      ),
    );
    this.byId = new Map(this.documents.map((document) => [document.id, document]));
    this.eventGroups = new Map();
    for (const document of this.documents) {
      const group = this.eventGroups.get(document.eventKey) ?? [];
      group.push(document);
      this.eventGroups.set(document.eventKey, group);
    }
    for (const [key, group] of this.eventGroups) this.eventGroups.set(key, Object.freeze(group));
  }

  find({ ticker, asOf, documentTypes, eventKinds, exclusive = false } = {}) {
    const cutoff = asOf === undefined ? undefined : asOfDate(asOf);
    return this.documents.filter((document) => {
      if (ticker && document.ticker !== ticker) return false;
      if (cutoff && (exclusive ? document.publishedAt >= cutoff : document.publishedAt > cutoff)) {
        return false;
      }
      if (documentTypes && !documentTypes.includes(document.documentType)) return false;
      if (eventKinds && !eventKinds.includes(document.eventKind)) return false;
      return true;
    });
  }

  summary() {
    const byCompany = {};
    const byType = {};
    for (const document of this.documents) {
      byCompany[document.ticker] = (byCompany[document.ticker] ?? 0) + 1;
      byType[document.documentType] = (byType[document.documentType] ?? 0) + 1;
    }
    return {
      documentCount: this.documents.length,
      eventGroupCount: this.eventGroups.size,
      byCompany,
      byType,
    };
  }
}

export async function buildDocumentInventory({ repositoryRoot = DEFAULT_REPOSITORY_ROOT } = {}) {
  const config = JSON.parse(
    await fs.readFile(path.join(repositoryRoot, "challenge", "companies.json"), "utf8"),
  );
  const expectedCompanies = new Map(config.companies.map((company) => [company.ticker, company]));
  const documentRoot = path.join(repositoryRoot, "challenge", "offline-data");
  const files = (await walkMarkdownFiles(documentRoot)).sort();
  const documents = [];

  for (const filePath of files) {
    const source = await fs.readFile(filePath, "utf8");
    const { metadata, body } = parseFrontmatter(source);
    validateMetadata(metadata, filePath, expectedCompanies);
    const relativePath = normalizePath(path.relative(repositoryRoot, filePath));
    documents.push(
      buildDocument({ metadata, title: extractTitle(body, path.basename(filePath, ".md")), relativePath }),
    );
  }

  return new DocumentInventory(documents);
}
