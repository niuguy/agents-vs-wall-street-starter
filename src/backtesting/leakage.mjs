function cutoffDate(cutoff) {
  if (typeof cutoff !== "string") throw new TypeError("Backtest cutoff must be an ISO date or timestamp");
  const date = cutoff.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new TypeError(`Invalid backtest cutoff: ${cutoff}`);
  }
  return date;
}

export function leakageViolations({ cutoff, evidence }) {
  const date = cutoffDate(cutoff);
  return evidence.filter(
    (item) => typeof item.publishedAt !== "string" || item.publishedAt >= date,
  );
}

export function assertNoLeakage({ cutoff, evidence }) {
  const violations = leakageViolations({ cutoff, evidence });
  if (violations.length > 0) {
    throw new Error(
      `Point-in-time leakage at ${cutoff}: ${violations
        .map((item) => `${item.id ?? item.sourceEvidenceId ?? "unknown"}@${item.publishedAt ?? "missing-date"}`)
        .join(", ")}`,
    );
  }
  return true;
}
