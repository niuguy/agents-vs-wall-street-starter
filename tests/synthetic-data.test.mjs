import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { evaluateAugmentation, guardedDecision } from "../src/synthetic/evaluation.mjs";
import { assertSyntheticDataset, generateSyntheticDataset } from "../src/synthetic/generator.mjs";

const seedPayload = JSON.parse(await fs.readFile(
  path.resolve(import.meta.dirname, "../backtests/fixtures/synthetic-seeds.json"),
  "utf8",
));

test("synthetic fixtures preserve parent provenance and event-level splits", () => {
  const dataset = generateSyntheticDataset(seedPayload);
  assert.equal(dataset.examples.length, 12);
  assert.equal(assertSyntheticDataset({ seeds: seedPayload.seeds, examples: dataset.examples }), true);
  const seeds = new Map(seedPayload.seeds.map((seed) => [seed.seedId, seed]));
  for (const example of dataset.examples) {
    assert.equal(example.isSynthetic, true);
    assert.ok(example.parentEvidenceIds.length > 0);
    assert.ok(example.candidates.every((candidate) => candidate.numericProvenance.includes(example.parentEvidenceIds[0])));
    for (const parentId of example.parentRealExampleIds) {
      assert.equal(example.split, seeds.get(parentId).split);
    }
    if (example.split === "TRAIN") {
      assert.ok(example.parentRealExampleIds.every((parentId) => seeds.get(parentId).split === "TRAIN"));
    }
  }
});

test("near-duplicate synthetic text and cross-split reuse fail closed", () => {
  const dataset = generateSyntheticDataset(seedPayload);
  const duplicate = {
    ...dataset.examples[0],
    syntheticId: "duplicate",
  };
  assert.throws(
    () => assertSyntheticDataset({ seeds: seedPayload.seeds, examples: [...dataset.examples, duplicate] }),
    /duplicates another synthetic text/,
  );
  const crossed = {
    ...dataset.examples[0],
    syntheticId: "crossed",
    split: "TEST",
    text: "Unique cross-split disclosure text.",
  };
  assert.throws(
    () => assertSyntheticDataset({ seeds: seedPayload.seeds, examples: [crossed] }),
    /crosses real-data splits/,
  );
});

test("synthetic guards improve every retained adversarial category", () => {
  const dataset = generateSyntheticDataset(seedPayload);
  const evaluation = evaluateAugmentation(dataset);
  assert.ok(evaluation.realPlusSyntheticGuards.extractionAccuracy > evaluation.realOnly.extractionAccuracy);
  assert.ok(evaluation.categories.every((category) => category.retained));
  assert.equal(evaluation.realPlusSyntheticGuards.forecastError, null);
  assert.match(evaluation.realPlusSyntheticGuards.forecastErrorReason, /not authoritative/);
  for (const example of dataset.examples) {
    const decision = guardedDecision(example);
    assert.equal(decision.decision, example.expectedBehavior.decision);
    assert.equal(decision.evidenceId, example.expectedBehavior.evidenceId);
  }
});
