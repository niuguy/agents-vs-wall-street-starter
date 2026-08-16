const text = Object.freeze({ type: "string", minLength: 1 });
const timestamp = Object.freeze({ type: "timestamp" });
const identifierList = Object.freeze({ type: "array", items: text });

export const DOCUMENT_TYPES = Object.freeze(["FILING", "CALL_TRANSCRIPT", "SLIDE"]);
export const ACCOUNTING_BASES = Object.freeze([
  "GAAP",
  "ADJUSTED",
  "PRE_EXCEPTIONAL",
  "REPORTED",
  "UNSPECIFIED",
]);
export const EVIDENCE_TYPES = Object.freeze([
  "REPORTED_ACTUAL",
  "MANAGEMENT_GUIDANCE",
  "HISTORICAL_COMPARISON",
  "EXTERNAL_INDICATOR",
  "MANAGEMENT_COMMENTARY",
]);
export const VALIDATION_STATUSES = Object.freeze(["PASS", "WARN", "FAIL"]);

export const CONTRACTS = Object.freeze({
  Document: Object.freeze({
    required: Object.freeze([
      "id",
      "company",
      "ticker",
      "isin",
      "publishedAt",
      "documentType",
      "period",
      "sourceUrl",
      "corpusFrozenAt",
      "title",
      "relativePath",
      "eventKey",
      "eventKind",
      "authorityRank",
    ]),
    properties: Object.freeze({
      id: text,
      company: text,
      ticker: text,
      isin: text,
      publishedAt: Object.freeze({ type: "date" }),
      documentType: Object.freeze({ type: "enum", values: DOCUMENT_TYPES }),
      period: Object.freeze({ type: "nullable-string" }),
      sourceUrl: Object.freeze({ type: "nullable-url" }),
      corpusFrozenAt: Object.freeze({ type: "date" }),
      title: text,
      relativePath: text,
      eventKey: text,
      eventKind: text,
      authorityRank: Object.freeze({ type: "finite-number" }),
    }),
  }),
  Evidence: Object.freeze({
    required: Object.freeze([
      "id",
      "documentId",
      "ticker",
      "metricId",
      "period",
      "value",
      "unit",
      "accountingBasis",
      "evidenceType",
      "publishedAt",
      "sourceLocator",
      "confidence",
    ]),
    properties: Object.freeze({
      id: text,
      documentId: text,
      ticker: text,
      metricId: text,
      period: text,
      value: Object.freeze({ type: "finite-number" }),
      unit: text,
      accountingBasis: Object.freeze({ type: "enum", values: ACCOUNTING_BASES }),
      evidenceType: Object.freeze({ type: "enum", values: EVIDENCE_TYPES }),
      publishedAt: Object.freeze({ type: "date" }),
      sourceLocator: text,
      confidence: Object.freeze({ type: "probability" }),
    }),
  }),
  Assumption: Object.freeze({
    required: Object.freeze([
      "id",
      "ticker",
      "metricId",
      "asOf",
      "statement",
      "rationale",
      "sourceEvidenceIds",
      "confidence",
    ]),
    properties: Object.freeze({
      id: text,
      ticker: text,
      metricId: text,
      asOf: timestamp,
      statement: text,
      rationale: text,
      sourceEvidenceIds: identifierList,
      confidence: Object.freeze({ type: "probability" }),
    }),
  }),
  Forecast: Object.freeze({
    required: Object.freeze([
      "id",
      "ticker",
      "period",
      "metricId",
      "asOf",
      "pointEstimate",
      "unit",
      "methodId",
      "evidenceIds",
      "assumptionIds",
      "calculationTrace",
      "modelVersion",
    ]),
    properties: Object.freeze({
      id: text,
      ticker: text,
      period: text,
      metricId: text,
      asOf: timestamp,
      pointEstimate: Object.freeze({ type: "finite-number" }),
      unit: text,
      methodId: text,
      evidenceIds: identifierList,
      assumptionIds: identifierList,
      calculationTrace: Object.freeze({ type: "array" }),
      modelVersion: text,
    }),
  }),
  ValidationResult: Object.freeze({
    required: Object.freeze([
      "id",
      "scopeType",
      "scopeId",
      "check",
      "status",
      "severity",
      "message",
      "checkedAt",
    ]),
    properties: Object.freeze({
      id: text,
      scopeType: text,
      scopeId: text,
      check: text,
      status: Object.freeze({ type: "enum", values: VALIDATION_STATUSES }),
      severity: text,
      message: text,
      checkedAt: timestamp,
    }),
  }),
  RunManifest: Object.freeze({
    required: Object.freeze([
      "runId",
      "startedAt",
      "asOf",
      "commit",
      "configHash",
      "status",
      "companyRuns",
      "sourceHashes",
      "outputHashes",
    ]),
    properties: Object.freeze({
      runId: text,
      startedAt: timestamp,
      asOf: timestamp,
      commit: text,
      configHash: text,
      status: text,
      companyRuns: Object.freeze({ type: "array" }),
      sourceHashes: Object.freeze({ type: "object" }),
      outputHashes: Object.freeze({ type: "object" }),
    }),
  }),
});

function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().startsWith(value);
}

function isIsoTimestamp(value) {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function matchesDescriptor(value, descriptor) {
  switch (descriptor.type) {
    case "string":
      return typeof value === "string" && value.length >= (descriptor.minLength ?? 0);
    case "nullable-string":
      return value === null || (typeof value === "string" && value.length > 0);
    case "date":
      return isIsoDate(value);
    case "timestamp":
      return isIsoTimestamp(value);
    case "enum":
      return descriptor.values.includes(value);
    case "nullable-url":
      if (value === null) return true;
      if (typeof value !== "string") return false;
      try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    case "finite-number":
      return typeof value === "number" && Number.isFinite(value);
    case "probability":
      return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
    case "array":
      return Array.isArray(value) &&
        (!descriptor.items || value.every((item) => matchesDescriptor(item, descriptor.items)));
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      throw new Error(`Unknown contract descriptor type: ${descriptor.type}`);
  }
}

export function validateContract(contractName, value) {
  const contract = CONTRACTS[contractName];
  if (!contract) throw new Error(`Unknown contract: ${contractName}`);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [`${contractName} must be an object`];
  }

  const errors = [];
  for (const field of contract.required) {
    if (!(field in value)) {
      errors.push(`${contractName}.${field} is required`);
      continue;
    }
    const descriptor = contract.properties[field];
    if (descriptor && !matchesDescriptor(value[field], descriptor)) {
      errors.push(`${contractName}.${field} must be ${descriptor.type}`);
    }
  }
  return errors;
}

export function assertContract(contractName, value) {
  const errors = validateContract(contractName, value);
  if (errors.length > 0) throw new TypeError(errors.join("; "));
  return value;
}
