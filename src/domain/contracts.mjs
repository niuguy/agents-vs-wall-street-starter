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
export const AGENT_ACTIONS = Object.freeze(["FINISH", "ABSTAIN", "DETERMINISTIC_FALLBACK"]);
export const PLAN_STATUSES = Object.freeze(["PROPOSED", "ACCEPTED", "ABSTAINED", "FALLBACK"]);
export const REVISION_DECISIONS = Object.freeze(["CHANGE", "NO_CHANGE", "ABSTAIN"]);

export const CONTRACTS = Object.freeze({
  CompanySpec: Object.freeze({
    required: Object.freeze([
      "company",
      "ticker",
      "period",
      "outputFile",
      "targets",
    ]),
    properties: Object.freeze({
      company: text,
      ticker: text,
      period: text,
      outputFile: text,
      targets: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
    }),
  }),
  TargetSpec: Object.freeze({
    required: Object.freeze([
      "id",
      "ticker",
      "period",
      "metricId",
      "label",
      "unit",
      "accountingBasis",
      "outputFile",
      "workbookCell",
      "allowedRecipeIds",
    ]),
    properties: Object.freeze({
      id: text,
      ticker: text,
      period: text,
      metricId: text,
      label: text,
      unit: text,
      accountingBasis: Object.freeze({ type: "enum", values: ACCOUNTING_BASES }),
      outputFile: text,
      workbookCell: text,
      allowedRecipeIds: identifierList,
    }),
  }),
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
  Event: Object.freeze({
    required: Object.freeze([
      "id",
      "ticker",
      "publishedAt",
      "observedAt",
      "eventType",
      "authority",
      "period",
      "claims",
      "sourceEvidenceIds",
      "sourceLocator",
    ]),
    properties: Object.freeze({
      id: text,
      ticker: text,
      publishedAt: timestamp,
      observedAt: timestamp,
      eventType: text,
      authority: Object.freeze({ type: "finite-number" }),
      period: Object.freeze({ type: "nullable-string" }),
      claims: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
      sourceEvidenceIds: identifierList,
      sourceLocator: text,
    }),
  }),
  ForecastPlan: Object.freeze({
    required: Object.freeze([
      "id",
      "ticker",
      "period",
      "metricId",
      "asOf",
      "recipeId",
      "formulaVersion",
      "evidenceIds",
      "inputBindings",
      "assumptions",
      "sensitivities",
      "missingInputs",
      "conflicts",
      "confidence",
      "decisionTrace",
      "status",
    ]),
    properties: Object.freeze({
      id: text,
      ticker: text,
      period: text,
      metricId: text,
      asOf: timestamp,
      recipeId: text,
      formulaVersion: text,
      evidenceIds: identifierList,
      inputBindings: Object.freeze({ type: "object" }),
      assumptions: Object.freeze({ type: "array" }),
      sensitivities: Object.freeze({ type: "array" }),
      missingInputs: identifierList,
      conflicts: Object.freeze({ type: "array" }),
      confidence: Object.freeze({ type: "probability" }),
      decisionTrace: Object.freeze({ type: "array" }),
      status: Object.freeze({ type: "enum", values: PLAN_STATUSES }),
    }),
  }),
  AgentDecision: Object.freeze({
    required: Object.freeze([
      "id",
      "planId",
      "action",
      "reason",
      "iteration",
      "toolCallsUsed",
      "modelId",
      "promptVersion",
      "createdAt",
    ]),
    properties: Object.freeze({
      id: text,
      planId: text,
      action: Object.freeze({ type: "enum", values: AGENT_ACTIONS }),
      reason: text,
      iteration: Object.freeze({ type: "nonnegative-integer" }),
      toolCallsUsed: Object.freeze({ type: "nonnegative-integer" }),
      modelId: text,
      promptVersion: text,
      createdAt: timestamp,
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
  ForecastVersion: Object.freeze({
    required: Object.freeze([
      "id",
      "asOf",
      "createdAt",
      "parentVersionId",
      "forecasts",
      "plans",
      "agentDecisions",
      "dependencyEdges",
      "sourceEvidenceIds",
      "modelVersion",
    ]),
    properties: Object.freeze({
      id: text,
      asOf: timestamp,
      createdAt: timestamp,
      parentVersionId: Object.freeze({ type: "nullable-string" }),
      forecasts: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
      plans: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
      agentDecisions: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
      dependencyEdges: Object.freeze({ type: "array", items: Object.freeze({ type: "object" }) }),
      sourceEvidenceIds: identifierList,
      modelVersion: text,
    }),
  }),
  ForecastRevision: Object.freeze({
    required: Object.freeze([
      "id",
      "parentVersionId",
      "childVersionId",
      "eventId",
      "createdAt",
      "affectedMetricIds",
      "unchangedMetricIds",
      "supersededEvidenceIds",
      "beforeAfter",
      "calculationDeltas",
      "citations",
      "confidence",
      "decision",
      "explanation",
    ]),
    properties: Object.freeze({
      id: text,
      parentVersionId: text,
      childVersionId: text,
      eventId: text,
      createdAt: timestamp,
      affectedMetricIds: identifierList,
      unchangedMetricIds: identifierList,
      supersededEvidenceIds: identifierList,
      beforeAfter: Object.freeze({ type: "object" }),
      calculationDeltas: Object.freeze({ type: "array" }),
      citations: identifierList,
      confidence: Object.freeze({ type: "probability" }),
      decision: Object.freeze({ type: "enum", values: REVISION_DECISIONS }),
      explanation: text,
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
    case "nonnegative-integer":
      return Number.isInteger(value) && value >= 0;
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

function referencedEvidenceIds(plan) {
  const ids = new Set(plan.evidenceIds ?? []);
  for (const binding of Object.values(plan.inputBindings ?? {})) {
    if (typeof binding?.evidenceId === "string") ids.add(binding.evidenceId);
    if (Array.isArray(binding?.evidenceIds)) {
      for (const evidenceId of binding.evidenceIds) ids.add(evidenceId);
    }
  }
  return ids;
}

export function validateForecastPlanIntegrity(plan, { evidenceIds, recipeIds } = {}) {
  const errors = validateContract("ForecastPlan", plan);
  const knownEvidence = evidenceIds instanceof Set ? evidenceIds : new Set(evidenceIds ?? []);
  const knownRecipes = recipeIds instanceof Set ? recipeIds : new Set(recipeIds ?? []);
  if (knownRecipes.size > 0 && !knownRecipes.has(plan.recipeId)) {
    errors.push(`ForecastPlan.recipeId references unknown recipe ${plan.recipeId}`);
  }
  for (const evidenceId of referencedEvidenceIds(plan)) {
    if (!knownEvidence.has(evidenceId)) {
      errors.push(`ForecastPlan references unknown evidence ${evidenceId}`);
    }
  }
  return errors;
}

export function validateDependencyGraph(edges, { nodeIds = null } = {}) {
  if (!Array.isArray(edges)) return ["Dependency graph must be an array"];
  const errors = [];
  const knownNodes = nodeIds === null ? null : nodeIds instanceof Set ? nodeIds : new Set(nodeIds);
  const graph = new Map();
  for (const edge of edges) {
    if (!edge || typeof edge.from !== "string" || typeof edge.to !== "string") {
      errors.push("Dependency edge requires string from and to IDs");
      continue;
    }
    if (knownNodes && (!knownNodes.has(edge.from) || !knownNodes.has(edge.to))) {
      errors.push(`Dependency edge ${edge.from} -> ${edge.to} contains a dangling node`);
    }
    const targets = graph.get(edge.from) ?? [];
    targets.push(edge.to);
    graph.set(edge.from, targets);
  }
  const visiting = new Set();
  const visited = new Set();
  function visit(node) {
    if (visiting.has(node)) return true;
    if (visited.has(node)) return false;
    visiting.add(node);
    for (const target of graph.get(node) ?? []) {
      if (visit(target)) return true;
    }
    visiting.delete(node);
    visited.add(node);
    return false;
  }
  if ([...graph.keys()].some(visit)) errors.push("Forecast dependency graph contains a cycle");
  return errors;
}

export function validateForecastRevisionIntegrity(revision, { versionIds, eventIds } = {}) {
  const errors = validateContract("ForecastRevision", revision);
  const knownVersions = versionIds instanceof Set ? versionIds : new Set(versionIds ?? []);
  const knownEvents = eventIds instanceof Set ? eventIds : new Set(eventIds ?? []);
  if (!revision.parentVersionId) errors.push("ForecastRevision requires a parent version");
  if (revision.parentVersionId === revision.childVersionId) {
    errors.push("ForecastRevision child version must differ from its parent");
  }
  if (knownVersions.size > 0 && !knownVersions.has(revision.parentVersionId)) {
    errors.push(`ForecastRevision references unknown parent version ${revision.parentVersionId}`);
  }
  if (knownEvents.size > 0 && !knownEvents.has(revision.eventId)) {
    errors.push(`ForecastRevision references unknown event ${revision.eventId}`);
  }
  return errors;
}
