const CONCEPTS = Object.freeze({
  REVENUE: ["revenue", "sales", "net sales", "net fees", "turnover"],
  VOLUME: ["volume", "units", "shipments", "transactions", "headcount"],
  PRICE: ["price", "pricing", "average ticket", "rate"],
  MIX: ["mix", "product mix", "customer mix", "portfolio mix"],
  FX: ["fx", "foreign exchange", "currency", "constant currency"],
  ACQUISITIONS: ["acquisition", "acquisitions", "m&a", "inorganic"],
  MARGIN: ["margin", "gross margin", "operating margin"],
  INTEREST: ["interest", "finance cost", "net interest"],
  TAX_RATE: ["tax", "tax rate", "effective tax rate"],
  DILUTED_SHARES: ["diluted shares", "weighted average shares", "share count"],
});

function normalize(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim();
}

const ALIASES = new Map(
  Object.entries(CONCEPTS).flatMap(([concept, aliases]) =>
    aliases.map((alias) => [normalize(alias), concept]),
  ),
);

export const DRIVER_CONCEPTS = Object.freeze(Object.keys(CONCEPTS));

export function mapDriverTerm(term) {
  const originalTerm = String(term);
  const normalizedTerm = normalize(term);
  const exact = ALIASES.get(normalizedTerm);
  if (exact) return Object.freeze({ originalTerm, normalizedTerm, concept: exact, confidence: 1, ambiguous: false });
  const matches = [...ALIASES.entries()]
    .filter(([alias]) => normalizedTerm.includes(alias) || alias.includes(normalizedTerm))
    .map(([, concept]) => concept);
  const concepts = [...new Set(matches)];
  return Object.freeze({
    originalTerm,
    normalizedTerm,
    concept: concepts.length === 1 ? concepts[0] : null,
    confidence: concepts.length === 1 ? 0.75 : 0,
    ambiguous: concepts.length !== 1,
  });
}
