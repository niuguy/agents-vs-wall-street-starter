export const EXPECTED_FRONTMATTER_FIELDS = Object.freeze([
  "company",
  "ticker",
  "isin",
  "published_at",
  "document_type",
  "period",
  "source_url",
  "corpus_frozen_at",
]);

export function parseFrontmatter(source) {
  if (typeof source !== "string") throw new TypeError("Document source must be text");
  const normalized = source.replaceAll("\r\n", "\n");
  if (!normalized.startsWith("---\n")) throw new Error("Document is missing frontmatter");
  const marker = normalized.indexOf("\n---\n", 4);
  if (marker === -1) throw new Error("Document frontmatter is not terminated");

  const metadata = {};
  for (const line of normalized.slice(4, marker).split("\n")) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const rawValue = line.slice(separator + 1).trim();
    try {
      metadata[key] = JSON.parse(rawValue);
    } catch {
      metadata[key] = rawValue;
    }
  }

  const bodyOffset = marker + 5;
  const bodyStartLine = normalized.slice(0, bodyOffset).split("\n").length;
  return { metadata, body: normalized.slice(bodyOffset), bodyStartLine };
}

export function extractTitle(body, fallback) {
  const match = body.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim() || fallback;
}
