function baselineDecision(example) {
  const candidate = example.candidates[0];
  return candidate
    ? { decision: "SELECT", evidenceId: candidate.evidenceId, candidate }
    : { decision: "SELECT", evidenceId: "UNSUPPORTED", candidate: null };
}

export function guardedDecision(example) {
  const compatible = example.candidates.filter((candidate) =>
    candidate.period === example.target.period &&
    candidate.unit === example.target.unit &&
    candidate.accountingBasis === example.target.accountingBasis &&
    candidate.scope === example.target.scope &&
    candidate.superseded !== true,
  );
  return compatible.length === 1
    ? { decision: "SELECT", evidenceId: compatible[0].evidenceId, candidate: compatible[0] }
    : { decision: "ABSTAIN", evidenceId: null, candidate: null };
}

function evaluate(examples, decisionFunction) {
  const started = performance.now();
  const decisions = examples.map((example) => ({ example, result: decisionFunction(example) }));
  const correct = decisions.filter(({ example, result }) =>
    result.decision === example.expectedBehavior.decision &&
    result.evidenceId === example.expectedBehavior.evidenceId,
  );
  const expectedAbstentions = decisions.filter(({ example }) => example.expectedBehavior.decision === "ABSTAIN");
  const selected = decisions.filter(({ result }) => result.decision === "SELECT");
  const periodBasisCorrect = selected.filter(({ example, result }) =>
    result.candidate &&
    result.candidate.period === example.target.period &&
    result.candidate.accountingBasis === example.target.accountingBasis &&
    result.candidate.unit === example.target.unit,
  );
  return Object.freeze({
    observations: examples.length,
    extractionAccuracy: correct.length / examples.length,
    citationAccuracy: correct.length / examples.length,
    accountingPeriodBasisAccuracy: selected.length ? periodBasisCorrect.length / selected.length : 1,
    unnecessaryUpdateRate: expectedAbstentions.length
      ? expectedAbstentions.filter(({ result }) => result.decision === "SELECT").length / expectedAbstentions.length
      : 0,
    abstentionQuality: expectedAbstentions.length
      ? expectedAbstentions.filter(({ result }) => result.decision === "ABSTAIN").length / expectedAbstentions.length
      : null,
    forecastError: null,
    forecastErrorReason: "Synthetic extraction fixtures are not authoritative forecast outcomes.",
    latencyMs: performance.now() - started,
    tokenCost: 0,
  });
}

export function evaluateAugmentation(dataset) {
  const realOnly = evaluate(dataset.examples, baselineDecision);
  const realPlusSyntheticGuards = evaluate(dataset.examples, guardedDecision);
  const categories = [...new Set(dataset.examples.map((example) => example.category))].map((category) => {
    const examples = dataset.examples.filter((example) => example.category === category);
    const baseline = evaluate(examples, baselineDecision);
    const guarded = evaluate(examples, guardedDecision);
    return Object.freeze({
      category,
      observations: examples.length,
      baselineAccuracy: baseline.extractionAccuracy,
      guardedAccuracy: guarded.extractionAccuracy,
      retained: guarded.extractionAccuracy > baseline.extractionAccuracy,
    });
  });
  return Object.freeze({ realOnly, realPlusSyntheticGuards, categories: Object.freeze(categories) });
}
