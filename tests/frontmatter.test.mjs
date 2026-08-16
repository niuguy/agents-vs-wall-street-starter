import assert from "node:assert/strict";
import test from "node:test";

import { extractTitle, parseFrontmatter } from "../src/data/frontmatter.mjs";

test("frontmatter parser handles quoted values, null and document body", () => {
  const source = `---
company: "Example plc"
ticker: "EX"
source_url: null
---

# Results title

Body text.
`;
  const { metadata, body, bodyStartLine } = parseFrontmatter(source);
  assert.equal(metadata.company, "Example plc");
  assert.equal(metadata.ticker, "EX");
  assert.equal(metadata.source_url, null);
  assert.equal(bodyStartLine, 6);
  assert.equal(extractTitle(body, "fallback"), "Results title");
});

test("frontmatter parser fails closed for malformed documents", () => {
  assert.throws(() => parseFrontmatter("# No metadata"), /missing frontmatter/);
  assert.throws(() => parseFrontmatter("---\ncompany: x"), /not terminated/);
});
