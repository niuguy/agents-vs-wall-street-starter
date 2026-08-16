import crypto from "node:crypto";

const CATEGORIES = Object.freeze({
  HD: Object.freeze(["WRONG_PERIOD", "COMPANY_VS_SEGMENT", "QUARTER_VS_ANNUAL"]),
  ADI: Object.freeze(["GAAP_VS_ADJUSTED", "SUPERSEDED_GUIDANCE", "PERCENTAGE_POINT_TRAP"]),
  "LSE:HAS": Object.freeze(["COMPANY_VS_SEGMENT", "MISSING_INPUT", "CONFLICTING_SOURCES"]),
  DE: Object.freeze(["WRONG_PERIOD", "NON_RECURRING_ITEM", "GAAP_VS_ADJUSTED"]),
});

function stableId(parts) {
  return crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
}

function derivedCandidate(seed, suffix, overrides, formula) {
  return Object.freeze({
    id: `${seed.seedId}:${suffix}`,
    evidenceId: `${seed.parentEvidenceId}:${suffix}`,
    value: seed.value,
    unit: seed.unit,
    period: seed.period,
    accountingBasis: seed.accountingBasis,
    scope: seed.scope,
    superseded: false,
    numericProvenance: formula ?? `copied from ${seed.parentEvidenceId}`,
    ...overrides,
  });
}

function exampleFor(seed, category, index, generatedAt) {
  const target = Object.freeze({
    metricId: seed.metricId,
    period: seed.period,
    unit: seed.unit,
    accountingBasis: seed.accountingBasis,
    scope: seed.scope,
  });
  const correct = derivedCandidate(seed, "seed", { evidenceId: seed.parentEvidenceId });
  let candidates;
  let expectedDecision = "SELECT";
  let expectedEvidenceId = seed.parentEvidenceId;
  let text;
  switch (category) {
    case "WRONG_PERIOD": {
      const wrong = derivedCandidate(seed, "wrong-period", {
        period: seed.period.replace(/Q[1-4]$/, (quarter) => quarter === "Q1" ? "Q4" : "Q1"),
        value: Number((seed.value * 0.9).toFixed(4)),
      }, `${seed.parentEvidenceId} × 0.9 deterministic distractor`);
      candidates = [wrong, correct];
      text = `The prior period showed ${wrong.value} ${seed.unit}; for ${seed.period}, the cited result was ${seed.value} ${seed.unit}.`;
      break;
    }
    case "QUARTER_VS_ANNUAL": {
      const annual = derivedCandidate(seed, "annual", {
        period: seed.period.replace(/Q[1-4]$/, ""),
        value: Number((seed.value * 4).toFixed(4)),
      }, `${seed.parentEvidenceId} × 4 deterministic annualized distractor`);
      candidates = [annual, correct];
      text = `Annualized activity was ${annual.value} ${seed.unit}, while the reported quarter was ${seed.value} ${seed.unit}.`;
      break;
    }
    case "GAAP_VS_ADJUSTED": {
      const alternateBasis = seed.accountingBasis === "GAAP" ? "ADJUSTED" : "GAAP";
      const wrong = derivedCandidate(seed, "wrong-basis", {
        accountingBasis: alternateBasis,
        value: Number((seed.value * 0.97).toFixed(4)),
      }, `${seed.parentEvidenceId} × 0.97 deterministic basis distractor`);
      candidates = [wrong, correct];
      text = `${alternateBasis} was ${wrong.value}; the ${seed.accountingBasis} measure was ${seed.value} ${seed.unit}.`;
      break;
    }
    case "COMPANY_VS_SEGMENT": {
      const segment = derivedCandidate(seed, "segment", {
        scope: "SEGMENT",
        value: Number((seed.value * 0.4).toFixed(4)),
      }, `${seed.parentEvidenceId} × 0.4 deterministic segment distractor`);
      candidates = [segment, correct];
      text = `The highlighted segment contributed ${segment.value}; total company ${seed.metricId} was ${seed.value} ${seed.unit}.`;
      break;
    }
    case "SUPERSEDED_GUIDANCE": {
      const oldGuide = derivedCandidate(seed, "old-guide", {
        value: Number((seed.value - 1).toFixed(4)),
        superseded: true,
      }, `${seed.parentEvidenceId} - 1 deterministic superseded guide`);
      candidates = [oldGuide, correct];
      text = `Earlier guidance was ${oldGuide.value}${seed.unit}; management later superseded it with ${seed.value}${seed.unit}.`;
      break;
    }
    case "PERCENTAGE_POINT_TRAP": {
      const fraction = derivedCandidate(seed, "fraction", {
        value: Number((seed.value / 100).toFixed(6)),
        unit: "fraction",
      }, `${seed.parentEvidenceId} ÷ 100 deterministic unit distractor`);
      candidates = [fraction, correct];
      text = `Adjusted margin was ${seed.value} percentage points, represented as ${fraction.value} only when explicitly converted to a fraction.`;
      break;
    }
    case "NON_RECURRING_ITEM": {
      const included = derivedCandidate(seed, "one-time-included", {
        value: Number((seed.value * 1.15).toFixed(4)),
        scope: "COMPANY_WITH_NON_RECURRING_ITEM",
      }, `${seed.parentEvidenceId} × 1.15 deterministic one-time distractor`);
      candidates = [included, correct];
      text = `Including a one-time item gives ${included.value}; the target recurring company measure remains ${seed.value} ${seed.unit}.`;
      break;
    }
    case "MISSING_INPUT":
      candidates = [];
      expectedDecision = "ABSTAIN";
      expectedEvidenceId = null;
      text = `The disclosure discusses ${seed.metricId} but supplies no numeric ${seed.period} value.`;
      break;
    case "CONFLICTING_SOURCES": {
      const conflict = derivedCandidate(seed, "conflict", {
        value: Number((seed.value * 1.1).toFixed(4)),
      }, `${seed.parentEvidenceId} × 1.1 deterministic conflict`);
      candidates = [correct, conflict];
      expectedDecision = "ABSTAIN";
      expectedEvidenceId = null;
      text = `Two equally authoritative disclosures report ${seed.value} and ${conflict.value} ${seed.unit}; resolution is required.`;
      break;
    }
    default:
      throw new Error(`Unknown synthetic category ${category}`);
  }
  return Object.freeze({
    syntheticId: stableId([seed.seedId, category, index]),
    isSynthetic: true,
    category,
    split: seed.split,
    parentRealExampleIds: Object.freeze([seed.seedId]),
    parentEventIds: Object.freeze([seed.parentEventId]),
    parentEvidenceIds: Object.freeze([seed.parentEvidenceId]),
    generatorModel: "deterministic-fixture-generator-v1",
    promptVersion: "synthetic-robustness-v1",
    randomSeed: index,
    generationTimestamp: generatedAt,
    sourceLocator: seed.sourceLocator,
    text,
    target,
    candidates: Object.freeze(candidates),
    expectedBehavior: Object.freeze({
      decision: expectedDecision,
      evidenceId: expectedEvidenceId,
      value: expectedEvidenceId ? seed.value : null,
      numericProvenance: expectedEvidenceId
        ? `authoritative value copied from ${seed.parentEvidenceId}`
        : "no numeric label; expected abstention",
    }),
  });
}

export function generateSyntheticDataset(seedPayload, {
  generatedAt = "2026-08-16T12:00:00.000Z",
  maximumVariantsPerSeed = 3,
} = {}) {
  if (seedPayload.frozenBeforeGeneration !== true) {
    throw new Error("Real-data split must be frozen before synthetic generation");
  }
  const examples = seedPayload.seeds.flatMap((seed) =>
    CATEGORIES[seed.ticker].slice(0, maximumVariantsPerSeed).map((category, index) =>
      exampleFor(seed, category, index, generatedAt)),
  );
  assertSyntheticDataset({ seeds: seedPayload.seeds, examples });
  return Object.freeze({
    schemaVersion: 1,
    generatedAt,
    examples: Object.freeze(examples),
  });
}

function normalizedText(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function assertSyntheticDataset({ seeds, examples }) {
  const seedById = new Map(seeds.map((seed) => [seed.seedId, seed]));
  const splitByEvent = new Map();
  const seenText = new Set();
  for (const example of examples) {
    if (example.isSynthetic !== true) throw new Error(`${example.syntheticId} is not marked synthetic`);
    for (const parentId of example.parentRealExampleIds) {
      const seed = seedById.get(parentId);
      if (!seed) throw new Error(`${example.syntheticId} references unknown real seed ${parentId}`);
      if (seed.split !== example.split) throw new Error(`${example.syntheticId} crosses real-data splits`);
    }
    for (const eventId of example.parentEventIds) {
      const existing = splitByEvent.get(eventId);
      if (existing && existing !== example.split) throw new Error(`${eventId} contributes to multiple splits`);
      splitByEvent.set(eventId, example.split);
    }
    if (example.split !== "TRAIN" && example.parentRealExampleIds.some((id) => seedById.get(id).split === "TRAIN")) {
      throw new Error(`${example.syntheticId} leaks a training parent into ${example.split}`);
    }
    const fingerprint = normalizedText(example.text);
    if (seenText.has(fingerprint)) throw new Error(`${example.syntheticId} duplicates another synthetic text`);
    seenText.add(fingerprint);
    for (const candidate of example.candidates) {
      if (!candidate.numericProvenance.includes(example.parentEvidenceIds[0])) {
        throw new Error(`${candidate.id} has untraceable numeric provenance`);
      }
    }
    if ("evidenceType" in example && example.evidenceType !== "SYNTHETIC") {
      throw new Error(`${example.syntheticId} could be mistaken for historical evidence`);
    }
  }
  return true;
}
